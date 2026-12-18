import { invalidInput, unsupportedOperation } from '../errors.ts'
import {
  type ImageLimitOptions,
  resolveLimits,
  validateImageDimensions,
  validateInputSize,
} from '../limits.ts'
import type { SizeMarker } from './jpeg2000-metadata.ts'
import { parseCodestream, type ParsedCodestream } from './jpeg2000-packets.ts'
import {
  nativeGraySample,
  componentValueAt,
  reconstructTile,
  quantStep,
} from './jpeg2000-decode.ts'

export interface Jpeg2000LosslessQualification {
  readonly reversibleTransform: boolean
  readonly unquantized: boolean
  readonly bitPreserving: boolean
}

const expectedJpeg2000CodingPasses = (magnitudeBits: number, zeroBitPlanes: number): number => {
  const remaining = magnitudeBits - zeroBitPlanes
  if (remaining <= 0) return 0
  return 1 + 3 * (remaining - 1)
}

export const qualifyJpeg2000Codestream = (
  parsed: ParsedCodestream,
): Jpeg2000LosslessQualification => {
  let reversibleTransform = true
  let unquantized = true
  let completeCodingPasses = true
  for (const tile of parsed.tiles) {
    for (const component of tile.components) {
      if (!component.style.reversible) reversibleTransform = false
      if (component.quantization.style !== 0) unquantized = false
      let sequentialStep = 0
      for (const resolution of component.resolutions) {
        for (const band of resolution.bands) {
          const step = quantStep(component.quantization, sequentialStep, resolution.level)
          if (component.quantization.style !== 1) sequentialStep += 1
          const magnitudeBits = component.quantization.guardBits + step.exponent - 1
          const codedMagnitudeBits = magnitudeBits + component.roiShift
          for (const block of band.blocks) {
            if (!block.included) continue
            let codingPasses = 0
            for (const chunk of block.chunks) codingPasses += chunk.codingPasses
            if (
              codingPasses < expectedJpeg2000CodingPasses(codedMagnitudeBits, block.zeroBitPlanes)
            ) {
              completeCodingPasses = false
            }
          }
        }
      }
    }
  }
  return {
    reversibleTransform,
    unquantized,
    bitPreserving: reversibleTransform && unquantized && completeCodingPasses,
  }
}

export interface Jpeg2000NativeGrayFrame {
  readonly width: number
  readonly height: number
  readonly precision: number
  readonly signed: boolean
  readonly reversibleTransform: boolean
  readonly unquantized: boolean
  readonly bitPreserving: boolean
  readonly samplesLittleEndian: Uint8Array
  readonly consumedBytes: number
}

export interface Jpeg2000GrayLayout {
  readonly width: number
  readonly height: number
  readonly precision: number
  readonly signed: boolean
  readonly message: string
}

const checkLayout = (size: SizeMarker, layout: Jpeg2000GrayLayout): void => {
  const component = size.components[0]
  if (
    size.components.length !== 1 ||
    size.xSize - size.xOrigin !== layout.width ||
    size.ySize - size.yOrigin !== layout.height ||
    component?.precision !== layout.precision ||
    component.signed !== layout.signed
  )
    throw invalidInput(layout.message)
}

export const decodeJpeg2000NativeGrayFrame = (
  codestream: Uint8Array,
  options: Readonly<
    ImageLimitOptions & {
      readonly allowTrailingBytes?: boolean
      /**
       * Error message for codestreams without complete reversible unquantized coding. When set,
       * the check runs before packets are parsed or tiles are reconstructed.
       */
      readonly requireBitPreserving?: string
      /**
       * Size and sample type that the container declares. A codestream that disagrees fails
       * with `message` at its SIZ marker, before any tile is read.
       */
      readonly requireLayout?: Jpeg2000GrayLayout
    }
  > = {},
): Jpeg2000NativeGrayFrame => {
  const limits = resolveLimits(options)
  validateInputSize(codestream.byteLength, limits)
  const layout = options.requireLayout
  const parsed = parseCodestream(codestream, limits, {
    ...(options.allowTrailingBytes === undefined
      ? {}
      : { allowTrailingBytes: options.allowTrailingBytes }),
    ...(options.requireBitPreserving === undefined
      ? {}
      : { requireReversible: options.requireBitPreserving }),
    ...(layout === undefined ? {} : { checkSize: (size: SizeMarker) => checkLayout(size, layout) }),
  })
  const specification = parsed.size.components[0]
  if (parsed.size.components.length !== 1 || specification === undefined) {
    throw unsupportedOperation(
      `JPEG 2000 native gray decoding does not support ${parsed.size.components.length} components`,
    )
  }
  if (specification.xSampling !== 1 || specification.ySampling !== 1) {
    throw unsupportedOperation('JPEG 2000 subsampled gray components are unsupported')
  }
  const width = parsed.size.xSize - parsed.size.xOrigin
  const height = parsed.size.ySize - parsed.size.yOrigin
  validateImageDimensions(width, height, 1, limits)
  if (specification.precision < 1 || specification.precision > 16) {
    throw unsupportedOperation(
      `JPEG 2000 component precision ${specification.precision} is unsupported`,
    )
  }
  const qualification = qualifyJpeg2000Codestream(parsed)
  // Truncated coding passes are only known after packet headers are parsed.
  if (options.requireBitPreserving !== undefined && !qualification.bitPreserving) {
    throw unsupportedOperation(options.requireBitPreserving)
  }
  const bytesPerSample = specification.precision <= 8 ? 1 : 2
  const samples = new Uint8Array(width * height * bytesPerSample)
  for (const tile of parsed.tiles) {
    const rendered = reconstructTile(codestream, parsed, tile, 1)
    const component = rendered.components[0]
    if (component === undefined)
      throw invalidInput('JPEG 2000 reconstructed gray component is missing')
    const x0 = Math.max(tile.x0, parsed.size.xOrigin)
    const y0 = Math.max(tile.y0, parsed.size.yOrigin)
    const x1 = Math.min(tile.x1, parsed.size.xSize)
    const y1 = Math.min(tile.y1, parsed.size.ySize)
    for (let y = y0; y < y1; y += 1) {
      for (let x = x0; x < x1; x += 1) {
        const sample = nativeGraySample(
          componentValueAt(component, specification, x, y),
          specification,
        )
        const index = (y - parsed.size.yOrigin) * width + (x - parsed.size.xOrigin)
        if (bytesPerSample === 1) {
          samples[index] = sample & 0xff
          continue
        }
        samples[index * 2] = sample & 0xff
        samples[index * 2 + 1] = (sample >> 8) & 0xff
      }
    }
  }
  return Object.freeze({
    width,
    height,
    precision: specification.precision,
    signed: specification.signed,
    reversibleTransform: qualification.reversibleTransform,
    unquantized: qualification.unquantized,
    bitPreserving: qualification.bitPreserving,
    samplesLittleEndian: samples,
    consumedBytes: parsed.endOffset,
  })
}

import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import {
  normalizeScientificPlaneReadRequest,
  type ScientificAxisIndex,
  type ScientificDataset,
} from '../dataset.ts'
import { isScientificDataset, toScientificDataset } from '../dataset-adapters.ts'
import type { FitsDataset } from '../formats/fits.ts'
import { type NumericArray, resolveNumericTileSource } from '../numeric-tile.ts'

export type AstroSamples = Exclude<NumericArray, BigInt64Array | BigUint64Array>

/** One packed scalar plane. A nonzero mask byte means usable. Nonfinite samples are always invalid. */
export interface AstroFrame {
  readonly width: number
  readonly height: number
  readonly data: AstroSamples
  readonly mask?: Uint8Array
}

export interface AstroRegion {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** A reusable window on one exposure. Coordinates are absolute, returned arrays local to the region. */
export interface AstroSource {
  readonly width: number
  readonly height: number
  read(region: AstroRegion, signal?: AbortSignal): Promise<AstroFrame>
}

function dimensions(width: number, height: number) {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    !Number.isSafeInteger(width * height)
  )
    throw invalidInput('Invalid astronomical plane dimensions')
}

export function validateAstroFrame(frame: AstroFrame): void {
  const { width, height, data, mask } = frame
  dimensions(width, height)
  if (
    !(
      data instanceof Int8Array ||
      data instanceof Uint8Array ||
      data instanceof Int16Array ||
      data instanceof Uint16Array ||
      data instanceof Int32Array ||
      data instanceof Uint32Array ||
      data instanceof Float32Array ||
      data instanceof Float64Array
    ) ||
    data.length !== width * height ||
    (mask !== undefined && (!(mask instanceof Uint8Array) || mask.length !== width * height))
  ) {
    throw invalidInput('Expected one numeric sample and optionally one mask byte per pixel')
  }
}

export function validateAstroRegion(region: AstroRegion, width: number, height: number): void {
  dimensions(width, height)
  dimensions(region.width, region.height)
  if (
    !Number.isSafeInteger(region.x) ||
    !Number.isSafeInteger(region.y) ||
    region.x < 0 ||
    region.y < 0 ||
    region.x > width - region.width ||
    region.y > height - region.height
  ) {
    throw invalidInput('Requested region lies outside the astronomical plane')
  }
}

export function asAstroSource(input: AstroFrame | AstroSource): AstroSource {
  const { width, height } = input
  dimensions(width, height)
  if ('read' in input) {
    return {
      width,
      height,
      async read(region, signal) {
        throwIfAborted(signal)
        validateAstroRegion(region, width, height)
        const frame = await input.read(region, signal)
        throwIfAborted(signal)
        validateAstroFrame(frame)
        if (frame.width !== region.width || frame.height !== region.height)
          throw invalidInput('Astronomical source returned the wrong region dimensions')
        return frame
      },
    }
  }
  validateAstroFrame(input)
  return {
    width,
    height,
    async read(region, signal) {
      throwIfAborted(signal)
      validateAstroRegion(region, width, height)
      if (region.width === width && region.height === height) return input
      const size = region.width * region.height
      // Uint8Array subclasses may return a view from slice (including Node Buffers).
      const data =
        input.data instanceof Uint8Array ? new Uint8Array(size) : input.data.slice(0, size)
      const mask = input.mask ? new Uint8Array(size) : undefined
      for (let y = 0; y < region.height; y++) {
        const start = (region.y + y) * width + region.x
        data.set(input.data.subarray(start, start + region.width), y * region.width)
        if (mask && input.mask)
          mask.set(input.mask.subarray(start, start + region.width), y * region.width)
      }
      return { width: region.width, height: region.height, data, ...(mask ? { mask } : {}) }
    },
  }
}

export interface AstroPlaneOptions {
  readonly displayAxes?: readonly [string, string]
  readonly fixedIndices?: readonly ScientificAxisIndex[]
  /** Zero-based component of an interleaved or planar image. Required for multi-component data. */
  readonly component?: number
  /** Limit on Float64 data and validity bytes per read, excluding the reader's current tile. */
  readonly maxRegionBytes?: number
}

/** Select a scientific plane without reading any samples. Never convert bigint rasters to Number. */
export function astroPlane(
  input: ScientificDataset | FitsDataset,
  options: AstroPlaneOptions = {},
): AstroSource {
  const dataset = isScientificDataset(input) ? input : toScientificDataset(input)
  const descriptor = dataset.descriptor
  if (descriptor.sampleType === 'int64' || descriptor.sampleType === 'uint64')
    throw unsupportedOperation('Use native numeric tiles to preserve exact 64-bit integers')
  const { width, height, displayAxes, fixedIndices } = normalizeScientificPlaneReadRequest(
    descriptor,
    {
      displayAxes: options.displayAxes ?? ['x', 'y'],
      fixedIndices: options.fixedIndices ?? [],
    },
  )
  const component = options.component ?? (descriptor.components.length === 1 ? 0 : -1)
  if (
    !Number.isSafeInteger(component) ||
    component < 0 ||
    component >= descriptor.components.length
  )
    throw invalidInput('Select a valid scalar component for this image')
  const maxBytes = options.maxRegionBytes ?? 128 * 1024 * 1024
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw invalidInput('Invalid maxRegionBytes')
  // Decimal header values round to the stored precision before reaching a numeric tile.
  const missing =
    descriptor.sampleType === 'float32' && descriptor.noDataValue !== undefined
      ? Math.fround(descriptor.noDataValue)
      : descriptor.noDataValue
  const source = resolveNumericTileSource(dataset)
  return {
    width,
    height,
    async read(region, signal) {
      throwIfAborted(signal)
      validateAstroRegion(region, width, height)
      const size = region.width * region.height
      if (size > maxBytes / 9) throw limitExceeded('Astro plane exceeds maxRegionBytes')
      const data = new Float64Array(size)
      const mask = new Uint8Array(size)
      let count = 0
      const request = {
        displayAxes,
        fixedIndices,
        x: region.x,
        y: region.y,
        width: region.width,
        height: region.height,
        ...(signal ? { signal } : {}),
      }
      for await (const tile of source.readNumericTiles(request)) {
        try {
          throwIfAborted(signal)
          const x = tile.x - region.x
          const y = tile.y - region.y
          validateAstroRegion(
            { x, y, width: tile.width, height: tile.height },
            region.width,
            region.height,
          )
          if (tile.componentCount !== descriptor.components.length)
            throw invalidInput('Inconsistent component count in astronomical plane')
          const stride = tile.layout === 'planar' ? 1 : tile.componentCount
          const first =
            tile.layout === 'planar' ? component * (tile.planeStrideElements ?? 0) : component
          for (let row = 0; row < tile.height; row++) {
            let index = (y + row) * region.width + x
            let offset = first + row * tile.rowStrideElements
            for (let col = 0; col < tile.width; col++, index++, offset += stride) {
              if (mask[index]) throw invalidInput('Overlapping astronomical tiles')
              const sample = tile.data[offset]
              if (typeof sample !== 'number') throw invalidInput('Expected a numeric sample')
              data[index] = sample
              mask[index] = Number.isFinite(sample) && sample !== missing ? 1 : 2
            }
          }
          count += tile.width * tile.height
        } finally {
          tile.release()
        }
      }
      throwIfAborted(signal)
      if (count !== size) throw invalidInput('Missing astronomical tiles')
      for (let i = 0; i < size; i++) if (mask[i] === 2) mask[i] = 0
      return { width: region.width, height: region.height, data, mask }
    },
  }
}

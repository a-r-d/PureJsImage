import { invalidInput } from '../errors.ts'
import type { ImageDecoder } from '../codec.ts'
import type { Av1Frame } from '../codecs/av1-frame.ts'
import {
  estimateRestrictedAv1RowWorkingBytes,
  supportsRestrictedAv1IntraRows,
} from '../codecs/av1-intra.ts'
import {
  applyAlphaRegion,
  AvifAlphaRowDecoder,
  decodeRegion,
  parseCodedImageFrame,
  validateAlphaCoding,
  type AvifPreparedTiles,
  type PrepareAvifAlpha,
} from '../codecs/avif-decode.ts'
import type { AvifCodedImageInspection } from '../codecs/avif-metadata.ts'
import { maximumAvifWasmBytes } from '../accelerators/wasm/avif.ts'
import {
  filteredTileWorkingBytes,
  nativeBytesPerReader,
  tileWorkingBytes,
} from './wasm-avif-tiles.ts'

export const loadAlphaMerge = (
  exports: WebAssembly.Exports,
  memory: WebAssembly.Memory,
  address: number,
): typeof applyAlphaRegion | undefined => {
  const merge8 = exports.avif_merge_alpha
  if (typeof merge8 !== 'function') return undefined
  return (pixels, region, alpha, premultiplied, scale = 1) => {
    const { x, y, width, height } = region
    const { frame } = alpha
    const high = alpha.coded.sequence.bitDepth === 10
    const run = high ? exports.avif_merge_alpha_10 : merge8
    const average = high ? exports.avif_average_alpha_10 : exports.avif_average_alpha
    if (
      typeof run !== 'function' ||
      (scale !== 1 && typeof average !== 'function') ||
      (high
        ? !(frame.y instanceof Uint16Array) || address % 2 !== 0
        : !(frame.y instanceof Uint8Array))
    ) {
      applyAlphaRegion(pixels, region, alpha, premultiplied, scale)
      return
    }
    // Each completed chunk is copied back exactly once. If the native call
    // fails, reference merging starts at its first uncommitted pixel.
    const sourceWidth = Math.min(width * scale, frame.width - x)
    const bytes = high ? 2 : 1
    const chunkRows = Math.floor((240 * 1024) / (4 * width + bytes * scale * sourceWidth))
    let row = 0
    try {
      const first = y - (frame.yOrigin ?? 0)
      if (
        chunkRows &&
        first >= 0 &&
        (first + Math.min(height * scale, frame.height - y)) * frame.yStride <= frame.y.length
      ) {
        for (; row < height; row += chunkRows) {
          const rows = Math.min(chunkRows, height - row)
          const count = width * rows
          const sourceRows = Math.min(rows * scale, frame.height - y - row * scale)
          const scratch = new Uint8Array(
            memory.buffer,
            address,
            count * 4 + bytes * sourceWidth * sourceRows,
          )
          const rgba = pixels.subarray(row * width * 4, (row + rows) * width * 4)
          scratch.set(rgba)
          const samples = high
            ? new Uint16Array(memory.buffer, address + 4 * count, sourceWidth * sourceRows)
            : scratch.subarray(4 * count)
          for (let r = 0; r < sourceRows; r++) {
            const start = (first + row * scale + r) * frame.yStride + x
            samples.set(frame.y.subarray(start, start + sourceWidth), r * sourceWidth)
          }
          if (
            scale !== 1 &&
            typeof average === 'function' &&
            average(width, rows, scale, sourceWidth, sourceRows) !== 0
          )
            break
          if (run(count, Number(alpha.coded.sequence.fullRange), Number(premultiplied)) !== 0) break
          rgba.set(scratch.subarray(0, count * 4))
        }
      }
    } catch {
      /* Only the native workspace may contain unpublished pixels. */
    }
    if (row < height)
      applyAlphaRegion(
        pixels.subarray(row * width * 4),
        { x, y: y + row * scale, width, height: height - row },
        alpha,
        premultiplied,
        scale,
      )
  }
}

type Stream = NonNullable<AvifPreparedTiles['filtered']>['create']

export const withFilteredAlpha = (
  color: ImageDecoder,
  alpha: Stream,
  coded: AvifCodedImageInspection,
  inspection: Pick<Parameters<PrepareAvifAlpha>[0], 'displayRegion' | 'premultipliedAlpha'>,
  merge: typeof applyAlphaRegion,
): ImageDecoder => ({
  ...color,
  opaqueRgba8: false,
  async *decode(request = {}) {
    let pixels: Uint8Array | undefined
    const auxiliary = alpha(inspection.displayRegion, undefined, decodeRegion, (frame, region) => {
      if (!pixels) throw invalidInput('AVIF alpha has no corresponding color block')
      merge(pixels, region, { coded, frame }, inspection.premultipliedAlpha)
      return pixels
    })
    const blocks = auxiliary.decode(request)[Symbol.asyncIterator]()
    try {
      for await (const block of color.decode(request)) {
        pixels = block.data
        const result = await blocks.next()
        if (result.done || result.value.data !== pixels)
          throw invalidInput('AVIF alpha and color blocks are misaligned')
        yield block
      }
      await blocks.next() // Validate the compressed alpha tail after a crop.
    } finally {
      await blocks.return?.()
    }
  },
})

export interface TileContext {
  readonly memory: WebAssembly.Memory
  readonly merge: typeof applyAlphaRegion | undefined
  readonly tiles: (
    sequence: AvifCodedImageInspection['sequence'],
    frame: Av1Frame,
    tolerant: boolean,
    filteredBudget: number,
    nativeBytes?: number,
  ) => Promise<AvifPreparedTiles>
}

export const prepareAlphaDecoder = async (
  inspection: Parameters<PrepareAvifAlpha>[0],
  limits: Parameters<PrepareAvifAlpha>[1],
  minimumPixels: number,
  tolerant: boolean,
  context: (slot: number, independent: boolean) => Promise<TileContext | undefined>,
): ReturnType<PrepareAvifAlpha> => {
  const color = inspection.codedImages.find(
    (im) => im.role === 'color' && im.itemId === inspection.primaryItemId,
  )
  const alpha = inspection.codedImages.find(
    (im) => im.role === 'alpha' && im.itemId === inspection.alphaItemId,
  )
  if (
    !color ||
    !alpha ||
    inspection.colorItemIds.length !== 1 ||
    (alpha.sequence.bitDepth !== 8 && alpha.sequence.bitDepth !== 10)
  )
    return undefined
  validateAlphaCoding(color.width, color.height, alpha)
  const cf = parseCodedImageFrame(color, limits)
  const af = parseCodedImageFrame(alpha, limits)
  if (
    cf.header.filmGrain ||
    af.header.filmGrain ||
    !Number.isFinite(tileWorkingBytes(color.sequence, cf, minimumPixels, true)) ||
    !Number.isFinite(tileWorkingBytes(alpha.sequence, af, minimumPixels, true))
  )
    return undefined
  const rows = supportsRestrictedAv1IntraRows(cf) && supportsRestrictedAv1IntraRows(af)
  const cost = (item: AvifCodedImageInspection, frame: Av1Frame) =>
    rows
      ? estimateRestrictedAv1RowWorkingBytes(item.sequence, frame)
      : filteredTileWorkingBytes(item.sequence, frame, 0)
  const colorBytes = cost(color, cf),
    alphaBytes = cost(alpha, af)
  const fixed = color.payloadBytes + alpha.payloadBytes + colorBytes + alphaBytes
  const nativeBytes = nativeBytesPerReader(fixed, 2)
  if (nativeBytes <= 0) return undefined
  const workingBytes = fixed + 2 * nativeBytes
  const independent = nativeBytes < maximumAvifWasmBytes
  const main = await context(0, independent)
  if (!main || main.memory.buffer.byteLength > nativeBytes) return undefined
  const aux = await context(1, independent)
  if (!aux?.merge || main.memory === aux.memory || aux.memory.buffer.byteLength > nativeBytes)
    return undefined
  const c = await main.tiles(
    color.sequence,
    cf,
    tolerant,
    rows ? 0 : colorBytes + nativeBytes,
    nativeBytes,
  )
  const a = await aux.tiles(
    alpha.sequence,
    af,
    tolerant,
    rows ? 0 : alphaBytes + nativeBytes,
    nativeBytes,
  )
  if (rows)
    return {
      workingBytes,
      decoder: new AvifAlphaRowDecoder(
        color,
        cf,
        inspection.displayRegion,
        inspection.nclx,
        alpha,
        af,
        inspection.premultipliedAlpha,
        undefined,
        { color: c, alpha: a, merge: aux.merge },
      ),
    }
  if (!c.filtered || !a.filtered) return undefined
  const decoder = c.filtered.create(inspection.displayRegion, inspection.nclx, decodeRegion)
  return {
    workingBytes,
    decoder: withFilteredAlpha(decoder, a.filtered.create, alpha, inspection, aux.merge),
  }
}

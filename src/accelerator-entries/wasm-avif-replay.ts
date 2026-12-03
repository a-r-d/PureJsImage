import type { Av1SequenceHeader } from '../codecs/av1.ts'
import { openMultiTileReplay } from './wasm-avif-multi-replay.ts'
import type { Av1Frame } from '../codecs/av1-frame.ts'
import { type Av1DecodedFrame, openAv1ReferenceTileRows } from '../codecs/av1-intra.ts'
import {
  applyAv1DeblockAndCdef,
  createAv1RestorationBandFilter,
  type Av1FilterPlane,
  type Av1PostFilterState,
} from '../codecs/av1-post-filter.ts'

// Read a contiguous section of a bounded circular pixel plane or transform map.
const copyRing = <T extends Uint8Array | Uint16Array>(
  data: Uint8Array | Uint16Array,
  first: number,
  output: T,
): T => {
  if (output.length === 0) return output
  const start = first % data.length
  const count = Math.min(output.length, data.length - start)
  output.set(data.subarray(start, start + count))
  if (count < output.length) output.set(data.subarray(0, output.length - count), count)
  return output
}

// The reference tile reader has reconstructed one additional superblock row
// when it yields. Keep its intra-prediction samples immutable. Filter a local
// copy with the original AV1 stripe phase, including the rows on both sides
// needed by horizontal deblocking, CDEF and chroma interpolation.
export function* replayAvifFilterWindows(sequence: Av1SequenceHeader, frame: Av1Frame) {
  const { planes, rows, state } =
    frame.tiles.length > 1
      ? openMultiTileReplay(sequence, frame)
      : openAv1ReferenceTileRows(sequence, frame)
  const sb = sequence.use128x128Superblock ? 128 : 64
  const h = frame.header
  const shift = state.chromaShiftY
  const SampleArray = sequence.bitDepth === 8 ? Uint8Array : Uint16Array
  for (const range of rows) {
    const origin = Math.max(0, Math.floor((range.y - sb) / 128) * 128)
    const end = Math.min(h.frameHeight, range.y + 2 * sb)
    const paddedRows = Math.ceil((end - origin) / 8) * 8
    const strip = (p: 0 | 1 | 2): Av1FilterPlane => {
      const plane = planes[p]
      const depth = p ? shift : 0
      const height = plane.width ? paddedRows >> depth : 0
      return {
        width: plane.width,
        stride: plane.stride,
        height,
        data: copyRing(
          plane.data,
          (origin >> depth) * plane.stride,
          new SampleArray(height * plane.stride),
        ),
      }
    }
    const local: [Av1FilterPlane, Av1FilterPlane, Av1FilterPlane] = [strip(0), strip(1), strip(2)]
    const map = (data: Uint8Array, p: 0 | 1 | 2) => {
      const plane = local[p]
      return copyRing(
        data,
        ((origin >> (p ? shift : 0)) / 4) * (plane.stride / 4),
        new Uint8Array((plane.height / 4) * (plane.stride / 4)),
      )
    }
    const maps = (
      m: readonly [Uint8Array, Uint8Array, Uint8Array],
    ): [Uint8Array, Uint8Array, Uint8Array] => [map(m[0], 0), map(m[1], 1), map(m[2], 2)]
    const cdefIndices = new Uint16Array(Math.ceil((end - origin) / 64) * state.cdefColumns)
    const cdefAt = (origin / 64) * state.cdefColumns
    for (let i = 0; i < cdefIndices.length; i++)
      cdefIndices[i] = state.cdefIndices[(cdefAt + i) % state.cdefIndices.length] ?? 0
    const localState: Av1PostFilterState = {
      ...state,
      miRows: paddedRows / 4,
      contextMiRows: paddedRows / 4,
      transformWidths: maps(state.transformWidths),
      transformHeights: maps(state.transformHeights),
      skips: map(state.skips, 0),
      cdefIndices,
    }
    const header = { ...h, frameHeight: end - origin }
    const { cdef, deblocked, hasRestoration } = applyAv1DeblockAndCdef(
      local,
      header,
      localState,
      true,
    )
    // Return at least one following RGBA block so odd crop starts preserve the
    // reference decoder's 32-row output layout across superblock boundaries.
    const startY = Math.max(0, range.y - 8)
    const endY = Math.min(Math.ceil(h.frameHeight / 8) * 8, range.y + sb + 40)
    const output = (p: 0 | 1 | 2): Av1FilterPlane => {
      const depth = p ? shift : 0
      const plane = cdef[p]
      const height = (endY - startY) >> depth
      return { ...plane, height, data: new SampleArray(plane.stride * height) }
    }
    const restored = [output(0), output(1), output(2)] as const
    const restore = hasRestoration
      ? createAv1RestorationBandFilter(deblocked, cdef, header, state, 8, origin)
      : undefined
    for (let y = startY; y < endY; y += 8) {
      const portion = (p: 0 | 1 | 2): Av1FilterPlane => {
        const depth = p ? shift : 0
        const plane = restored[p]
        const offset = ((y - startY) >> depth) * plane.stride
        const length = (8 >> depth) * plane.stride
        const data = plane.data.subarray(offset, offset + length)
        if (!restore) {
          const at = ((y - origin) >> depth) * plane.stride
          data.set(cdef[p].data.subarray(at, at + length))
        }
        return { ...plane, data }
      }
      const block = [portion(0), portion(1), portion(2)] as const
      restore?.(y - origin, block, 0, h.frameWidth, 8)
    }
    const decoded: Av1DecodedFrame = {
      width: h.frameWidth,
      height: h.frameHeight,
      chromaWidth: sequence.monochrome ? 0 : Math.ceil(h.frameWidth / (1 << state.chromaShiftX)),
      chromaHeight: sequence.monochrome ? 0 : Math.ceil(h.frameHeight / (1 << shift)),
      yStride: restored[0].stride,
      chromaStride: restored[1].stride,
      yOrigin: startY,
      chromaYOrigin: startY >> shift,
      y: restored[0].data,
      u: restored[1].data,
      v: restored[2].data,
    }
    yield { ...range, frame: decoded }
  }
}

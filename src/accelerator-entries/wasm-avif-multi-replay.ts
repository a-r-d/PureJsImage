import { invalidInput } from '../errors.ts'
import type { Av1SequenceHeader } from '../codecs/av1.ts'
import type { Av1Frame } from '../codecs/av1-frame.ts'
import {
  type openAv1ReferenceTileRows,
  createFramePostFilterState,
  createReconstructionPlanes,
  RestrictedIntraTileDecoder,
  validateRestrictedAv1Intra,
} from '../codecs/av1-intra.ts'

const copyMapRows = (
  src: Uint8Array | Uint16Array,
  dst: Uint8Array | Uint16Array,
  from: number,
  to: number,
  top: number,
  left: number,
  width: number,
  stride: number,
) => {
  for (let r = from; r < to; r++) {
    const a = ((r - top) * width) % src.length
    dst.set(src.subarray(a, a + width), ((r * stride) % dst.length) + left)
  }
}

// A reference entropy reader per column writes into one shared pixel ring.
// Assemble only the current superblock's maps before advancing the filters.
export const openMultiTileReplay = (
  sequence: Av1SequenceHeader,
  frame: Av1Frame,
): ReturnType<typeof openAv1ReferenceTileRows> => {
  validateRestrictedAv1Intra(sequence, frame)
  const sb = sequence.use128x128Superblock ? 128 : 64
  const reconstruction = createReconstructionPlanes(sequence, frame, 4 * sb)
  const state = createFramePostFilterState(sequence, frame, reconstruction)
  function* read() {
    let previous = -1
    const { tileColumns, frameHeight } = frame.header
    for (let first = 0; first < frame.tiles.length; first += tileColumns) {
      const columns = frame.tiles.slice(first, first + tileColumns).map((tile, i) => {
        const reader = new RestrictedIntraTileDecoder(
          sequence,
          frame,
          reconstruction.planes,
          first + i,
          true,
          state.restoration,
        )
        return { tile, reader, maps: reader.postFilterState() }
      })
      const edge = columns[0]?.tile
      if (!edge) throw invalidInput('Missing AV1 tile row')
      for (let row = edge.miRowStart; row < edge.miRowEnd; row += sb >> 2) {
        const end = Math.min(edge.miRowEnd, row + (sb >> 2))
        for (const { tile, reader, maps } of columns) {
          reader.decodeSuperblockRow(row, sb)
          copyMapRows(
            maps.skips,
            state.skips,
            row,
            end,
            tile.miRowStart,
            tile.miColumnStart,
            maps.contextMiColumns,
            state.miColumns,
          )
          for (const p of [0, 1, 2] as const) {
            const stride = reconstruction.planes[p].width >> 2
            if (!stride) continue
            const sx = p ? state.chromaShiftX : 0,
              sy = p ? state.chromaShiftY : 0
            for (const field of ['transformWidths', 'transformHeights'] as const)
              copyMapRows(
                maps[field][p],
                state[field][p],
                row >> sy,
                end >> sy,
                tile.miRowStart >> sy,
                tile.miColumnStart >> sx,
                maps.contextMiColumns >> sx,
                stride,
              )
          }
          copyMapRows(
            maps.cdefIndices,
            state.cdefIndices,
            row >> 4,
            Math.ceil(end / 16),
            tile.miRowStart >> 4,
            tile.miColumnStart >> 4,
            maps.cdefColumns,
            state.cdefColumns,
          )
          if (end === edge.miRowEnd) reader.finishTile()
        }
        if (previous >= 0) yield { y: previous, height: Math.min(sb, frameHeight - previous) }
        previous = row * 4
      }
    }
    if (previous >= 0) yield { y: previous, height: frameHeight - previous }
  }
  return { planes: reconstruction.planes, state, rows: read() }
}

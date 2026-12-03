import type { Av1Frame } from '../codecs/av1-frame.ts'

// Keep one compressed tile per active column. Inter-row capacities are maxima
// across tile rows, so advancing through a tall image never grows the module.
export const multiTileInput = (
  exports: WebAssembly.Exports,
  memory: WebAssembly.Memory,
  frame: Av1Frame,
) => {
  const { avif_tile_columns: config, avif_tile_inputs: input, avif_tile_row: openRow } = exports
  const { tileColumns: columns, tileRows, frameWidth, frameHeight } = frame.header
  if (
    typeof config !== 'function' ||
    typeof input !== 'function' ||
    typeof openRow !== 'function' ||
    columns < 1 ||
    columns > 64 ||
    columns * tileRows !== frame.tiles.length
  )
    return undefined
  const parameters: unknown = config(),
    addresses: unknown = input()
  const valid = (p: unknown, bytes: number): p is number =>
    typeof p === 'number' &&
    Number.isSafeInteger(p) &&
    p > 0 &&
    p % 4 === 0 &&
    p + bytes <= memory.buffer.byteLength
  if (!valid(parameters, columns * 12) || !valid(addresses, columns * 4)) return undefined
  const layout = new Uint32Array(columns * 3)
  const heights = new Uint32Array(tileRows)
  let top = 0
  for (let r = 0; r < tileRows; r++) {
    let x = 0
    for (let c = 0; c < columns; c++) {
      const tile = frame.tiles[r * columns + c]
      if (
        !tile ||
        tile.column !== c ||
        tile.row !== r ||
        tile.miColumnStart * 4 !== x ||
        tile.miRowStart * 4 !== top
      )
        return undefined
      const w = Math.min(frameWidth, tile.miColumnEnd * 4) - x
      const h = Math.min(frameHeight, tile.miRowEnd * 4) - top
      if (w <= 0 || h <= 0 || (r && layout[3 * c] !== w) || (c && heights[r] !== h))
        return undefined
      layout[3 * c] = w
      layout[3 * c + 1] = Math.max(layout[3 * c + 1] ?? 0, tile.data.length)
      heights[r] = h
      x += w
    }
    if (x !== frameWidth) return undefined
    top += heights[r] ?? 0
  }
  if (top !== frameHeight) return undefined
  let row = 0,
    nextY = 0
  return {
    prepare() {
      new Uint32Array(memory.buffer, parameters, columns * 3).set(layout)
      row = 0
      nextY = 0
    },
    advance(y: number) {
      if (y < nextY) return true
      const height = heights[row]
      if (y !== nextY || height === undefined) return false
      const params = new Uint32Array(memory.buffer, parameters, columns * 3)
      const inputs = new Uint32Array(memory.buffer, addresses, columns)
      for (let c = 0; c < columns; c++) {
        const tile = frame.tiles[row * columns + c]
        const ptr = inputs[c]
        if (!tile || !ptr) return false
        params[3 * c + 2] = tile.data.length
        new Uint8Array(memory.buffer, ptr, tile.data.length).set(tile.data)
      }
      if (openRow(y, height) !== 0) return false
      row++
      nextY += height
      return true
    },
  }
}

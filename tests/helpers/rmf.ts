export function rmfBytes(
  bits: number,
  width: number,
  height: number,
  tiles: Uint8Array[],
  codec = 0,
  little = true,
  registered = false,
) {
  const size = tiles.reduce((n, t) => n + t.length, 1344 + tiles.length * 8)
  const b = new Uint8Array(size),
    v = new DataView(b.buffer)
  const word = (offset: number, n: number) => v.setUint32(offset, n, little)
  word(0, bits === 64 ? 0x57544d : 0x575352)
  word(4, 512)
  word(8, size)
  const tw = Math.ceil(width / tiles.length)
  for (const [i, n] of [
    bits,
    height,
    width,
    tiles.length,
    1,
    height,
    tw,
    height,
    width - tw * (tiles.length - 1),
  ].entries())
    word(52 + i * 4, n)
  word(96, 320)
  word(100, 1024)
  word(104, 1344)
  word(108, tiles.length * 8)
  b[208] = codec
  b[244] = Number(registered)
  v.setFloat64(152, 2, little)
  v.setFloat64(160, 10, little)
  v.setFloat64(168, 30, little)
  let offset = 1344 + tiles.length * 8
  for (const [i, tile] of tiles.entries()) {
    word(1344 + 8 * i, offset)
    word(1348 + 8 * i, tile.length)
    b.set(tile, offset)
    offset += tile.length
  }
  return b
}

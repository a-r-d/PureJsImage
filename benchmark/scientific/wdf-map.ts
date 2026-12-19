/** Small, regular WiRE map. Payload order is acquisition point, then channel. */
export function wdfMap(width: number, height: number, bands: number, fast: 'x' | 'y') {
  const points = width * height
  const originStride = 24 + points * 8
  const dataOffset = 512 + 64 + (20 + 2 * originStride) + (24 + 4 * bands) + 16
  const bytes = new Uint8Array(dataOffset + points * bands * 4)
  const view = new DataView(bytes.buffer)
  const text = new TextEncoder()
  const uint = (offset: number, value: number) => view.setUint32(offset, value, true)
  const count = (offset: number, value: number) => view.setBigUint64(offset, BigInt(value), true)
  let cursor = 0
  function block(id: string, length: number) {
    const start = cursor
    bytes.set(text.encode(id), start)
    uint(start + 4, 1)
    count(start + 8, length)
    cursor += length
    return start + 16
  }
  block('WDF1', 512)
  uint(60, bands)
  count(64, points)
  count(72, points)
  uint(80, 1)
  uint(84, 1)
  uint(88, bands)
  uint(92, 2)
  uint(132, 3)
  uint(152, 6)
  const map = block('WMAP', 64)
  uint(map, fast === 'y' ? 2 : 0)
  view.setFloat32(map + 20, 1, true)
  view.setFloat32(map + 24, 1, true)
  uint(map + 32, width)
  uint(map + 36, height)
  uint(map + 40, 1)
  const origin = block('ORGN', 20 + 2 * originStride)
  uint(origin, 2)
  for (let i = 0; i < 2; i++) {
    const record = origin + 4 + originStride * i
    uint(record, 0x80000003 + i)
    uint(record + 4, 5)
    bytes[record + 8] = i === 0 ? 88 : 89
  }
  const shifts = block('XLST', 24 + bands * 4)
  uint(shifts, 1)
  uint(shifts + 4, 1)
  for (let k = 0; k < bands; k++) view.setFloat32(shifts + 8 + 4 * k, 500 + k, true)
  const data = block('DATA', 16 + points * bands * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const point = fast === 'x' ? x + y * width : y + x * height
      view.setFloat64(origin + 28 + point * 8, x, true)
      view.setFloat64(origin + 28 + originStride + point * 8, y, true)
      for (let k = 0; k < bands; k++)
        view.setFloat32(data + 4 * (point * bands + k), x + 256 * y + k, true)
    }
  }
  return { bytes, dataOffset: data, shiftOffset: shifts + 8 }
}

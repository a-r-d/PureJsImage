// A 5 by 3 area grid. Compare these bytes with the Rasterio recipe in
// docs/geo-architecture.md. The two components have different signs and scales.
export function complexTiff(type: 'int16' | 'float32', little: boolean, rowsPerStrip: 1 | 3 = 3) {
  const integer = type === 'int16'
  const rowBytes = 5 * (integer ? 4 : 8)
  const single = rowsPerStrip === 3
  const scale = single ? 194 : 212
  const start = scale + 164
  const data = new Uint8Array(start + rowBytes * 3)
  const v = new DataView(data.buffer)
  const u16 = (at: number, n: number) => v.setUint16(at, n, little)
  const u32 = (at: number, n: number) => v.setUint32(at, n, little)
  u16(0, little ? 0x4949 : 0x4d4d)
  u16(2, 42)
  u32(4, 8)
  u16(8, 15)
  let offset = 10
  function tag(id: number, format: number, count: number, value: number) {
    u16(offset, id)
    u16(offset + 2, format)
    u32(offset + 4, count)
    if (format === 3 && count === 1) u16(offset + 8, value)
    else u32(offset + 8, value)
    offset += 12
  }
  tag(256, 3, 1, 5)
  tag(257, 3, 1, 3)
  tag(258, 3, 1, integer ? 32 : 64)
  tag(259, 3, 1, 1)
  tag(262, 3, 1, 1)
  tag(273, 4, single ? 1 : 3, single ? start : 200)
  tag(277, 3, 1, 1)
  tag(278, 3, 1, rowsPerStrip)
  tag(279, single ? 4 : 3, single ? 1 : 3, single ? rowBytes * 3 : 194)
  tag(284, 3, 1, 1)
  tag(339, 3, 1, integer ? 5 : 6)
  tag(33550, 12, 3, scale)
  tag(33922, 12, 6, scale + 24)
  tag(34735, 3, 32, scale + 72)
  tag(34737, 2, 28, scale + 136)
  if (!single) {
    for (let i = 0; i < 3; i++) {
      u16(194 + 2 * i, rowBytes)
      u32(200 + 4 * i, start + rowBytes * i)
    }
  }
  const model = [60, 60, 0, 0, 0, 0, 440720, 3751320, 0]
  for (const [i, n] of model.entries()) v.setFloat64(scale + 8 * i, n, little)
  const keys = [
    1, 1, 0, 7, 1024, 0, 1, 1, 1025, 0, 1, 1, 1026, 34737, 21, 0, 2049, 34737, 6, 21, 2054, 0, 1,
    9102, 3072, 0, 1, 26711, 3076, 0, 1, 9001,
  ]
  for (const [i, n] of keys.entries()) u16(scale + 72 + 2 * i, n)
  data.set(new TextEncoder().encode('NAD27 / UTM zone 11N|NAD27|'), scale + 136)
  const pairs = [
    -32768, 32767, 1, -1, 0, -4, 2, -9, 32767, -32768, -1, -11, 10, 0, 14, 47, 6, -512, -13, 1, 203,
    -3, -202, 12, 501, -13, 4444, 36, 5, -17,
  ]
  for (const [i, n] of pairs.entries()) {
    if (integer) v.setInt16(start + i * 2, n, little)
    else v.setFloat32(start + i * 4, i === 2 || i === 13 ? -0 : n / (i % 2 === 0 ? 4 : 8), little)
  }
  return data
}

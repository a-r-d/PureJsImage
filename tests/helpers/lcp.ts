// FARSITE v4 layouts validated with GDAL's LCP driver. See docs/geo-tiled-rasters.md.
export type ThemeCount = 5 | 7 | 8 | 10
export function lcpHeader(width: number, height: number, count: ThemeCount) {
  const data = new Uint8Array(7316)
  const v = new DataView(data.buffer)
  const crown = count === 8 || count === 10,
    ground = count === 7 || count === 10
  v.setInt32(0, crown ? 21 : 20, true)
  v.setInt32(4, ground ? 21 : 20, true)
  v.setInt32(8, -30, true)
  v.setInt32(4164, width, true)
  v.setInt32(4168, height, true)
  v.setFloat64(4172, 510000 + 12.5 * width, true)
  v.setFloat64(4180, 510000, true)
  v.setFloat64(4188, 4200000, true)
  v.setFloat64(4196, 4200000 - 7.5 * height, true)
  v.setFloat64(4208, 12.5, true)
  v.setFloat64(4216, 7.5, true)
  for (const [i, code] of [0, 0, 2, 0, 1, 3, 3, 3, 1, ground ? 1 : 0].entries())
    v.setInt16(4224 + 2 * i, code, true)
  return data
}
export function lcpBytes(count: ThemeCount) {
  const data = new Uint8Array(7316 + 15 * count * 2)
  data.set(lcpHeader(5, 3, count))
  const v = new DataView(data.buffer)
  const first = [-32768, -9999, -1, 0, 32767]
  for (let i = 0; i < 15; i++)
    for (let b = 0; b < count; b++) {
      const value = b === 0 ? (first[i] ?? i) : 100 * b + i
      v.setInt16(7316 + (i * count + b) * 2, value, true)
    }
  return data
}

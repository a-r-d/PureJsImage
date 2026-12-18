// Specification control checked with Rasterio. Every byte code appears
// at least once. The first stored row is the southernmost row.
export function irisFixture(latitude = 35, longitude = 12, radiusCm = 637100000) {
  const data = new Uint8Array(640 + 17 * 19)
  const view = new DataView(data.buffer)
  const short = (i: number, n: number) => view.setUint16(i, n, true)
  const word = (i: number, n: number) => view.setInt32(i, n, true)
  short(0, 27)
  short(2, 8)
  word(4, data.length)
  short(12, 26)
  short(14, 6)
  word(16, 320)
  short(24, 3)
  for (const pos of [32, 44, 56]) {
    word(pos, 36000)
    short(pos + 6, 2012)
    short(pos + 8, 1)
    short(pos + 10, 1)
  }
  const encoder = new TextEncoder()
  data.set(encoder.encode('CAPPI TEST  TEST        '), 74)
  word(100, 65000)
  word(104, 72000)
  word(112, 17)
  word(116, 19)
  word(120, 1)
  word(124, 8500)
  word(128, 9600)
  short(142, 2)
  short(156, 2)
  data[158] = 1
  word(180, 100000)
  data.set(encoder.encode('8.12'), 348)
  data.set(encoder.encode('8.12'), 356)
  word(440, Math.round((latitude * 2 ** 32) / 360))
  word(444, Math.round((longitude * 2 ** 32) / 360))
  word(552, radiusCm)
  for (let i = 640; i < data.length; i++) data[i] = (i - 640) % 256
  return data
}

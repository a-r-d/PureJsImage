// Synthetic byte rasters with a common north-up UTM grid. The primary
// tiled stream uses three reordered 8 KiB pages or two 16 KiB pages.
export function pciBytes(layout: 'BAND' | 'TILEV1' | 'TILEV2' | 'TILEV2-WIDE', bands = 1) {
  const tiled = layout !== 'BAND'
  const wide = layout === 'TILEV2-WIDE'
  const v2 = layout === 'TILEV2' || wide
  const width = 65,
    height = 65
  const area = width * height
  const table = 512 + 1024 * bands
  const raster = table + 512
  const imageBlocks = tiled ? 0 : Math.ceil((bands * area) / 512)
  const geo = raster + imageBlocks * 512
  const directory = geo + 4096
  const storage = directory + 2048
  const data = new Uint8Array(tiled ? storage + 1024 + 3 * 8192 : directory)
  const view = new DataView(data.buffer)
  const string = (p: number, s: string) => data.set(new TextEncoder().encode(s), p)
  const number = (p: number, len: number, n: number) => string(p, String(n).padStart(len))
  const word = (p: number, n: number) => view.setUint32(p, n, true)
  const short = (p: number, n: number) => view.setUint16(p, n, true)
  const segment = (id: number, type: string, pos: number, n: number) => {
    const offset = table + (id - 1) * 32
    string(offset, `A${type.padEnd(11)}`)
    number(offset + 12, 11, pos / 512 + 1)
    number(offset + 23, 9, n)
    data.fill(32, pos, pos + 1024)
  }
  data.fill(32, 0, raster)
  string(0, 'PCIDSK  SDK V1.0')
  number(16, 16, data.length / 512)
  number(304, 16, raster / 512 + 1)
  number(320, 16, imageBlocks)
  number(336, 16, 2)
  number(352, 8, 2 * bands)
  string(360, `${(tiled ? 'FILE' : 'BAND').padEnd(8)}MIXED`)
  number(376, 8, bands)
  number(384, 8, width)
  number(392, 8, height)
  string(400, 'METRE')
  number(408, 16, 2)
  number(424, 16, 3)
  number(440, 16, table / 512 + 1)
  number(456, 8, 1)
  number(464, 4, bands)
  for (let i = 0; i < bands; i++) {
    const p = 512 + i * 1024
    string(p + 160, '8U')
    if (tiled) {
      string(p + 64, '/SIS=0')
      for (const [j, value] of [0, 0, width, height, 1].entries()) number(p + 250 + 8 * j, 8, value)
    }
  }
  segment(1, '150GEOref', geo, 8)
  const g = geo + 1024
  data.fill(32, g, g + 3072)
  string(g, `${tiled ? 'POLYNOMIAL' : 'PROJECTION'}      PIXEL           UTM    11   E000`)
  number(g + 48, 8, 3)
  number(g + 56, 8, 3)
  for (const [i, n] of [500000, 2, 0, 4100000, 0, -3].entries()) {
    const field = n.toExponential(18).replace(/e([+-])(\d)$/u, 'D$10$2')
    const base = i < 3 ? (tiled ? 212 : 1980) : tiled ? 1642 : 2526
    string(g + base + (i % 3) * 26, field.padStart(26))
  }
  const sample = (x: number, y: number, band: number) => (7 * x + 11 * y + 19 * band + 1) % 251
  if (!tiled) {
    for (let i = 0; i < bands; i++)
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) data[raster + i * area + y * width + x] = sample(x, y, i)
    return data
  }
  segment(2, v2 ? '182TileDir' : '182SysBMDir', directory, 4)
  segment(3, v2 ? '182TileData' : '182SysBData', storage, 50)
  const d = directory + 1024
  const pages = wide ? [0, 1] : [1, 2, 0]
  const layerSize = 8192 + 9 * 1024
  string(d, 'VERSION  1')
  string(d + 509, 'L')
  short(d + 510, 1)
  if (v2) {
    word(d + 10, 1)
    word(d + 14, wide ? 16384 : 8192)
    short(d + 512, 2)
    word(d + 518, pages.length)
    word(d + 522, layerSize)
    word(d + 570, pages.length)
    for (const [i, page] of pages.entries()) {
      short(d + 586 + i * 6, 3)
      word(d + 588 + i * 6, page)
    }
  } else {
    number(d + 10, 8, 1)
    number(d + 18, 8, 3)
    number(d + 26, 8, 3)
    string(d + 128, 'SUBVERSION 1')
    for (const [i, page] of pages.entries()) {
      const p = d + 512 + i * 28
      number(p, 4, 3)
      number(p + 4, 8, page)
      number(p + 12, 8, 0)
      number(p + 20, 8, i < 2 ? i + 1 : -1)
    }
    number(d + 596, 4, 2)
    number(d + 600, 8, 0)
    number(d + 608, 12, layerSize)
  }
  const info = d + (v2 ? 530 : 620)
  for (const [i, n] of [width, height, 32, 32].entries()) word(info + 4 * i, n)
  string(info + 16, '8U  NONE    ')
  const payload = storage + 1024
  const index = wide ? payload : payload + 8192
  if (!v2) {
    data.fill(32, index, index + 128)
    for (const [i, n] of [width, height, 32, 32].entries()) number(index + 8 * i, 8, n)
    string(index + 32, '8U')
    string(index + 54, 'NONE')
  }
  for (let i = 0; i < 9; i++) {
    const pos = 8192 + 1024 * i
    if (v2) {
      word(index + 12 * i, pos)
      word(index + 12 * i + 8, 1024)
    } else {
      number(index + 128 + 12 * i, 12, pos)
      number(index + 236 + 8 * i, 8, 1024)
    }
    const tile = payload + (wide ? pos : i === 8 ? 0 : 16384 + i * 1024)
    for (let y = 0; y < 32; y++)
      for (let x = 0; x < 32; x++)
        data[tile + 32 * y + x] = sample((i % 3) * 32 + x, Math.floor(i / 3) * 32 + y, 0)
  }
  return data
}

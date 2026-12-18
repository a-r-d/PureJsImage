// Small uncompressed tiled GeoTIFFs served over HTTP Range, shaped like
// Earth Search sentinel-2-l2a band COGs.

const typeBytes = { 2: 1, 3: 2, 4: 4, 12: 8 } as const
type TagType = keyof typeof typeBytes

export interface CogOptions {
  readonly width: number
  readonly height: number
  readonly tile: number
  readonly bits: 8 | 16
  /** North-up [dx, 0, x, 0, dy, y]. */
  readonly transform: readonly [number, 0, number, 0, number, number]
  readonly epsg: number
  readonly noData?: number
  readonly sample: (x: number, y: number) => number
}

export function tiledGeoTiff(o: CogOptions): Uint8Array {
  const across = Math.ceil(o.width / o.tile),
    count = across * Math.ceil(o.height / o.tile)
  const sampleBytes = o.bits / 8,
    tileBytes = o.tile * o.tile * sampleBytes
  const [dx, , x0, , dy, y0] = o.transform
  const offsets = new Array<number>(count).fill(0)
  const entries: [number, TagType, number[]][] = [
    [256, 3, [o.width]],
    [257, 3, [o.height]],
    [258, 3, [o.bits]],
    [259, 3, [1]],
    [262, 3, [1]],
    [277, 3, [1]],
    [284, 3, [1]],
    [322, 3, [o.tile]],
    [323, 3, [o.tile]],
    [324, 4, offsets],
    [325, 4, new Array<number>(count).fill(tileBytes)],
    [339, 3, [1]],
    [33550, 12, [dx, -dy, 0]],
    [33922, 12, [0, 0, 0, x0, y0, 0]],
    // Projected, pixel-is-area, EPSG code.
    [34735, 3, [1, 1, 0, 3, 1024, 0, 1, 1, 1025, 0, 1, 1, 3072, 0, 1, o.epsg]],
  ]
  if (o.noData !== undefined)
    entries.push([42113, 2, [...`${o.noData}\0`].map((c) => c.charCodeAt(0))])
  let end = 8 + 2 + entries.length * 12 + 4
  const at = entries.map(([, type, values]) => {
    const size = values.length * typeBytes[type]
    if (size <= 4) return 0
    const start = end
    end += size + (size % 2)
    return start
  })
  for (let i = 0; i < count; i++) offsets[i] = end + i * tileBytes
  const bytes = new Uint8Array(end + count * tileBytes)
  const v = new DataView(bytes.buffer)
  v.setUint16(0, 0x4949)
  v.setUint16(2, 42, true)
  v.setUint32(4, 8, true)
  v.setUint16(8, entries.length, true)
  const put = (type: TagType, offset: number, value: number) => {
    if (type === 2) v.setUint8(offset, value)
    else if (type === 3) v.setUint16(offset, value, true)
    else if (type === 4) v.setUint32(offset, value, true)
    else v.setFloat64(offset, value, true)
  }
  for (const [i, [tag, type, values]] of entries.entries()) {
    const entry = 10 + i * 12
    v.setUint16(entry, tag, true)
    v.setUint16(entry + 2, type, true)
    v.setUint32(entry + 4, values.length, true)
    const base = at[i] || entry + 8
    if (at[i]) v.setUint32(entry + 8, base, true)
    for (const [j, value] of values.entries()) put(type, base + j * typeBytes[type], value)
  }
  for (let t = 0; t < count; t++) {
    const left = (t % across) * o.tile,
      top = Math.floor(t / across) * o.tile
    for (let r = 0; r < o.tile; r++)
      for (let c = 0; c < o.tile; c++) {
        const x = left + c,
          y = top + r
        if (x >= o.width || y >= o.height) continue
        const offset = (offsets[t] ?? 0) + (r * o.tile + c) * sampleBytes
        if (o.bits === 8) v.setUint8(offset, o.sample(x, y))
        else v.setUint16(offset, o.sample(x, y), true)
      }
  }
  return bytes
}

/** Serve byte ranges by URL path. `requests` lists every requested path in order. */
export function rangeServer(files: ReadonlyMap<string, Uint8Array>) {
  const requests: string[] = []
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input : input.url,
    )
    requests.push(url.pathname)
    const bytes = files.get(url.pathname)
    const range = /^bytes=(\d+)-(\d+)$/u.exec(new Headers(init?.headers).get('range') ?? '')
    if (!bytes || !range) return new Response(null, { status: 404 })
    const start = Number(range[1]),
      last = Math.min(Number(range[2]), bytes.length - 1)
    return new Response(bytes.slice(start, last + 1), {
      status: 206,
      headers: { 'content-range': `bytes ${start}-${last}/${bytes.length}` },
    })
  }
  return { fetch, requests }
}

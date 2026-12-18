import { ehdrReader } from '../../src/geo/readers/ehdr.ts'
import { ersReader } from '../../src/geo/readers/ers.ts'
import { lanReader } from '../../src/geo/readers/lan.ts'
import { lcpReader } from '../../src/geo/readers/lcp.ts'
import { nwtGrdReader } from '../../src/geo/readers/nwt-grd.ts'
import { pcrasterReader } from '../../src/geo/readers/pcraster.ts'
import type { ScientificOpenContext } from '../../src/scientific/reader.ts'
import { MemorySource } from '../../src/source.ts'
import { HttpRangeSource } from '../../src/sources/http-range.ts'
import { centerLabel } from './ehdr.ts'
import { demLabel } from './ers.ts'
import { lanHeader } from './lan.ts'
import { lcpHeader } from './lcp.ts'
import { grdHeader, northwoodWindow } from './northwood.ts'
import { pcrasterBytes } from './pcraster.ts'

const side = 40000
const ldd = pcrasterBytes(true).slice(0, 256)
const csf = new DataView(ldd.buffer)
csf.setUint32(100, side, true)
csf.setUint32(104, side, true)
const floats = [-9999, 1.25, -0.125, 2048.5, -3.5, 21]
const hdr = centerLabel.replace('NCOLS 5', 'NCOLS 40000').replace('NROWS 3', 'NROWS 40000')
const ers = demLabel
  .replace('NrOfLines = 2', 'NrOfLines = 40000')
  .replace('NrOfCellsPerLine = 3', 'NrOfCellsPerLine = 40000')

// Sparse logical files. Only the header and the lower right patch need storage.
// LAN uses line-interleaved bands and LCP uses pixel-interleaved themes.
export const rangeGrids = [
  {
    id: 'lan',
    reader: lanReader,
    name: 'tile.lan',
    header: lanHeader(side, side, 5, false),
    band: 4,
    rowBytes: 5 * side,
    step: 1,
    values: [25, 56, 240, 87, 44, 199],
  },
  {
    id: 'lcp',
    reader: lcpReader,
    name: 'tile.lcp',
    header: lcpHeader(side, side, 10),
    band: 9,
    rowBytes: 20 * side,
    step: 20,
    values: [-32768, -1, 257, 23, -9999, 32767],
  },
  {
    id: 'pcraster',
    reader: pcrasterReader,
    name: 'tile.map',
    header: ldd,
    band: 0,
    rowBytes: side,
    step: 1,
    values: [5, 1, 255, 9, 4, 2],
  },
  {
    id: 'nwt-grd',
    reader: nwtGrdReader,
    name: 'tile.grd',
    header: grdHeader(side, side),
    band: 0,
    rowBytes: 2 * side,
    step: 2,
    values: [1, 2, 0, 62001, 32768, 65535],
  },
  {
    id: 'ehdr',
    reader: ehdrReader,
    name: 'tile.bil',
    header: new Uint8Array(),
    band: 0,
    rowBytes: 4 * side,
    step: 4,
    values: floats,
  },
  {
    id: 'ers',
    reader: ersReader,
    name: 'tile',
    header: new Uint8Array(512),
    band: 0,
    rowBytes: 4 * side,
    step: 4,
    values: floats,
  },
]
export type RangeGrid = (typeof rangeGrids)[number]
export function sparseGrid(g: RangeGrid) {
  const end = g.header.length + side * g.rowBytes
  const size = end + (g.id === 'nwt-grd' ? 4 : 0)
  const patches = [{ offset: 0, bytes: g.header }]
  for (const [i, v] of g.values.entries()) {
    const bytes = new Uint8Array(g.step === 20 ? 2 : g.step)
    const view = new DataView(bytes.buffer)
    if (g.step === 1) bytes[0] = v
    else if (g.step === 4) view.setFloat32(0, v, g.id === 'ehdr')
    else if (g.step === 2) view.setUint16(0, v, true)
    else view.setInt16(0, v, true)
    const offset = end - (i < 3 ? g.rowBytes : 0) - (2 - (i % 3)) * g.step - bytes.length
    patches.push({ offset, bytes })
  }
  return { size, patches, sidecar: g.id === 'ers' ? ers : g.id === 'ehdr' ? hdr : undefined }
}

const blockBytes = 4096
export function rangeResponse(g: RangeGrid, range: string | null) {
  const { size, patches } = sparseGrid(g)
  const m = /^bytes=(\d+)-(\d+)$/.exec(range ?? '')
  const start = Number(m?.[1]),
    end = Number(m?.[2]) + 1
  if (
    !m ||
    start >= end ||
    end > size ||
    end - start > blockBytes ||
    (start !== 0 && !patches.some((p) => p.offset < end && p.offset + p.bytes.length > start))
  )
    throw Error(`${g.id} unexpected range ${range}`)
  const data = new Uint8Array(end - start)
  if (g.id === 'pcraster') data.fill(255)
  for (const p of patches) {
    const lo = Math.max(p.offset, start),
      hi = Math.min(p.offset + p.bytes.length, end)
    if (hi > lo) data.set(p.bytes.subarray(lo - p.offset, hi - p.offset), lo - start)
  }
  return {
    data,
    headers: {
      'Content-Range': `bytes ${start}-${end - 1}/${size}`,
      'Content-Length': String(data.length),
      ETag: '"grid-1"',
    },
  }
}

function context(g: RangeGrid, source: HttpRangeSource): ScientificOpenContext {
  const primary = { id: g.id, name: g.name, source }
  const label = (name: string, text: string) => ({
    id: name,
    name,
    source: new MemorySource(new TextEncoder().encode(text)),
  })
  if (g.id === 'ers')
    return {
      primary: label('tile.ers', ers),
      companions: {
        async resolve(r) {
          return r.kind === 'relative-name' && r.name === 'tile' ? primary : undefined
        },
      },
    }
  if (g.id === 'ehdr')
    return {
      primary,
      companions: {
        async resolve(r) {
          return r.kind === 'relative-name' && r.name === 'tile.hdr'
            ? label(r.name, hdr)
            : undefined
        },
      },
    }
  return { primary }
}

export async function exerciseRangeGrid(g: RangeGrid, url?: string) {
  const controller = new AbortController()
  let cancel = false,
    aborted = false,
    requests = 0
  const source = await HttpRangeSource.open(url ?? 'https://example.invalid/grid', {
    blockBytes,
    maxCacheBytes: blockBytes * 2,
    fetch: async (input, init) => {
      if (++requests > 8) throw Error('Excessive requests')
      if (cancel) {
        cancel = false
        // Pause a physical request until cancellation reaches the transport.
        const signal = init?.signal
        if (!signal) throw Error('No transfer signal')
        return new Promise<Response>((_, reject) => {
          const timer = setTimeout(() => reject(Error('Transfer was not cancelled')), 1000)
          signal.addEventListener(
            'abort',
            () => {
              aborted = true
              clearTimeout(timer)
              reject(signal.reason)
            },
            { once: true },
          )
          queueMicrotask(() => controller.abort())
        })
      }
      if (url) return fetch(input, init)
      const { data, headers } = rangeResponse(g, new Headers(init?.headers).get('range'))
      return new Response(data, { status: 206, headers })
    },
  })
  const input = context(g, source)
  if (!(await g.reader.probe(input)).confidence) throw Error(`Probe failed ${g.id}`)
  const doc = await g.reader.open(input)
  try {
    const ds = await doc.openDataset(g.id === 'nwt-grd' ? 'codes' : 'grid')
    const region = { x: side - 3, y: side - 2, width: 3, height: 2 }
    const read = (signal?: AbortSignal) => northwoodWindow(ds, [g.band], region, signal)
    cancel = true
    try {
      await read(controller.signal)
      throw Error('Read ignored cancellation')
    } catch (e) {
      if (!(e instanceof Error) || e.name !== 'AbortError') throw e
    }
    if (!aborted || source.stats.abortedConsumers === 0) throw Error('Missing cancellation')
    for (let i = 0; i < 2; i++) {
      const before = requests
      const result = await read()
      if (result.length !== 6 || g.values.some((v, i) => !Object.is(v, result[i])))
        throw Error(`${g.id} unexpected window ${result}`)
      if (i === 1 && requests !== before) throw Error('Cache miss on repeated window')
    }
    if (g.id === 'nwt-grd') {
      // GDAL NWT_GRD exposes elevations on band four, not the stored codes.
      const scaled = await northwoodWindow(await doc.openDataset('grid'), [0], region)
      const expected = [-300, -299.99237060546875, Math.fround(-1e37), 173.03689575195312, -50, 200]
      if (expected.some((value, i) => value !== scaled[i])) throw Error('GRD scale mismatch')
    }
    const stats = source.stats
    if (
      source.size !== sparseGrid(g).size ||
      stats.transferBytes > 4 * blockBytes + 1 ||
      stats.cacheBytes > 2 * blockBytes ||
      stats.cacheHits < 2
    )
      throw Error('Range budget exceeded')
    return { id: g.id, size: source.size, ...stats }
  } finally {
    await doc.close?.()
  }
}

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test } from '@playwright/test'
import { loadBundles } from './load-bundles.ts'

declare const geo: typeof import('../src/geo/readers/geozarr/index.ts')

// Zarr Python, oracles/cloud_zarr.py. The three samples start at column 120, row 100.
const windows = [
  {
    slug: 'sentinel-1-rtc-32upb',
    variable: 'vv',
    time: 1,
    stamp: '1782407230000000000',
    chunk: 'r120m/vv/c/1/0/0',
    samples: [0.257586270570755, 0.24674606323242188, 0.21569916605949402],
  },
  {
    slug: 'sentinel-2-reflectance-26smj',
    variable: 'b04',
    time: null,
    stamp: null,
    chunk: 'r120m/b04/c/0/0',
    samples: [0.030574999749660492, 0.030899999663233757, 0.03212499991059303],
  },
  {
    slug: 'arco-era5-temperature',
    variable: '2m_temperature',
    time: 701280,
    stamp: '701280',
    chunk: '2m_temperature/701280.0.0',
    samples: [265.75537109375, 265.9561767578125, 266.15081787109375],
  },
]

function pinnedObjects(root: string, slug: string) {
  const spec: unknown = JSON.parse(
    readFileSync(resolve(root, `catalog/cases/geo/geo-geozarr-${slug}.json`), 'utf8'),
  )
  if (!spec || typeof spec !== 'object' || !('assets' in spec) || !Array.isArray(spec.assets))
    throw Error('Missing GeoZarr case assets')
  const objects = new Map<string, Buffer>()
  for (const item of spec.assets) {
    const asset: unknown = item
    if (
      !asset ||
      typeof asset !== 'object' ||
      !('sha256' in asset) ||
      typeof asset.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/u.test(asset.sha256) ||
      !('path' in asset) ||
      typeof asset.path !== 'string'
    )
      throw Error('Invalid GeoZarr asset')
    const hash = asset.sha256
    const data = readFileSync(resolve(root, '.cache/blobs/sha256', hash.slice(0, 2), hash))
    expect(createHash('sha256').update(data).digest('hex')).toBe(hash)
    objects.set(asset.path, data)
  }
  return objects
}

const corpus = process.env.PUREJSIMAGE_CORPUS
if (corpus)
  for (const ref of windows)
    test(`reads a bounded HTTP window of ${ref.slug}`, async ({ page }) => {
      const objects = pinnedObjects(corpus, ref.slug)
      const climate = ref.variable === '2m_temperature'
      const paths = new Set<string>()
      let payload = 0
      await page.goto('/')
      await loadBundles(page, { geo: 'src/geo/readers/geozarr/index.ts' })
      await page.route('**/cloud/**', async (route) => {
        const request = route.request()
        const path = new URL(request.url()).pathname.slice('/cloud/'.length)
        paths.add(path)
        const data = objects.get(path)
        if (!data) return route.fulfill({ status: 404 })
        const headers = { 'accept-ranges': 'bytes', 'content-length': String(data.length) }
        if (request.method() === 'HEAD') return route.fulfill({ headers })
        const match = /^bytes=(\d+)-(\d+)$/u.exec(request.headers().range ?? '')
        if (!match) return route.fulfill({ status: 416 })
        const start = Number(match[1])
        const end = Math.min(Number(match[2]), data.length - 1)
        const body = data.subarray(start, end + 1)
        // The HTTP source probes byte zero for the object length before reading blocks.
        if (path === ref.chunk && (start !== 0 || end !== 0)) payload += body.length
        return route.fulfill({
          status: 206,
          headers: {
            ...headers,
            'content-range': `bytes ${start}-${end}/${data.length}`,
            'content-length': String(body.length),
          },
          body,
        })
      })
      const result = await page.evaluate(
        async ({ ref, climate }) => {
          const variables = [ref.variable]
          const doc = await geo.openGeoZarrHttp(
            new URL(climate ? '/cloud/.zgroup' : '/cloud/zarr.json', location.href),
            {
              conventionMode: 'compatibility',
              http: { blockBytes: 65536 },
              selection: climate
                ? { kind: 'cf-latlon', variables }
                : { kind: 'group-pyramid', variables, levels: ['r120m'] },
            },
          )
          try {
            const ds = await doc.openDataset(ref.variable)
            const { x, y } = ds.descriptor.spatialDimensions
            const stamp =
              ref.time === null
                ? null
                : (await ds.readAxisCoordinates({ axisId: 'time', start: ref.time, length: 1 }))
                    .values[0]
            const view = ds.createView({
              levelId: ds.descriptor.primaryLevelId,
              spatialDimensions: [x.id, y.id],
              sourceBands: [0],
              nonSpatial:
                ref.time === null ? [] : [{ axisId: 'time', kind: 'index', index: ref.time }],
            })
            const samples: number[] = []
            for await (const tile of view.readPixelRegion({
              region: { x: 120, y: 100, width: 3, height: 1 },
            })) {
              try {
                for (const v of tile.data) samples.push(Number(v))
              } finally {
                tile.release()
              }
            }
            return { samples, stamp, io: doc.inspectStructure().io }
          } finally {
            await doc.close?.()
          }
        },
        { ref, climate },
      )
      expect(result.samples).toEqual(ref.samples)
      expect(result.stamp).toBe(ref.stamp)
      expect([...paths].filter((p) => p.includes('/c/') || /^2m_temperature\/\d/u.test(p))).toEqual(
        ref.variable === 'vv' ? ['r120m/time/c/0', ref.chunk] : [ref.chunk],
      )
      const size = objects.get(ref.chunk)?.length ?? 0
      expect(payload).toBeGreaterThan(0)
      if (climate) expect(payload).toBe(size)
      else {
        expect(payload).toBeLessThan(size / 2)
        expect(result.io).toMatchObject({ shardIndexReads: 1, shardPayloadRanges: 1 })
      }
    })

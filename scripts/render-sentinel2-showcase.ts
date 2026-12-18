/**
 * Render the Sentinel-2 true color image shown on the homepage and the /geo/ page.
 *
 *   node scripts/render-sentinel2-showcase.ts
 *
 * The script makes one STAC search on Earth Search and HTTP range reads of one
 * public Sentinel-2 L2A COG, then resizes and encodes the window with PureJsImage.
 * It needs network access. No test runs it.
 * Contains modified Copernicus Sentinel data 2024.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { jpegCodec } from '../src/codec-entries/jpeg.ts'
import { openStacAsset, searchStacItems } from '../src/geo/browser.ts'
import { createGeoTiffReader } from '../src/geo/readers/geotiff.ts'
import { createImageLibrary } from '../src/index.ts'

const endpoint = 'https://earth-search.aws.element84.com/v1/search'
const assetOrigin = 'https://sentinel-cogs.s3.us-west-2.amazonaws.com'
const itemId = 'S2B_10SEG_20240627_0_L2A'
// The 8-bit true color image (TCI). 10 m pixels in UTM zone 10N (EPSG:32610).
const assetKey = 'visual'
const expectedTransform = [10, 0, 499980, 0, -10, 4200000] as const
// Native pixel window over the Newark and Fremont salt ponds, east of the Dumbarton
// Bridge. It is 14.4 km by 9.6 km and reads four 1024 x 1024 COG tiles.
const region = { x: 7776, y: 4480, width: 1440, height: 960 } as const
const output = { width: 720, height: 480, quality: 80 } as const
const outputPath = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'docs-astro/public/assets/readme/sentinel2-sf-bay.jpg',
)

const items = await searchStacItems({
  endpoint,
  collections: ['sentinel-2-l2a'],
  bbox: [-122.1, 37.45, -122.0, 37.5],
  datetime: '2024-06-27T00:00:00Z/2024-06-27T23:59:59Z',
  limit: 5,
})
const item = items.find((entry) => entry.id === itemId)
if (item === undefined) throw new Error(`Earth Search did not return ${itemId}`)
const transform: unknown = item.assets.get(assetKey)?.fields['proj:transform']
if (
  !Array.isArray(transform) ||
  !expectedTransform.every((value, index) => transform[index] === value)
)
  throw new Error(`The ${assetKey} asset grid changed: ${JSON.stringify(transform)}`)

const source = await openStacAsset(item, assetKey, {
  allowedOrigins: [assetOrigin],
  // Hold a whole compressed tile so neighboring reads do not fetch it twice.
  maxCacheBytes: 8 * 1024 * 1024,
})
const reader = createGeoTiffReader({
  limits: { maxInputBytes: 536_870_912, maxPixels: 130_000_000 },
})
const document = await reader.open({ primary: { id: assetKey, source } })
const rgb = new Uint8Array(region.width * region.height * 3)
try {
  const entry = document.datasets[0]
  if (entry === undefined) throw new Error('The TCI asset has no raster grid')
  const dataset = await document.openDataset(entry.id)
  const view = dataset.createView({
    levelId: dataset.descriptor.primaryLevelId,
    spatialDimensions: ['x', 'y'],
    nonSpatial: [],
    sourceBands: [0, 1, 2],
  })
  for await (const tile of view.readPixelRegion({ region })) {
    try {
      if (
        !(tile.data instanceof Uint8Array) ||
        tile.layout !== 'interleaved' ||
        tile.componentCount !== 3
      )
        throw new Error('Expected interleaved 8-bit RGB tiles')
      for (let row = 0; row < tile.height; row += 1) {
        const start = row * tile.rowStrideElements
        const target = ((tile.y - region.y + row) * region.width + tile.x - region.x) * 3
        rgb.set(tile.data.subarray(start, start + tile.width * 3), target)
      }
    } finally {
      tile.release()
    }
  }
} finally {
  await document.close?.()
}

const images = createImageLibrary([jpegCodec])
const jpeg = await images
  .fromRaw(rgb, { width: region.width, height: region.height, format: 'rgb8', ownership: 'borrow' })
  .resize({ width: output.width, height: output.height, kernel: 'lanczos3' })
  .jpeg({ quality: output.quality, optimize: true })
  .toBuffer()
await mkdir(dirname(outputPath), { recursive: true })
await writeFile(outputPath, jpeg)
const { bytesFetched, requests } = source.stats
console.log(
  `${itemId} ${assetKey} ${region.width}x${region.height} at (${region.x}, ${region.y}) -> ` +
    `${output.width}x${output.height}, ${jpeg.byteLength} bytes`,
)
console.log(`Fetched ${bytesFetched} bytes in ${requests} range requests`)

# Read a satellite window from a public archive

Use Node 24 or a modern browser with the local build on this branch. The
`geo/browser` entry works in both. Search by longitude, latitude and time,
choose an item, then open a single asset with HTTP Range.

```ts
import { searchStacItems, openStacAsset } from 'purejsimage/geo/browser'
import { createGeoTiffReader } from 'purejsimage/geo/readers/geotiff'

const [item] = await searchStacItems({
  endpoint: 'https://earth-search.aws.element84.com/v1/search',
  collections: ['sentinel-2-l2a'],
  bbox: [-122.45, 37.7, -122.44, 37.71],
  datetime: '2024-06-27T00:00:00Z/2024-06-27T23:59:59Z',
  limit: 1,
})
if (item?.id !== 'S2B_10SEG_20240627_0_L2A') throw Error('Check the scene ID')
const source = await openStacAsset(item, 'red', {
  allowedOrigins: ['https://sentinel-cogs.s3.us-west-2.amazonaws.com'],
})
const reader = createGeoTiffReader({
  limits: { maxInputBytes: 536870912, maxPixels: 130000000 },
})
const doc = await reader.open({ primary: { id: 'red', source } })
try {
  const band = doc.datasets[0]
  if (!band) throw Error('No grid')
  const dataset = await doc.openDataset(band.id)
  const view = dataset.createView({
    levelId: dataset.descriptor.primaryLevelId,
    spatialDimensions: ['x', 'y'], nonSpatial: [], sourceBands: [0],
  })
  const region = { x: 4901, y: 2691, width: 5, height: 3 }
  for await (const tile of view.readPixelRegion({ region })) {
    try {
      console.log(tile.data[0], source.stats.bytesFetched)
    } finally {
      tile.release()
    }
  }
} finally {
  await doc.close?.()
}
```

The first raw red sample was 1456. With `nir` it was 2070. Rasterio read the
same 15 values in each window from the Earth Search Sentinel-2 COGs
(modified Copernicus Sentinel data 2024). The two objects totaled 464,066,073
bytes. Range response bodies totaled 7,864,322 bytes with default blocks.
The reader limits above admit the source dimensions and file size. They do
not request a full raster. The search box selects scenes. The window uses
native pixel indices and does not clip to the search box.

## Limits

- [STAC Item Search](https://api.stacspec.org/v1.0.0/item-search/) uses one
  HTTPS GET page of up to 100 items and 4 MiB of decoded JSON. No links are
  followed. Use an application-controlled endpoint and allowlist. The client
  sends no cookies and disallows redirects.
- Select absolute HTTPS assets. For archives that require temporary signed
  queries, provide an application-owned `sign(href)` function that keeps the
  same origin and path. Keep signed URLs out of logs. A browser requires
  compatible CORS and visible Content-Range headers or explicit
  `allowHeadSizeFallback`. Whole-file HTTP 200 responses are rejected.
- The source works with other readers. STAC extension metadata is exposed in
  `asset.fields`. A raw GeoTIFF window has no implied reflectance correction.
  See [optical products](geo-optical.md) for calibration from product metadata.

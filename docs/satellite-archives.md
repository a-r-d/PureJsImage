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
- Pass `signal` to cancel a search. On `openStacAsset`, `openSignal` applies to
  signing and opening. Use `lifetimeSignal` to cancel those steps and later
  reads. Canceling stops the wait for a custom signer, which may keep running.
- Select absolute HTTPS assets. For archives that require temporary signed
  queries, provide an application-owned `sign(href)` function that keeps the
  same origin and path. PureJsImage records the unsigned asset URL as the
  source identity and leaves query strings out of its errors. Keep signed URLs
  out of your own logs too. A browser requires compatible CORS and visible
  Content-Range headers or explicit `allowHeadSizeFallback`. Whole-file
  HTTP 200 responses are rejected.
- Redirects are rejected, including when a custom `fetch` follows them.
- The source works with other readers. STAC extension metadata is exposed in
  `asset.fields`. A raw GeoTIFF window has no implied reflectance correction.
  See [optical products](geo-optical.md) for calibration from product metadata.

## Read a temperature or vegetation product

These explicit functions take the same input context as a reader. They read
one native window of up to 1,048,576 pixels. Use zero-based column and row
coordinates. The array `raw` keeps signed int16 storage. `valid` contains
one byte per cell. A zero means the stored code was missing or outside the
declared range. The Float32 array `values` holds NaN for those cells. Check
the product's separate quality flags before interpreting a measurement.

```ts
import { createScientificPathContext } from 'purejsimage/scientific/node'
import { readSatelliteTemperature } from 'purejsimage/geo/readers/netcdf4'
import { readModisVegetation } from 'purejsimage/geo/readers/geotiff'

const lst = await readSatelliteTemperature(await createScientificPathContext('LST_in.nc'),
  { x: 891, y: 452, width: 7, height: 3 })
console.log(lst.product, lst.unit, lst.values)
const vi = await readModisVegetation(await createScientificPathContext('ndvi.tif'),
  { x: 1415, y: 2018, width: 7, height: 3 })
console.log(vi.product, vi.values, vi.grid.pixelToWorld)
```

| Input | Numerical output | Tested scope |
| --- | --- | --- |
| [Sentinel-3 SLSTR](https://sentiwiki.copernicus.eu/web/slstr-products) LST_in.nc | Land surface temperature in K | Main LST variable, nadir grid, S3B |
| [JPSS VIIRS](https://www.star.nesdis.noaa.gov/jpss/lst.php) | Land surface temperature in K | NOAA-20 JPSSRR_LST, Rows and Columns |
| [GOES ABI](https://www.goes-r.gov/products/baseline-cloud-moisture-imagery.html) | Top-of-atmosphere brightness temperature in K | GOES-16 CMIPC mode 6 channel 13 |
| [Terra MOD13Q1.061](https://doi.org/10.5067/MODIS/MOD13Q1.061) | 16-day NDVI or EVI | 250 m Planetary Computer COGs, 4800 × 4800, DOI and band metadata required |

The thermal reader checks HDF5 dimension references and applies the file's
scale and offset after masking. GOES uses unsigned codes stored in int16.
Codes above 4095, including fill stored as −1, are invalid. No thermal profile
assigns a map transform, navigates the swath or applies cloud filtering.

The MODIS files report 10000 as their TIFF scale. For these index products
divide valid stored values from −2000 through 10000 by 10000. The function
returns the original grid and spatial reference separately. A generic
GeoTIFF read still reports the file's scale. This profile excludes HDF-EOS
containers and other vegetation products.

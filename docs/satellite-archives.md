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

## Calculate NDVI or a cloud mask from a STAC item

`openSentinel2StacScene` from `purejsimage/geo/readers/sentinel2` opens an
Earth Search `sentinel-2-c1-l2a` or `sentinel-2-l2a` item for
[`analyzeSatelliteRegion`](geo-optical.md#analyze-a-satellite-window). It
works in Node and in browsers. It opens the `blue`, `green`, `red`, `nir`
and `scl` band files with `openStacAsset`, so it takes the same
`allowedOrigins`, `sign`, `fetch`, `openSignal`, `lifetimeSignal` and
`allowHeadSizeFallback` options. List the products you plan to calculate in
`products`. Only the files those products need are opened. Without
`products`, all five are opened.

```ts
import { analyzeSatelliteRegion, renderSatelliteLayer } from 'purejsimage/geo'
import { searchStacItems } from 'purejsimage/geo/browser'
import { openSentinel2StacScene } from 'purejsimage/geo/readers/sentinel2'

const [item] = await searchStacItems({
  endpoint: 'https://earth-search.aws.element84.com/v1/search',
  collections: ['sentinel-2-c1-l2a'],
  bbox: [-122.45, 37.7, -122.44, 37.71],
  datetime: '2024-06-27T00:00:00Z/2024-06-27T23:59:59Z',
  limit: 1,
})
if (item?.id !== 'S2B_T10SEG_20240627T185741_L2A') throw Error('Check the scene ID')
const scene = await openSentinel2StacScene(item, {
  allowedOrigins: ['https://e84-earth-search-sentinel-data.s3.us-west-2.amazonaws.com'],
  products: ['ndvi', 'cloud-mask'],
})
try {
  const result = await analyzeSatelliteRegion(scene, {
    region: { x: 4901, y: 2691, width: 5, height: 3 },
    products: ['ndvi', 'cloud-mask'],
  })
  const [ndvi, mask] = result.layers
  if (!ndvi || !mask) throw Error('Missing layers')
  console.log(ndvi.data[0], mask.data[0])
  const rgba = renderSatelliteLayer(ndvi)
  console.log(rgba.slice(0, 4))
} finally {
  await scene.close?.()
}
```

The first NDVI was about 0.17413 and the first mask code was 0. The item
declares scale 0.0001 and offset -0.1 for both bands, so red 2456 is
reflectance 0.1456 and near infrared 3070 is 0.207. Then
(0.207 - 0.1456) / (0.207 + 0.1456) is 0.17413. Dark pixels can have negative
reflectance after the offset, so NDVI can fall outside -1 to 1.

- Each band uses the `scale`, `offset` and `nodata` from its own
  `raster:bands` entry. The function needs exactly one entry per band, with
  `nodata` 0, `data_type` `uint16` and a positive scale and an offset. `scl`
  must be unscaled `uint8` codes. A missing or different value raises an
  error before any file is requested. Nothing is inferred from the
  processing baseline.
- The older `sentinel-2-l2a` collection stores each value with the offset
  already applied, but its `raster:bands` entries still declare the offset.
  Its items say so with `earthsearch:boa_offset_applied: true`. For those
  items the declared scale is used and the offset is not applied again. An
  item without that property set to true raises an error. For the window
  above, `S2B_10SEG_20240627_0_L2A` stores red 1456 and near infrared 2070,
  1000 lower than the C1 copy, and gives the same NDVI.
- A band file that reports another sample type, nodata value, scale or offset
  than its STAC entry is rejected when it is opened.
- The scene uses the same dataset IDs as the [SAFE reader](geo-optical.md#sentinel-2-level-2a):
  `B02`, `B03`, `B04`, `B08` and `SCL_20m`. Results use the 10 m grid. The
  analysis checks that the 10 m bands share one CRS, transform and size, and
  that `scl` has the same origin at 20 m. Each 10 m pixel gets the class of
  the 20 m pixel that contains it.
- Windows, outputs, the 1,048,576 pixel limit and `signal` work as described
  in [Analyze a satellite window](geo-optical.md#analyze-a-satellite-window).
  A request for a layer that was not opened raises an error that names it.
  For example, `maskClouds: true` needs `cloud-mask` in `products`. A scene
  for `cloud-mask` alone also opens `red` to set the 10 m grid.
- Only the `sentinel-2-c1-l2a` and `sentinel-2-l2a` collections are
  accepted. Planetary Computer items use other asset names and declare no
  scale or offset, so they are rejected. Surface temperature is not
  available for Sentinel-2. Each opened file keeps its own range cache.
  Close the scene when you are done.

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

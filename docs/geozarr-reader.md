# GeoZarr reader

`purejsimage/geo/readers/geozarr` opens read-only GeoZarr rasters through the existing generic Zarr
store and chunk engine. It supports Zarr v2, Zarr v3, regular chunks, supported v3 shards, HTTP
object stores, ZIP stores, and caller-supplied object stores. The Node-only
`purejsimage/geo/readers/geozarr/node` entry opens local directory stores.

The default path requires GeoZarr `spatial` metadata and validates conventions
strictly. The [cloud selections](#selecting-cloud-arrays) also support regular
Zarr v2 climate grids with explicit latitude and longitude vectors.
For an unregistered array with legacy labels, see [pixel-only reads](#pixel-only-reads).

## Opening stores

Open a remote store root without listing it:

```ts
import { openGeoZarrHttp } from 'purejsimage/geo/readers/geozarr'

const document = await openGeoZarrHttp('https://example.org/elevation.zarr')
const dataset = await document.openDataset(document.datasets[0]!.id)
```

Open a local directory in Node.js:

```ts
import { openGeoZarrDirectory } from 'purejsimage/geo/readers/geozarr/node'

const document = await openGeoZarrDirectory('/data/elevation.zarr')
```

`openGeoZarrObjectStore()` accepts the same runtime-neutral `ZarrObjectStore` contract used by the
generic substrate. `geoZarrReader.open()` accepts the scientific resource context used by other
format readers. A ZIP source can be the primary resource in that context.

Always close the document when the store is no longer needed. Closing clears the shared Zarr caches
and forwards closure to the owned object-store adapter.

## Pixel-only reads

The corpus fixture `geo/geozarr/int16-2x3` is a Zarr v3 array. It carries
`_ARRAY_DIMENSIONS: ["y", "x"]` as a user attribute. The standard
[`dimension_names` field](https://zarr-specs.readthedocs.io/en/latest/v3/core/index.html#dimension-names)
is absent. GDAL 3.12.2 reports no CRS or geotransform. The reader keeps the
original `crs` string and six `transform` numbers in
`document.metadata.unverifiedGeoreferencing`. It does not apply them.

For this layout, opt in with `createGeoZarrReader({ pixelSpaceOnly: true })`
or pass the same option to the directory opener. For example, read the last
column in Node.js from a materialized corpus directory.

```ts
import { openGeoZarrDirectory } from 'purejsimage/geo/readers/geozarr/node'

const doc = await openGeoZarrDirectory('int16-2x3', { pixelSpaceOnly: true })
try {
  const array = await doc.pixelSpace?.openDataset('pixels')
  if (!array) throw Error('Expected a pixel array')
  for await (const block of array.readPlane({
    displayAxes: ['x', 'y'], fixedIndices: [], x: 2, y: 0, width: 1, height: 2,
  })) {
    try {
      const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
      for (let row = 0; row < block.height; row++) {
        console.log(view.getInt16(row * block.stride))
      }
    } finally {
      block.release?.()
    }
  }
} finally {
  await doc.close?.()
}
```

The values are −1 and 42. Both are valid. The [byte-pinned test](../tests/helpers/geozarr-pixels.ts)
also checks all six values and the bottom edge against Zarr 3.4.2 and Rasterio 1.5.2.
The GDAL mask treats the zero fill value as missing for this profile.
The [four-chunk control](../tests/geo-geozarr-reader.test.ts) includes a stored zero.
Read requests fetch only intersecting chunks and follow the same region byte limit.

This mode accepts two-dimensional root arrays with little-endian int16 values,
the bytes codec, default slash-separated chunk keys, zero fill and only the
three attributes listed above. Both axes are indices. The map dataset list
is empty. The reader rejects convention declarations and group options in
this mode. The default reader never retries a failed grid read as pixels.
Successful numeric reads establish no GeoZarr convention or draft conformance.

## Bounded discovery

The reader opens the root metadata first. A `multiscales.layout` value names the exact level assets
that may be opened. A root array is one dataset. A group without a multiscale layout requires the
caller to provide bounded `candidateArrayPaths` or a CF grid selection. The reader does
not list a remote bucket and does not combine sibling arrays because their shapes happen to match.

Each level prefers an explicit `spatial:transform`. If a derived level omits one, the reader uses a
declared multiscale scale and translation only when they are sufficient to compose an affine from
the named source level. An explicit transform that disagrees with the relative transform produces a
typed warning. Level dimensions do not need power-of-two relationships and origins may differ.

## Axes and reads

Zarr `dimension_names` remain in source order. The two `spatial:dimensions` become X and Y. Other
dimensions become band, time, vertical, depth, ensemble, scenario, or neutral custom axes. A view
must select every non-spatial axis by index or bounded range. A band dimension remains an axis. It
is not flattened into component metadata.

Pixel-region reads call the generic Zarr region planner. Only intersecting chunks or shard indexes
and inner chunks are read. Output remains bounded into rows and uses the existing scientific
`RasterBlock` and `NumericTile` conversion. Fill values are applied by the generic Zarr engine.
Nodata, scale, and offset remain explicit band metadata. The native stored sample type is preserved.

Declared one-dimensional coordinate arrays are opened as metadata during discovery and read only
when `readAxisCoordinates()` is called. Coordinate value reads have a separate value limit. Large
coordinate arrays are not embedded in the descriptor.

## Diagnostics

`GeoZarrDocument.inspectStructure()` returns JSON-safe evidence for:

- the Zarr version, root node, and selected metadata object;
- matched convention UUIDs and version evidence;
- datasets, arrays, dimensions, CRS, grids, levels, and resampling methods;
- logical chunk shapes and outer shard shapes;
- codecs and fill values;
- metadata and chunk requests and bytes;
- unique transferred bytes where the HTTP source can measure them;
- generic and HTTP cache hits, coalesced HTTP consumers, cancellation, and cache bytes; and
- convention compatibility warnings.

The report is diagnostic evidence. It does not certify a store layout or validate an external
catalog.

## Scope

The reader does not transform coordinates, write Zarr data, fetch convention schemas at runtime,
enumerate catalogs, interpret STAC, guess spectral band names, or load unrelated sibling arrays.
OME-Zarr keeps its current public APIs and uses the same lower Zarr implementation.

## Selecting cloud arrays

Use `selection` to name variables and levels before a read. The reader opens the
requested members directly. It never lists a bucket. These examples target the
[Sentinel-2 reflectance pyramid](https://cogeotiff.github.io/rio-tiler/latest/blog/2026/11/19/anatomy-of-a-tile-request-cog-vs-geozarr/)
and the [ARCO-ERA5 store](https://github.com/google-research/arco-era5).
The URLs point at the group metadata, including the file name.

```ts
import { openGeoZarrHttp } from 'purejsimage/geo/readers/geozarr'

const document = await openGeoZarrHttp(
  'https://titiler-benchmark-public.s3.us-east-1.amazonaws.com/geozarrs/S2C_MSIL2A_20260810T125031_N0512_R095_T26SMJ_20260810T155917.zarr/measurements/reflectance/zarr.json',
  {
    conventionMode: 'compatibility',
    selection: {
      kind: 'group-pyramid',
      variables: ['b04', 'b08'],
      levels: ['r120m', 'r360m', 'r720m'],
    },
  },
)
try {
  const red = await document.openDataset('b04')
  console.log(red.descriptor.levels, red.descriptor.diagnostics)
} finally {
  await document.close?.()
}
```

Each level must name a direct child group with the same EPSG code, shape and
north-up pixel transform as its layout entry. Select levels from fine to coarse.
The level IDs start at `0` in selection order. Use the explicit affine for each
level. A ratio of raster widths can give a different answer at rounded edges.
The producer of this Sentinel-2 dataset gives bounds that disagree with the
pixel edges. The reader reports `source-bounds-differ` and retains the declared
transform. A `geozarr-convention` warning identifies references to an auxiliary
`spatial_ref` array. The reader uses the layout and level metadata for
these products and leaves that array uninterpreted.
Check registration before overlaying another product.

The supported array orders are `y, x` and `time, y, x`. A multilevel time
series must carry matching time vectors. Read exact 64-bit coordinate values
as decimal strings with `readAxisCoordinates`. The Sentinel-1 RTC example in
the corpus uses nanoseconds since 1970. Select compatibility mode explicitly
for its newer convention registrations. These checks cover selected fields
and do not establish conformance to newer conventions.

For ERA5 pass `selection: { kind: 'cf-latlon', variables: ['2m_temperature'] }`
to `openGeoZarrHttp` with
`https://storage.googleapis.com/gcp-public-data-arco-era5/ar/full_37-1h-0p25deg-chunk-1.zarr-v3/.zgroup`.
The objects use Zarr v2 despite the URL suffix. The reader checks that the
longitude and latitude vectors use angular units and that every value lies
on an even grid from the first value to the last. A value may be off that
grid by at most 16 × 2^-24 of the largest coordinate for float32 vectors, or
16 × 2^-53 for float64 vectors. Near 180 degrees in float32 that is about
0.0002 degrees, so a float32 0.1 degree axis passes and a value moved by 1%
of a cell fails. The step is the span from the first value to the last
divided by the number of steps. The reader keeps sample centers, axis
direction and longitude convention, and leaves the datum unresolved.
Supported dimensions are latitude and longitude with optional leading time.
Select time by index. Coordinate values are read on demand. A small crop
can require an entire compressed global slab at that time. The reader does
not load adjacent time steps.

Selections retain native samples. Exclude missing values before applying
band scale and offset. Keep the original metadata and all selected chunks
when staging a local subset. Zarr treats absent chunks as fill, so only read
windows covered by that subset.

## Replaying the cloud checks

Sync the `cloud-zarr` collection in PureJsImage-corpus, then run the
following from the library checkout. These tests simulate HTTP range
responses from the verified objects. They check a single time and band
per dataset, exact samples, timestamps and the payload bytes fetched.

```sh
PUREJSIMAGE_CORPUS=../PureJsImage-corpus npx playwright test browser-tests/geo-zarr-cloud.pw.ts
```

The corpus comparison covers both radar polarizations, both optical
bands, all three selected pyramid levels and two ERA5 time steps.

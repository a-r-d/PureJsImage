# Geo namespace architecture decision

Status: accepted on 2026-08-20

## Context

PureJsImage already has lazy scientific datasets, bounded numeric tiles, GeoTIFF metadata, TIFF and
OME-Zarr readers, and bounded raster operations. Geospatial raster work needs a public domain
boundary without replacing those implementations or changing existing imports.

## Decision

`purejsimage/geo` is a public subpath of the existing `purejsimage` npm package. It is not a separate
npm artifact. Existing root, TIFF, scientific, and OME-Zarr imports keep their current behavior.

The initial geo scope covers georeferenced rasters and multidimensional grids. It owns public names
for raster grid geometry, coordinate references, dimensions, bands, resolution levels, bounded
views, target grids, coordinate transforms, and an explicit geo reader set. It does not define
general GIS geometry, vector features, routing, map rendering, or spatial databases.

A `GeoRasterDataset` is a domain adapter over one existing `ScientificDataset`. It stores the same
scientific dataset object and delegates bounded reads through its existing `NumericTileSource`.
Creating the adapter reads and copies no source pixels. Full-component reads keep the source tile
and its release callback. A bounded component selection may allocate a smaller output tile. The
adapter preserves native numeric sample types, cancellation, resolution levels, document ownership,
and source release ownership. `GeoTargetGrid` is the shared public grid for geo readers and raster
operations. Its execution adapter uses the existing bounded numeric resampling kernel. The package
does not create another dataset engine, raster buffer, scheduler, or cache for geo work.

Geo code may import documented scientific dataset, reader, and numeric-tile primitives. Scientific
code must not import geo code. Format and storage implementations stay below both domain layers:

```text
applications and catalog workflows
  -> geo raster contracts
    -> scientific dataset and numeric-tile contracts
      -> TIFF, Zarr, codecs, RasterBlock, and ImageSource
```

TIFF, Zarr, codecs, and source abstractions remain format and transport infrastructure. Stable
implementations stay in their current modules. The GeoTIFF reader adapts the existing scientific
TIFF dataset and uses the same parsed TIFF document, native strip and tile decoders, encoded-byte
cache, source session, and HTTP Range source. It does not contain another TIFF parser or decoder.

The [satellite product readers](geo-optical.md) expose one native grid per band.
Landsat reuses the GeoTIFF reader. Sentinel-2 indexes JP2 tile parts and uses the
existing JPEG 2000 packet decoder for the selected tiles. The XML probe helper is
shared by both the geographic and scientific readers.
The `purejsimage/geo/conventions/geozarr` entry reads pinned GeoZarr `proj`, `spatial`, and
`multiscales` attributes without opening chunks. The `purejsimage/geo/readers/geozarr` entry combines
that result with the generic Zarr substrate and the existing scientific dataset adapter. It does
not contain another object store, chunk decoder, shard decoder, or raster engine. The
[GeoZarr convention metadata guide](./geozarr-conventions.md) records the exact supported versions
and source evidence. The [GeoZarr reader guide](./geozarr-reader.md) describes discovery, reads,
stores, and diagnostics.

World-file images, ENVI, Esri ASCII Grid, and SRTM HGT are small format adapters over the same
boundary. World-file images reuse the existing TIFF, JPEG, or PNG reader. ENVI reuses the existing
scientific ENVI decoder for BSQ, BIL, and BIP. ASCII Grid states that text reads are sequential. HGT
uses bounded row reads from its big-endian elevation source. The
[contained geo formats guide](./geo-contained-formats.md) documents their evidence and access limits.

Most [terrain readers](./geo-terrain-grids.md) use the scientific dataset primitive
`createContiguousArrayDataset` in `scientific/readers/interchange-shared.ts`. It handles
strides, byte order and bounded row reads for both domains. The geo adapter supplies
the affine, registration and band metadata. USGS DEM reads columns directly
and places each elevation at its point on the requested grid.

Classic NetCDF is another portable adapter over the scientific dataset engine. The
`purejsimage/geo/readers/netcdf` entry parses CDF-1, CDF-2 and CDF-5 headers, reads only bounded coordinate
and selected data regions, and publishes one dataset per regular rectilinear CF raster variable.
It preserves labeled non-spatial dimensions and native values. The separate NetCDF-4 reader
uses the `scientific/readers/netcdf4-bridge.ts` adapter to reuse HDF5 storage and CF dimension
discovery. It exposes regular root grids and selected subgroup grids and preserves native band values.
For legacy record arrays with only placeholder scales, it checks the linked extents
and exposes index coordinates through `pixelSpace`. The
[NetCDF and CF guide](./netcdf-cf.md) records the supported metadata and grid rules.

The [BAG reader](./geo-tiled-rasters.md#bathymetric-attributed-grid) uses
`scientific/readers/bag-bridge.ts` for the HDF5 surface arrays and XML bytes.
The geo adapter checks node spacing and places the northern row first.

### Native arrays without an affine grid

Look in `document.pixelSpace?.datasets` for GeoTIFF images with only RPC metadata or ground
control points without a pixel scale, classic NetCDF variables with paired curvilinear coordinates, irregular coordinate vectors or named x and y index axes,
[legacy NetCDF-4 record arrays](./netcdf-cf.md#legacy-record-arrays) or explicitly selected
[unregistered Zarr arrays](./geozarr-reader.md#pixel-only-reads). Call
`document.pixelSpace.openDataset(id)` to get a scientific dataset. Use its `readPlane` method
with pixel indices and its declared axis order. Close the parent document after the last read.
These arrays stay out of `document.datasets`, so a world-coordinate query or reprojection cannot
silently treat a pixel index as a map coordinate.

For targeted validation, pass the reader descriptor's `id` as `readerId` to `probe`.
GeoZarr can reject malformed JSON when the entire metadata object fits the probe.
SRTM HGT can reject a non-square sample count when the location is known.
Automatic detection leaves unrelated files available to other readers.

## GeoTIFF reader

`purejsimage/geo/readers/geotiff` is the first complete geo reader. It accepts GeoTIFF grids with a
usable affine transform and returns `GeoRasterDataset` views over the same lazy scientific TIFF
dataset. A TIFF with no geospatial tags is rejected with guidance to use the scientific TIFF reader.
A GeoTIFF that contains tiepoint or transform evidence which cannot form a supported affine remains
structurally inspectable, but it does not expose an inaccurate raster dataset.

The reader normalizes pixel scale, tiepoints, model transformations, GeoKeys, GDAL metadata, nodata,
pixel registration, bands, CRS citations, units, vertical reference evidence, and every resolution
level. Recognized high-value GeoKeys have named fields. Unknown keys remain bounded evidence,
including their tag location and an explanation when their value location is unsupported.

Pixel scale plus multiple tiepoints defines an affine only when every tiepoint agrees with the first
tiepoint and scale. Inconsistent points produce typed errors. For tiepoints without pixel scale,
check `geospatialMetadata` in the result of `inspectStructure()`. The `tiepoints` list preserves
the raster and model coordinates. The reader reports `UNSUPPORTED_GCP_WARP` and leaves the
samples in their original order.

Explicit overview georeferencing takes priority. When an overview has no explicit transform, the
scientific TIFF reader derives a level transform from base and overview dimensions. The geo adapter
records whether each level transform was explicit or derived and warns when an explicit overview
does not preserve the base origin and proportional grid geometry. Pyramid dimensions do not need to
be powers of two.

`GeoTiffDocument.inspectStructure()` returns a JSON-safe report with container and byte order,
object size, IFD and SubIFD layout, image and overview dimensions, compression and sample layout,
geospatial evidence, likely structural issues, range-read suitability, request and byte counts, and
range and encoded-cache activity. The report identifies itself as a structural diagnostic and sets
`formalCogCertification` to `false`. It is not a formal COG certification service.

Coordinate transformation is dependency-injected. A target-grid plan records a transform identity,
version, and accuracy. Execution receives the matching inverse transform from the caller. The base
package does not discover, download, or bundle a projection engine.

### GeoTIFF RPC metadata

For the [GDAL sample](https://github.com/OSGeo/gdal/blob/37d8fb785f6ca88b78460462942f328f1f60aeab/autotest/gcore/data/byte_rpc.tif),
open `document.pixelSpace.openDataset('series-0')` to read native byte
values. The 3 × 2 window starting at (17, 18) contains rows `123 107 123`
and `115 99 107`. All 400 pixels are valid. No affine grid, bounds or CRS
are available. Use the explicit camera model below to locate individual pixels.

Inspect `(await document.inspectStructure()).geospatialMetadata[0]?.rpcTag`.
The array preserves all 92 doubles of TIFF tag 50844. The first 12 values
are the two error estimates, five offsets and five scales. The rest are
four groups of 20 coefficients in [GDAL RPC order](https://gdal.org/en/stable/development/rfc/rfc22_rpc.html).
The two unknown error estimates remain −1. The reader checks the tag type,
count, finite values, positive scales and nonzero denominator polynomials.
These checks do not establish positioning accuracy. A separate, valid
affine transform still supplies its own map grid.

These APIs are available on the local development branch. Use a measured
ellipsoidal height in metres. The first pixel center is (0.5, 0.5). For the
first [s2p stereo image](https://github.com/centreborelli/s2p/tree/75ea354dc7de658bf696eabf11944e92c65412c5/tests/data/input_pair)
the first call below returns about 55.64875976° E, 21.23129271° S.

```ts
import { createGeoRpcTransform, createGeoGcpTransform } from 'purejsimage/geo'

const profile = (await document.inspectStructure()).geospatialMetadata[0]
if (profile?.rpcTag) {
  const camera = createGeoRpcTransform(profile.rpcTag)
  const [lon, lat] = camera.pixelToGround(20.5, 10.5, 100)
  console.log(lon, lat, camera.groundToPixel(lon, lat, 100))
}
if (profile?.tiepoints && profile.tiepoints.length >= 6 && !profile.affine) {
  const fit = createGeoGcpTransform(profile.tiepoints, 2)
  console.log(fit.maxPixelResidual, fit.maxWorldResidual)
  const [x, y] = fit.pixelToWorld(325.4, 987.2)
  console.log(x, y, fit.worldToPixel(x, y))
}
```

The RPC00B inverse stops after 30 iterations and rejects singular models
or an unresolved position. It does not fetch elevations or orthorectify
an image. Evaluate positions within the footprint and height range of the
original acquisition.

Control points use their stored raster and model coordinates. The 2D
polynomial order defaults to 1. Orders 1, 2 and 3 require at least 3, 6
and 10 independent points respectively. Each direction is a separate
least-squares approximation. Check residuals in pixels and native model
units before using a fit, especially near the edges. The caller chooses
the model CRS. Heights and datum conversions are outside this fit.

Run `node scripts/check-rpc-geotiff.ts ../PureJsImage-corpus` against
the [materialized fixture cache](scientific-corpus-expansion.md#reproduce).
The check compares the original doubles and pixels with independent
digests from tifffile and Rasterio. The 1,294-byte input fits in the header
read. The [four-strip tests](../tests/geo-rpc-geotiff.test.ts) use a larger
source in both byte orders. A 3 × 2 crop across a strip boundary reads the
two intersecting strips. A malformed or missing RPC tag alone cannot make
an ordinary TIFF eligible for pixel-space access through the geo reader.

### Complex GeoTIFF samples

Open `series-0` with `geoTiffReader`. Set `sourceBands: [0, 1]` for real
and imaginary components in that order. Select `[1]` for just the imaginary
part or `[1, 0]` for reversed pairs. A CInt16 grid returns signed 16-bit
integers. A CFloat32 grid returns 32-bit floats. These values retain their
signs. The reader does not calculate magnitude or convert pairs to color.

The source directory reports one sample per pixel. Its `SampleFormat`
is 5 or 6 and its `BitsPerSample` counts both components together, 32 or
64 bits respectively. The native raster decoder exposes two channels.
The scientific TIFF reader names their components `real` and `imaginary`.
The geo reader uses the same grid for both bands.

The tested layout is one top-left BlackIsZero image in Classic TIFF,
with chunky strips, normal bit order and no predictor. Uncompressed data
works in both byte orders. The Sentinel-1 IW pair also tests little-endian
LZW strips with float32 components. A crop can read the full intersecting strips
and nearby cached bytes. Selecting a single band still reads both
components of each stored sample. BigTIFF, tiles, multiple directories,
extra samples, nodata, GDAL metadata tags, embedded masks, other complex
depths and display decoding are unsupported for this layout.

To verify the public files, sync `geo/geotiff/cint16-tif` and
`geo/geotiff/cfloat32-tif` in the [corpus checkout](scientific-corpus-expansion.md#reproduce).
Run `node scripts/check-complex-geotiff.ts ../PureJsImage-corpus`.
The [reference windows](../tests/helpers/complex-geotiff-oracle.ts)
use Rasterio 1.5.2 with GDAL 3.12.2. For each window split `read(1)`
into real and imaginary arrays, select the requested components and
interleave them in row order. Restore CInt16 only after checking that
each component is exactly representable. Hash little-endian sample
bytes followed by the original band's `read_masks(1)` bytes. Each mask
is entirely valid. Compare the corner affine and EPSG code separately.

Both public files contain only zero imaginary values. To reproduce the
[offline controls](../tests/helpers/complex-geotiff.ts), write the same
5 by 3 pairs with Rasterio's GTiff driver. Use one band, EPSG:26711,
`from_origin(440720, 3751320, 60, 60)`, no compression, `blockysize` 1 or 3,
and `ENDIANNESS` BIG or LITTLE. Write the integers as `complex_int16`.
For `complex64` divide real values by 4 and imaginary values by 8.
Set real sample 1 and imaginary sample 6 to negative zero, counting from
zero in row order. The tests check all eight input hashes before decoding.

## Target grids and coordinate transforms

`GeoTargetGrid` records the CRS, dimensions, pixel-to-world affine, exact inverse affine, pixel
registration, transformed-corner bounds, numeric sample type, nodata policy, and band layout.
Geographic wrapped bounds are a separate optional field. A wrapped extent does not become an
ordinary ordered longitude range.

Grid comparison is explicit. The geo entry provides exact target-grid equality, same-CRS
classification, overlap, pixel alignment, pyramid-level compatibility, output dimension estimates,
and target-grid proposals. Similar dimensions or bounds do not establish alignment. A proposed
axis-aligned grid requires an explicit corner so row and column direction are known.

Canonical target-grid and reprojection-plan JSON has sorted object keys and normalized values. It is
suitable for recipe and cache identities. CRS evidence, confidence, and diagnostics are excluded
from semantic CRS identity. CRS definition fields, coordinate epoch, units, formal axes, vertical
reference, and application X/Y roles remain part of that identity.

`GeoCoordinateTransformer` provides forward and optional inverse functions with source and target
CRS values, transform identity, implementation identity, accuracy, optional area of use, warnings,
and optional disposal. Same-CRS work uses the built-in identity transform. Cross-CRS work requires a
caller-supplied transformer or provider. A small adapter accepts an externally supplied
proj4-compatible function or object behind an explicit implementation identity. PureJsImage does
not depend on proj4 or PROJ at runtime.

## Bounded reprojected reads

`readReprojectedGeoRegion()` requires a target grid and target pixel region. A full target is read
only when the caller requests the full target region and the configured limits admit it. The
operation scans the bounded target region to find the exact source pixel window needed by the
inverse mapping, reads that window through the existing lazy `GeoRasterView`, and evaluates the
existing numeric resampling kernel. Source and output pixel, sample, byte, and working-memory limits
are checked before allocating their buffers.

Nearest resampling keeps the native sample type, so categorical values remain exact. Bilinear
resampling requires float output. Nodata contributors have zero weight, and the output is nodata
when the remaining weight is below `minimumValidWeight`. Nodata sentinels are never interpolated as
ordinary numbers. `GeoReprojectionNoData` accepts the shared number-based policies and an exact
`{ kind: 'integer64', value: string }` variant. The string must be a canonical base-10 value in the
source or target `int64` or `uint64` range. Reprojection plans and result provenance preserve that
string without numeric conversion. Result provenance also records the source and target grid
identities, transform and implementation identities, accuracy, warnings, resampling method, and
valid-weight rule.

For a crossing request, set continuous target bounds such as 179 to 181 degrees
and supply `geographicBounds` with west 179, east −179 and `crossesAntimeridian: true`.
Use the same north and south values in both bounds. The grid must be unrotated with
increasing longitude in degrees and the same geographic CRS on both sides.
`overlappingGeoGridExtents` returns the individual intersections. The singular
helper rejects disjoint intersections.

`readReprojectedGeoRegion` joins the two native windows on a global raster.
Bilinear reads include neighbors across the edge. Output limits apply to the
whole request. On a regional grid the reader can shift one interval by a whole
turn. Split requests with separate regional intersections, projected or rotated
grids or a custom coordinate transformer. Without explicit wrapping, the usual
affine bounds apply.

Band math, normalized difference, linear combination, raster subtraction, hillshade, slope, aspect,
region statistics, histogram, and line profile plans are available from `purejsimage/geo`. Their
existing `purejsimage/analysis` imports remain valid. Both entries use the same numeric tile,
nodata, limits, and resampling implementations.

## Raster contracts

`GeoSpatialReference` keeps formal CRS information separate from application X and Y roles. Formal
axis order can differ from raster-world coordinate order. The contract can record an authority and
code, WKT2, bounded PROJJSON, horizontal and vertical units, a vertical CRS, coordinate epoch,
formal axes, source evidence, confidence, and typed diagnostics. An unknown CRS stays unknown. Grid
georeferencing alone does not create an authority or code.

`GeoGridGeometry` records width, height, spatial dimension identities, a six-value pixel-to-world
affine, its inverse when it exists, transformed-corner bounds, pixel registration, nodata, optional
wrapped geographic bounds, and warnings. Bounds use all four transformed corners. Rotation, shear,
positive Y resolution, and negative Y resolution are valid. A singular affine remains describable,
but world-coordinate reads are unavailable.

`GeoRasterLevel` describes each source-defined resolution level. It records the source level and
ordering, dimensions, per-level grid, nominal resolution, known downsample relationship, and a
bounded storage summary. Levels do not need power-of-two dimensions or identical affine terms.

`GeoBandDescriptor` describes stored sample components. `GeoAxisDescriptor` describes non-spatial
dimensions such as band, time, vertical, depth, ensemble, scenario, or another named dimension.
These concepts remain distinct. A band dimension in a cube is not collapsed into component
metadata. Small useful coordinate lists may be embedded. Large lists use bounded lazy coordinate
reads.

`GeoRasterView` chooses X and Y dimensions, one level, source components, and fixed indices or
bounded ranges for every non-spatial dimension. Pixel reads use explicit bounded pixel regions.
World reads apply the selected level's inverse affine and request a conservative bounded pixel
region. A view never duplicates the source dataset.

## Scientific conversion

`adaptScientificDatasetToGeo()` requires explicit scientific geospatial evidence, one X axis, one Y
axis, and a pixel-to-world affine. Physical microscope calibration without a scientific spatial
reference is not treated as a geographic or projected CRS. The adapter keeps all other labeled axes
as first-class Geo axes and translates every declared resolution level.

`geoSpatialReferenceToScientific()` converts back to the smaller scientific spatial contract. It
returns typed diagnostics when the scientific form cannot retain WKT2, PROJJSON, formal CRS axes,
vertical CRS details, coordinate epoch, evidence, or confidence state.

Public normalization validates affine inverses and transformed bounds, unique dimensions, shape and
axis consistency, source component indices, levels, registration, nodata, scale and offset,
metadata limits, and unknown CRS state. Metadata remains immutable, JSON-safe, depth-limited,
count-limited, and string-limited.

The geo core excludes:

- recursive STAC catalog browsing and pagination. [Item Search and asset reads](satellite-archives.md) are available separately.
- application workflows, projects, persistence, and credentials;
- user interfaces and map viewers;
- agents and automated application actions;
- a built-in coordinate reference system database or projection engine.

These features can consume the public geo contracts from applications or separate integration
layers. They are not dependencies of `purejsimage/geo`.

## Worker-backed application integration

A browser application can keep source, document, dataset, and tile-runtime ownership inside one
module Worker. Use `purejsimage/geo/browser` for the range source and import each format reader from
its public subpath. The Geo dataset keeps the same scientific dataset object, so applications can
use the existing numeric tile runtime without a second adapter layer:

```ts
import {
  createTileDatasetIdentityForScientificDataset,
  createTileRuntime,
  numericTileSourceToTileSource,
} from 'purejsimage/analysis/runtime'
import { HttpRangeSource } from 'purejsimage/geo/browser'
import { createGeoTiffReader } from 'purejsimage/geo/readers/geotiff'
import {
  getScientificDatasetIdentity,
  resolveNumericTileSource,
} from 'purejsimage/scientific'

const lifetime = new AbortController()
const source = await HttpRangeSource.open(url, {
  openSignal: openRequest.signal,
  lifetimeSignal: lifetime.signal,
})
const document = await createGeoTiffReader().open({ primary: { id: url, source } })
const dataset = await document.openDataset(document.datasets[0]!.id)
const identity = getScientificDatasetIdentity(dataset.scientificDataset)
const runtime = createTileRuntime()
const tileSource = numericTileSourceToTileSource(
  resolveNumericTileSource(dataset.scientificDataset),
)
const tileIdentity = createTileDatasetIdentityForScientificDataset(
  dataset.scientificDataset,
  { sessionId: workerSessionId },
)
```

The public identity is `getScientificDatasetIdentity(dataset.scientificDataset)`. Strong resource
validators make it stable across opens of the same source and different when a validator changes.
Weak resources stay scoped by the application session when they become tile-runtime identities.

Each viewport request should use its own abort signal. Aborting one request must not abort the
source lifetime. Release every returned tile once. When the Worker no longer owns the dataset,
dispose the tile runtime, close the reader document, and then abort the source lifetime. Source
telemetry remains available from `HttpRangeSource.stats`.

Cross-CRS reads require a caller-supplied `GeoCoordinateTransformProvider`. The base package does
not load a projection database. Direct GeoZarr follows the GeoZarr convention metadata described
in this guide. OME-Zarr keeps its existing microscopy semantics under
`purejsimage/scientific/readers/ome-zarr`; neither reader converts the other format automatically.

## Public entries

- `purejsimage/geo` exports the initial geo raster and coordinate contracts.
- `purejsimage/geo` also exports shared target grids, transform providers, bounded reprojection, and
  the existing geo raster analysis operations.
- `purejsimage/geo/readers` exports the geo reader type boundary.
- `purejsimage/geo/readers/all` exports the explicit `geoReaders` set containing GeoTIFF, GeoZarr,
  world-file image, ENVI, Esri ASCII Grid, SRTM HGT, classic NetCDF, NetCDF-4,
  [Vaisala IRIS CAPPI](./geo-iris.md),
  [RMF, ERDAS IMAGINE, BAG, NITF, PCIDSK, BSB, ERDAS LAN, PCRaster, FARSITE LCP, Northwood GRC and GRD](./geo-tiled-rasters.md) and the
  [fourteen terrain and datum grid readers](./geo-terrain-grids.md).
- `purejsimage/geo/readers/geotiff` exports the GeoTIFF adapter and structural report contracts.
- `purejsimage/geo/readers/iris` exports `irisReader` for selected single-level
  spherical Mercator radar products with unknown pixel registration.
- `purejsimage/geo/readers/geozarr` exports the portable GeoZarr reader, caller-supplied object-store
  opening, and HTTP opening.
- `purejsimage/geo/readers/geozarr/node` exports the Node-only local-directory opener.
- `purejsimage/geo/readers/world-file` exports portable explicit-companion and bounded HTTP opening.
- `purejsimage/geo/readers/world-file/node` exports the Node-only local-path opener.
- `purejsimage/geo/readers/envi`, `/esri-ascii-grid`, and `/srtm-hgt` export the remaining portable
  contained-format readers.
- `purejsimage/geo/readers/netcdf` exports the portable CDF-1, CDF-2, CDF-5 and bounded CF rectilinear
  reader plus its metadata-only grid-mapping registry.
- `purejsimage/geo/readers/netcdf4` exports `geoNetCdf4Reader` for root grids with
  explicit CF dimension IDs and [subgroup grids](./netcdf-cf.md#subgroup-coordinates)
  with shared HDF5 dimension references. Selected legacy files with an empty record
  scale open in pixel space.
- `purejsimage/geo/conventions/geozarr` exports the read-only, version-aware GeoZarr convention
  metadata layer.

`purejsimage/geo/browser` is the narrow browser transport entry. It exports the browser-safe
`HttpRangeSource`, `BlobSource`, and `MemorySource` implementations and their public source types.
The environment-neutral geo contracts remain in `purejsimage/geo`. Browser code still imports
format readers through their explicit public reader subpaths.

## Consequences

Geo can grow as a raster-focused domain without making scientific readers depend on geo concepts.
Applications can keep using existing scientific TIFF and OME-Zarr imports. The base geo entry does
not expose GeoTIFF, TIFF, or Zarr parser internals. Format readers remain explicitly imported and
preserve bounded reads and existing source ownership rules.

# NetCDF and CF grid readers

## Quick Answer

Import `geoNetCdfReader` from `purejsimage/geo/readers/netcdf` to open CDF-1, CDF-2 or CDF-5 files that
describe a regular rectilinear CF grid. The reader works with browser `File` sources, in-memory
sources, local `ImageSource` adapters, and `HttpRangeSource`. It keeps time, vertical, band-like,
ensemble, and custom dimensions selectable. For irregular one-dimensional coordinates or named `x` and `y` dimensions without coordinate variables, use
`document.pixelSpace`. For HDF5-backed NetCDF-4 files with regular dimension scales, use
[`geoNetCdf4Reader`](#netcdf-4-grids). It also opens selected
[legacy record arrays](#legacy-record-arrays) in pixel space.
For [curvilinear grids](#curvilinear-grids), read the two coordinate planes alongside the data.

```ts
import { createScientificFileContext } from "purejsimage/scientific/browser";
import { geoNetCdfReader } from "purejsimage/geo/readers/netcdf";

const document = await geoNetCdfReader.open(createScientificFileContext(file));
const dataset = await document.openDataset(document.datasets[0].id);
```

## Classic container scope

The parser reads classic NetCDF XDR metadata and selected variable regions. It supports:

- CDF-1 classic containers;
- CDF-2 containers with safe 64-bit offsets
- CDF-5 containers with checked 64-bit counts, sizes, dimension IDs and offsets
- CDF-5 unsigned 8, 16 and 32-bit integers and signed and unsigned 64-bit integers
- dimensions, variables, global attributes, and variable attributes;
- fixed variables and interleaved record variables;
- signed byte, signed 16-bit and 32-bit integer, 32-bit and 64-bit float data;
- character attributes used by CF metadata;
- four-byte header and data alignment;
- cancellation and configurable limits for every admitted count, name, attribute, coordinate, read,
  and output allocation.

Metadata parsing uses exact field reads by default. Reading the header does not scan the variable
payload. CF discovery reads only the bounded one-dimensional coordinate variables needed to decide
whether a candidate grid is regular. An `HttpRangeSource` may fetch its configured cache blocks
around those exact reads, but it does not fetch the complete object unless the object fits in those
bounded blocks.

CDF-5 cells retain their native integer type. Use `BigInt64Array` or `BigUint64Array` values
directly. Counts, offsets, numeric attributes and coordinate lookups must fit exactly in the
JavaScript safe integer range for integer types. Indeterminate streaming record counts are unsupported.

## CF subset

The reader recognizes coordinate variables and the `coordinates`, `standard_name`, `long_name`,
`units`, `axis`, `positive`, and `grid_mapping` attributes. It preserves `_FillValue`,
`missing_value`, `valid_min`, `valid_max`, `valid_range`, `scale_factor`, and `add_offset` evidence.
NaN fill values are represented as the JSON-safe string `"NaN"` in the Geo descriptor.

Returned tiles contain the native stored sample values and sample type. Scale and offset remain on
the band descriptor so an application can choose when to apply packed-value conversion. The reader
does not silently convert or copy a complete source variable during dataset creation.

Time coordinates preserve their units, including bounded `unit since timestamp` strings. The
recognized calendar names are `standard`, `gregorian`, `proleptic_gregorian`, `julian`, `noleap`,
`365_day`, `all_leap`, `366_day`, and `360_day`. Other calendar names remain in evidence and produce
a typed warning. The reader does not turn time coordinates into JavaScript dates.

## Grid rules

A published dataset needs distinct one-dimensional X and Y coordinate variables. Both coordinate
arrays must be finite and regularly spaced. Decreasing X or Y coordinates are valid. The default
regularity test accepts an absolute error of `1e-12` or a relative error of `1e-9` times the largest
of one, the coordinate step, and the expected coordinate value. Applications can lower these
tolerances with `createGeoNetCdfReader()`.

CF coordinate values locate pixel centers, so normalized grids use `pixel-is-point`. The
pixel-to-world affine is `[xStep, 0, firstX, 0, yStep, firstY]`. No north-up direction is assumed.
Bounds are calculated by the shared Geo contract from transformed pixel coordinates.

If a numeric variable has distinct `x` and `y` dimensions without spatial coordinate variables,
the reader exposes the plane through `document.pixelSpace` and reports
`netcdf-index-dimensions`. Read `displayAxes: ['x', 'y']` and fix each other index by name.
For example, the corpus file `foo_5dimensional.nc` stores `temperature` with X first.
Selecting `z = 1`, `time = 5` and `station = 5` returns the rows `[156, 556]` and
`[356, 756]`. The time vector includes raw fill values. The indices carry no map origin,
spacing or geographic CRS. A single spatial vector, a declared but missing coordinate
or a repeated dimension does not qualify for this path.

When either spatial vector has uneven spacing, the document reports
`netcdf-irregular-rectilinear-grid`. If both vectors are finite and fit the coordinate limits,
`document.pixelSpace` lists the variable with both vectors as lookup coordinates. Use the original
dimension names. For example, for a variable with dimensions time, latitude and longitude, open
the variable with `await document.pixelSpace.openDataset('pr')`. Set
`displayAxes: ['longitude', 'latitude']` and `fixedIndices: [{ axisId: 'time', index: 1 }]`
on a plane request to read the second record. Reads preserve the file's row order and stored
values, including fill values.

### Curvilinear grids

When a variable explicitly names two auxiliary coordinate arrays on the same `(y, x)` dimensions,
the classic reader exposes all three through `document.pixelSpace`. It requires longitude in
degrees east and latitude in degrees north. The data descriptor lists their dataset IDs in
`metadata['purejsimage:curvilinear']` as `longitude` and `latitude`. The diagnostic
`netcdf-curvilinear-grid` explains why this variable has no affine grid.

For the RASM Arctic model, open `Tair`, `xc` and `yc` and use the same `x`, `y`, `width`,
`height` and `displayAxes: ['x', 'y']` for each plane. Select the record on `Tair` through
`fixedIndices: [{ axisId: 'time', index: 18 }]` and use an empty selection on both coordinate
planes. Each value has its own longitude and latitude at that pixel. Check fill codes on
each plane. The reader does not interpolate coordinates or invert this grid.

## Dataset selection

## Grid mappings

The public `cfGridMappings` registry recognizes these metadata names:

- `latitude_longitude`;
- `transverse_mercator`;
- `lambert_conformal_conic`;
- `polar_stereographic`;
- `mercator`;
- `albers_conical_equal_area`;
- `rotated_latitude_longitude`.

All bounded grid-mapping attributes remain in format evidence. WKT in `crs_wkt` or `spatial_ref` is
preserved, and a directly stated authority can be identified from that WKT. An unknown mapping
produces `netcdf-unsupported-grid-mapping` rather than an invented CRS.

This registry interprets metadata only. It does not execute a coordinate transformation. Cross-CRS
work still uses the caller-supplied `GeoCoordinateTransformer` contract from `purejsimage/geo`.

## Dataset and read behavior

Each suitable data variable becomes its own `GeoRasterDataset`. Variables are not combined because
their shapes happen to match. Source dimension order is preserved. A view fixes every non-spatial
dimension and chooses a bounded X/Y region. Record variables use the same selection model and read
only their selected records and rows.

The document metadata lists all bounded container variables, attributes, candidate decisions, and
typed diagnostics. Unsupported irregular or curvilinear candidates can therefore be inspected even
when the document publishes no affine dataset.

Region reads are row-oriented and bounded by `maxRegionBytes`, `maxRegionValues`, and
`maxReadOperations`. Cancellation is checked during metadata parsing, coordinate reads, record
iteration, and selected-region reads. The source lifecycle remains owned by the caller-provided
scientific context.

## NetCDF-4 grids

For root arrays such as NOAA OISST, the reader follows HDF5 `DIMENSION_LIST` references
when numeric dimension IDs are absent. Each reference must point to a distinct, named
root scale of the matching length. A placeholder scale cannot supply physical coordinates.
NOAA retains ascending latitude and its original longitude convention.

Import `geoNetCdf4Reader` from `purejsimage/geo/readers/netcdf4`. It uses the HDF5
reader and dimension-scale checks from the scientific NetCDF-4 reader. It leaves
packed data in its original type. The scale, offset, units and a single fill
marker are available on the band. Exclude missing samples before applying
`stored * scale + offset`.

For example, run this from the project root after `npm run build` with Node 24.
The [fixture](../tests/fixtures/scientific-containers/README.md) has two variables
on different grids. This reads the second time step from the temperature grid.

```ts
import { readFile } from 'node:fs/promises'
import { MemorySource } from 'purejsimage/geo/browser'
import { geoNetCdf4Reader } from 'purejsimage/geo/readers/netcdf4'

const name = 'rectilinear.nc'
const source = new MemorySource(await readFile('tests/fixtures/scientific-containers/' + name))
const doc = await geoNetCdf4Reader.open({ primary: { id: name, name, source } })
try {
  const dataset = await doc.openDataset('temp')
  const view = dataset.createView({
    spatialDimensions: ['longitude', 'latitude'],
    nonSpatial: [{ kind: 'index', axisId: 'time', index: 1 }],
    sourceBands: [0],
    levelId: dataset.descriptor.primaryLevelId,
  })
  for await (const tile of view.readPixelRegion({
    region: { x: 1, y: 1, width: 2, height: 2 },
  })) {
    try {
      console.log(tile.x, tile.y, tile.data)
    } finally {
      tile.release()
    }
  }
} finally {
  await doc.close?.()
}
```

Place each tile by its X and Y offsets. The two rows are `[4, 5]` and `[-9999, 8]`.
The band scale is 0.25 and the offset is 240 K. The valid temperatures are
241 K, 241.25 K and 242 K. The latitude step is negative. The other grid in
this file, `height`, has a positive Y step.

Both grid profiles require `_NCProperties`. Root grids can use explicit
`_Netcdf4Coordinates` links to root scales with `_Netcdf4Dimid`. The reader
selects X and Y by their names, or longitude and latitude by their names and
angular units. Both scales must be exactly regular. It preserves file order
and point registration. A WKT authority, when available, is evidence for
the CRS. The reader leaves the CRS incomplete and does not infer a datum.

Opening reads up to 65,536 coordinate values across the file. A plane request
can return up to 256 MiB. A chunked source may require decompressing complete
intersecting chunks. Close the document to release HDF5 state.

### Subgroup coordinates

Use the absolute path from `doc.datasets`, such as `/science/grids/data/temp`.
Root IDs such as `temp` keep their original spelling. Use the X and Y IDs in
`dataset.descriptor.spatialDimensions` to create the view. Storage order may
be longitude first, even when both dimensions have the same length.

The subgroup reader supports two-dimensional variables whose HDF5
`DIMENSION_LIST` contains one 64-bit object reference per dimension.
Each data axis and its coordinate vector must reference the same named
[empty root scale](https://docs.unidata.ucar.edu/netcdf-c/current/file_format_specifications.html).
The coordinates can be in a sibling group. The reader requires a unique
unpacked float32 vector per scale, named `lat` or `latitude` in `degrees_north`
and `lon` or `longitude` in `degrees_east`. It follows a bare `grid_mapping` name
from the variable's group toward the root and requires a scalar
`latitude_longitude` mapping. Check `formatEvidence.dimensions` for the scale
and vector paths in storage order, and `formatEvidence.gridMappingPath` for
the mapping used.

The first and last centers define the signed step. Each center must reproduce
the stored float32 value after rounding. Missing or duplicate links, irregular
spacing, auxiliary `coordinates`, unsigned reinterpretation and multiple missing
markers are outside this profile. Use the scientific NetCDF-4 reader for raw
arrays by HDF5 path.

### Check native order and registration

Run `node scripts/check-netcdf4-subgroups.ts ../PureJsImage-corpus` after caching
`cf_dimsindiff_4326.nc` and `cf_nasa_4326.nc`. Both store 15 rows of 11 temperatures
from 273 to 437 K. The first row is at 30° south. The point transform is
`[4, 0, -50, 0, 60/14, -30]`. The last center is at (−10°, 30°).
The outside edges lie half a step farther out, at −52° and −8° longitude
and ±(30 + 30/14)° latitude. The reader reports the bounds of the centers.

Rasterio 1.5.2 with GDAL 3.12.2 displayed both grids north first. Its NASA
corner transform was `[4, 0, -52, 0, -60/14, 30 + 30/14]`. This display reversal
does not change the stored samples. GDAL supplied no affine for the sibling
group example. In that file, `/dims/lat` declares `standard_name=longitude`.
The reader reports `netcdf-coordinate-name-conflict` and retains the label.
The shared `/lat` object, `long_name=latitude`, [latitude units](https://cfconventions.org/cf-conventions/cf-conventions.html#latitude-coordinate)
and the vector itself identify the latitude axis. Both files include EPSG
4326 in the mapping WKT. The reader still marks the CRS incomplete.

To reproduce the [checks](../tests/helpers/netcdf4-subgroups.ts), disable
automatic masking and scaling in netCDF4, read the same slices in h5py and
compare the dimensions and attached objects with `get_dims()` and `dims[i][0]`.
For each window hash the row-major little-endian float64 values followed by
one byte per cell, 1 for valid and 0 for −9999. Hash latitude followed by
longitude separately as little-endian float32. Both real files have only
valid cells. The [synthetic test](../tests/geo-netcdf4-reader.test.ts) includes
a missing cell. The real window reads stay between the first and last requested
sample, including intervening row gaps. At open, 4 KiB metadata pages may also
contain samples and together can cover these small files.

### Legacy record arrays

Unidata's [NetCDF-4.0 reference file](https://github.com/Unidata/netcdf-c/blob/2ed1b285b9c9dbac7de2c7d330e576be16dcade8/ncdump/ref_nc_test_netcdf4_4_0.nc)
has no `_NCProperties` or coordinate variables. Open it with `geoNetCdf4Reader`
and use `await doc.pixelSpace.openDataset('br2')`. The list of map grids is
empty. All axes use indices. No time, distance, CRS or affine is implied.

The HDF5 placeholder for the unlimited dimension `Dr` has length zero.
Each linked record variable stores two records. The reader checks all
references and uses the shared stored length. For `br2`, request
`displayAxes: ['D2', 'Dr']` with `fixedIndices: []`. The rows are
`[-24, -26]` and `[-20, -22]`. For `br22(Dr, D2, D2)`, use
`displayAxes: ['D2#2', 'D2#1']` and `fixedIndices: [{ axisId: 'Dr', index: 1 }]`.
The suffix gives the zero-based storage position of a repeated dimension.
Both axes keep the name `D2`. Inspect `descriptor.metadata.netcdf4.dimensions`
for scale paths and unlimited flags in storage order. Compare samples with
`descriptor.noDataValue` to identify missing cells.

This profile requires root datasets, one empty unlimited scale, fixed
placeholder scales and one HDF5 object reference per axis. The unlimited
axis must come first wherever used. Numeric arrays of rank two or three
can store little-endian int8, int16, int32, float32 or float64 values.
Fixed arrays use contiguous storage. Record arrays use one unfiltered
chunk per record with a version 1 B-tree. A read can fetch a whole
intersecting chunk. The same HDF5 block and metadata limits apply.
The reader rejects inconsistent record lengths, custom fill values,
packing and auxiliary coordinates. Scalars, strings and vectors are
excluded from the pixel array list.

Run `node scripts/check-netcdf4-legacy.ts ../PureJsImage-corpus` with
`geo/netcdf/netcdf4-grouped` in the cache. Despite the historical ID,
all variables are at the root. To reproduce the [reference checks](../tests/helpers/netcdf4-legacy.ts),
sort the 83 numeric arrays by variable name. Use netCDF4 1.7.5.1.post1
and h5py 3.16.0 to compare shapes, values, fill codes and each
`DIMENSION_LIST` target. Hash these four sequences separately with SHA-256.

1. Join lines like `br2 int8 /Dr=2* /D2=2` with LF and no trailing newline.
   Use UTF-8, scale paths in storage order and `*` for unlimited dimensions.
2. With automatic masking and scaling off, concatenate the 1,154 samples
   in C order as big-endian bytes at their native widths.
3. With automatic masking on, write one byte per cell, 1 for valid and 0
   for missing. All cells are valid here. The local control includes missing cells.
4. Write each variable's `get_fill_value()` as a big-endian float64.

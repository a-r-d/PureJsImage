# NetCDF and CF grid readers

## Quick Answer

Import `geoNetCdfReader` from `purejsimage/geo/readers/netcdf` to open CDF-1 or CDF-2 files that
describe a regular rectilinear CF grid. The reader works with browser `File` sources, in-memory
sources, local `ImageSource` adapters, and `HttpRangeSource`. It keeps time, vertical, band-like,
ensemble, and custom dimensions selectable. For irregular one-dimensional coordinates or named `x` and `y` dimensions without coordinate variables, use
`document.pixelSpace`. For HDF5-backed NetCDF-4 files with regular dimension scales, use
[`geoNetCdf4Reader`](#netcdf-4-grids). CDF-5 and curvilinear grids remain unsupported.

```ts
import { createScientificFileContext } from "purejsimage/scientific/browser";
import { geoNetCdfReader } from "purejsimage/geo/readers/netcdf";

const document = await geoNetCdfReader.open(createScientificFileContext(file));
const dataset = await document.openDataset(document.datasets[0].id);
```

## Classic container scope

The parser reads classic NetCDF XDR metadata and selected variable regions. It supports:

- CDF-1 classic containers;
- CDF-2 containers with safe 64-bit offsets;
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

CDF-5 produces an explicit unsupported-version error. Streaming files whose record count is still marked indeterminate
are also unsupported.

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
values, including fill values. Two-dimensional latitude and longitude coordinates produce
`netcdf-curvilinear-grid` and remain inspection only.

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

The supported profile requires `_NCProperties`, root variables, and explicit
`_Netcdf4Coordinates` links to root scales with `_Netcdf4Dimid`. The reader
selects X and Y by their names, or longitude and latitude by their names and
angular units. Both scales must be exactly regular. It preserves file order
and point registration. A WKT authority, when available, is evidence for
the CRS. The reader leaves the CRS incomplete and does not infer a datum.

Opening reads up to 65,536 coordinate values across the file. A plane request
can return up to 256 MiB. A chunked source may require decompressing complete
intersecting chunks. Close the document to release HDF5 state.

This profile excludes nested variables, missing dimension links, nonuniform
spatial scales, unsigned reinterpretation and multiple missing-value markers.
For direct array reads by HDF5 path use the scientific NetCDF-4 reader.

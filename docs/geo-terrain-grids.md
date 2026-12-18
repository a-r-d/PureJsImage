# Terrain, elevation and datum grids

## Large remote windows

Use `HttpRangeSource` for a server that serves byte ranges. A single LAN or ER Mapper
RGB band now reads just that band's columns. Selecting several bands still interleaves
all bands before selection. LCP stores all themes together in each pixel.

Run `npm run browser:test -- browser-tests/geo-ranges.pw.ts` for a loopback HTTP check.
It serves sparse 40,000 by 40,000 grids, with local header companions for EHdr and ERS.
Each test cancels one pending fetch, retries the last three columns of the last two rows
and repeats the window from cache. Each request can read at most 4 KiB. The client
allows 8 KiB of cached payload and 16,385 bytes of successful transfers including the
one-byte probe. These limits describe HTTP bodies and cache storage, not peak process memory.

| Reader | Selected band (one-based) | Logical bytes | Transferred bytes |
| --- | ---: | ---: | ---: |
| LAN | 5 | 8,000,000,128 | 8,321 |
| LCP | 10 | 32,000,007,316 | 15,509 |
| PCRaster | 1 | 1,600,000,256 | 8,449 |
| Northwood GRD | codes and elevations | 3,200,001,028 | 9,221 |
| EHdr | 1 | 6,400,000,000 | 8,193 |
| ER Mapper | 1 | 6,400,000,512 | 4,609 |

To reproduce the reference check, truncate a sparse file to the size from
`sparseGrid` in [the test helper](../tests/helpers/geo-ranges.ts). Write each patch
at its byte offset and save the companion text as `tile.hdr` or `tile.ers` when present.
Rasterio 1.5.2 with GDAL 3.12.2 reads window `((39998,40000),(39997,40000))`.
Compare GRD's fourth band with the scaled values and the stored bytes with the codes.
Only the selected window and headers carry test data.

## Opening a grid

Open one band with the [geo raster API](geo-architecture.md). A registered raster exposes a
dataset named `grid`. A pixel read returns the native values described below. Apply
the band's scale and offset after excluding missing values.

```ts
import { BlobSource } from 'purejsimage/geo/browser'
import { surferReader } from 'purejsimage/geo/readers/surfer'

export async function readCorner(file: File) {
  const doc = await surferReader.open({
    primary: { id: 'topography', name: file.name, source: new BlobSource(file) },
  })
  try {
    const dataset = await doc.openDataset('grid')
    const view = dataset.createView({
      levelId: dataset.descriptor.primaryLevelId,
      spatialDimensions: ['x', 'y'],
      nonSpatial: [],
      sourceBands: [0],
    })
    for await (const tile of view.readPixelRegion({
      region: { x: 0, y: 0, width: 2, height: 2 },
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
}
```

## Choose a reader

Append the entry name to `purejsimage/geo/readers/`. The explicit `all` entry exports
these readers in `geoReaders`. Supply the original file name for detection, especially
for `.gxf`, `.isg`, `.byn`, `.gtx`, `.dem` and `.mem`. The two `.ter` formats have different signatures.

| Entry | Export | Tested profile | Files |
| --- | --- | --- | ---: |
| `surfer` | `surferReader` | DSAA text and DSRB version 1 float64, DSBB float32. One unrotated grid. The blank marker is available as nodata. | 3 |
| `grass-ascii` | `grassAsciiReader` | Six fields in north, south, east, west, rows, cols order. Integer samples include negative values. No null declaration. | 1 |
| `gxf` | `gxfReader` | Plain text or fixed-width base-90 values and runs, default scan order and zero rotation. | 2 |
| `isg` | `isgReader` | Gravimetric ISG 1.0 with regular cell bounds in degrees, heights in meters and a float32 nodata marker. | 1 |
| `leveller` | `levellerReader` | Version 6 with a float32 height field at the end. The height scale is the world spacing. | 1 |
| `terragen` | `terragenReader` | Square SIZE, SCAL and ALTW chunks. The band scale and offset convert signed 16-bit values to meters. | 1 |
| `jdem` | `jdemReader` | Fixed-length mesh rows. The reader converts decimeters to float32 meters and uses the Tokyo datum. | 1 |
| `byn` | `bynReader` | Regional point grids with whole arcsecond spacing and signed 16-bit or 32-bit samples. The header specifies the data byte order. | 1 |
| `gtx` | `gtxReader` | One big-endian float32 grid of vertical offsets. Source longitudes retain their original range. | 1 |
| `ntv2` | `ntv2Reader` | One subgrid in arcseconds with four interleaved float32 components, 16-byte records and a final END record. Both byte orders. | 2 |
| `dted` | `dtedReader` | Level 0, 121 by 121 posts on WGS 72 or WGS 84. The reader checks profile numbers and checksums. Missing columns and void posts use -32767. | 2 |
| `usgsdem` | `usgsDemReader` | Level 1 northern UTM grids. Each column holds up to 146 signed elevations in metres. | 1 |
| `ehdr` | `ehdrReader` | One float32 BIL band in either byte order. Requires the matching HDR label. | 2 |
| `ers` | `ersReader` | ER Mapper signed 8-bit Red, Green and Blue bands or one big-endian float32 band. Open the ERS header with its binary companion. | 2 |

GXF follows the [base-90 encoding on pages 8 and 9](https://pubs.usgs.gov/of/1999/of99-514/grids/gxf.pdf#page=8).
The compressed dummy code produces the float32 representation of -10¹². As in the
GDAL reference, this value has no separate validity mask. Custom dummy codes are unsupported.

USGS DEM, DTED, Terragen, Leveller, BYN, GTX and NTv2 map integer indices to sample points. The other
transforms map pixel corners. Terragen and Leveller use a positive Y step. DTED and
JDEM resolve a full geographic CRS. ER Mapper recognizes one projected CRS.
The ISG example names an ellipsoid.
The reader leaves its datum unknown. GXF projection text is not interpreted.

## Read datum grid values

The three readers expose nodes from west to east and north to south. The horizontal
coordinates are degrees. Check the reference frame before applying a shift. The
readers do not convert between datums.

- For [BYN](https://webapp.csrs-scrs.nrcan-rncan.gc.ca/geod/tools-outils/sample_doc_files/NRCan_Geoid_GridFormat_EN_2023.pdf),
  exclude the integer marker and multiply by the band scale. The reader reports
  meters for geoid heights. The reference file declares an unspecified type,
  so its band has no unit. Mean samples, global grids and scaled bounds are unsupported.
- For [GTX](https://gdal.org/en/stable/drivers/raster/gtx.html), the no-data marker
  is -88.8888. Compare a stored value to `Math.fround(-88.8888)`. The reprojection
  sampler rounds float32 source markers once before interpolation.
- For [NTv2](https://www.land.vic.gov.au/__data/assets/pdf_file/0027/512298/GDAit-User-Guide-V1211.pdf#page=26),
  bands 0 and 1 contain latitude and longitude offsets. Bands 2 and 3 contain
  their errors. The longitude offset is positive west. The reader reverses both
  storage axes and preserves the original offset signs. The source and target
  system names are in `descriptor.formatEvidence`.

## Read an EHdr raster

Open the `.bil` file. The [Esri BIL label](https://desktop.arcgis.com/en/arcmap/latest/manage-data/raster-and-images/bil-bip-and-bsq-raster-files.htm)
supplies the shape, byte order and map geometry. The [GDAL EHdr driver](https://gdal.org/en/stable/drivers/raster/ehdr.html)
describes the `PIXELTYPE` field. In Node.js, keep the files together and pass
the BIL path to `createScientificPathContext` from `purejsimage/scientific/node`.
In a browser, supply a named primary file and resolve relative companion names
through `context.companions`. The reader looks for the matching `.hdr` and
optional `.prj`, trying lowercase then uppercase extensions.

- The explicit layout requires `LAYOUT BIL`, `NBITS 32` and `PIXELTYPE FLOAT`.
  `BYTEORDER I` or `LSBFIRST` selects little-endian samples. `M` or `MSBFIRST`
  selects big-endian samples. Rows must be tightly packed. One optional finite
  `NODATA` or `NODATA_VALUE` marker is preserved at header precision. Compare
  it at float32 precision when making a mask.
- For the older GridFloat convention, the label omits all three layout and
  sample fields. The reader accepts this only with `MSBFIRST` or `LSBFIRST`,
  a lower-left corner, `CELLSIZE` and exactly four bytes per cell. Check
  `document.metadata.gridFloat` to see when this convention was used.
- `XLLCORNER` and `YLLCORNER` locate the lower-left outer corner. Add the
  raster height times `CELLSIZE` to the Y coordinate for the upper edge.
  `ULXMAP` and `ULYMAP` locate the first cell center. Subtract half of
  `XDIM` from X and add half of `YDIM` to Y for the upper-left outer corner.
  Both forms produce a pixel-is-area grid with rows running south.
- Partial or conflicting geometry is rejected. Without geometry, use
  `document.pixelSpace.openDataset('band-1')` after checking for pixel
  space. A PRJ alone cannot locate the pixels. The reader keeps PRJ text
  as evidence and leaves the authority unresolved. An absent PRJ gives
  an unknown CRS even when the transform is known.

The reader limits each sidecar to 64 KiB and PRJ text to 4,096 characters.
The raster can have up to 2,147,483,647 cells. Integer samples, multiple
bands, row padding, nonzero byte offsets and other label fields are
unsupported. The reader does not apply external color tables or masks.

## Read an ER Mapper raster

Import `ersReader` from `purejsimage/geo/readers/ers`. Open the named `.ers`
header as the primary source. The companion resolver receives a relative
name with the final extension removed. For example, supply `8s` alongside
`8s.ers`. The reader uses the file name supplied by the caller and ignores
the descriptive `Name` field. Both files contribute to the dataset identity.

The [ER Mapper driver in GDAL](https://gdal.org/en/stable/drivers/raster/ers.html)
provides the reference values for these two ERStorage layouts.

- **Signed RGB.** `Signed8BitInteger` with `LSBFirst` stores one row of Red,
  then Green, then Blue. Select `sourceBands: [2, 0]` for Blue and Red in that
  order. Each output value is a signed byte. The labels give the band names.
  A single-band request reads only the selected columns of that band in
  each row. Multiband requests read those columns from all three bands.
  The reader leaves color interpretation undefined and applies no display scaling.
- **Elevation.** `IEEE4ByteReal` with `MSBFirst` stores one float32 band.
  `HeaderOffset` counts bytes in the binary companion before the first pixel.
  In `ers_dem.ers` the offset is 512 and the first value is -9999. Exclude
  the optional `NullCellValue` at float32 precision before computing statistics.
  The label gives no elevation unit or vertical datum.

Both grids use the top-left corner of cell (0, 0). Add half a cell east and
move half a cell south to reach its center. The NAD27 `NUTM11` grid uses
[EPSG:26711](https://epsg.io/26711) in metres. GDA94 `GEODETIC` uses
longitude and latitude in degrees. Its authority code stays unset. The
reader rejects negative-zero degrees with nonzero minutes or seconds
because the sign is ambiguous across implementations.

The reader accepts ERStorage 5.0 or 6.0 raster labels up to 64 KiB and
2,147,483,647 cells. It requires an exact payload length. Other cell types,
external `DataFile` links, algorithms, rotations, nonzero registration cells,
missing geometry and other coordinate spaces are unsupported.

## Read a USGS DEM

Open a `.dem` file with `usgsDemReader` and select band 0 of `grid`. The
[USGS type B records](https://pubs.usgs.gov/dug/0005/dug0005.pdf#page=41)
store elevations from south to north. The reader returns north to south
rows of signed 16-bit metres. Exclude -32767 from statistics. It marks
both explicit voids and points outside a column's elevation profile.

The grid extends north and south to multiples of the posting interval.
Each column starts at the nearest post measured from the southern grid
point. Exact ties go north. Decimal fractions close to a half step can
round either way at floating-point precision, as in GDAL. In
`record_1025_ending_with_linefeed.dem`, point (0, 0) is at easting
440720.5859375 and northing 3751200 in NAD27 UTM zone 11N. Move
1.171875 metres east per column and 600 metres south per row. Each of
the 1,024 profiles has two elevations. All 1,024 cells in row 2 are missing.
The reader resolves northern WGS 84 zones and the tested NAD27 and NAD83
zone ranges. A missing or unknown datum leaves the CRS unresolved.
The metadata retains the vertical datum code. No height conversion is applied.

The reader accepts rectangular, unrotated level 1 grids with one profile
per column, whole-metre elevations and zero local datum offset. It requires
one 1,024-byte record per profile, with no separator or a consistent LF
or CRLF. Continuation records, accuracy records, geographic coordinates,
feet and rotated profiles are unsupported. The grid can have up to 4,096
rows and 2,147,483,647 cells.

Opening reads just the header and its separator. A crop reads the requested
columns in groups of up to 64 records (65,664 bytes). It parses only the
requested rows. A short crop still reads each selected column's full record.

## Access and memory limits

Binary Surfer, Terragen, Leveller, BYN, GTX, NTv2 and EHdr read just the selected row spans after parsing
the header. NTv2 also checks the end record and reads all four components of each selected node. Leveller searches up to 512 tags with header offsets up to 1 MiB.
ER Mapper reads the requested columns only. For signed RGB it reads three
spans per row before band selection. The interleaved row is limited to 64 MiB.
The float32 path uses the shared array reader. Both ER Mapper paths allow
up to 1,048,576 payload reads per request.

The shared array reader limits each read block to 64 MiB and 32 rows. DTED reads
the complete tile to check each available column, at most 34,162 input bytes.

The text readers load up to 16 MiB of input and buffer up to 4,194,304 cells.
The largest float64 plane takes 32 MiB in addition to text and parser storage.
A small crop still incurs this opening cost.

## Verify the 21 reference grids

Use [the same corpus revision as the compatibility run](scientific-corpus-expansion.md#reproduce).
With dependencies installed in adjacent checkouts, fetch only the files for these readers.

```sh
cd ../PureJsImage-corpus
npm run --silent corpus -- list --domain geo |
  awk '$2 ~ /^(surfer|grass-ascii|gxf|isg|leveller|terragen|jdem|dted|usgsdem|gtx|byn|ntv2|ehdr|ers)$/ { print $1 }' |
  while read -r id; do npm run corpus -- sync --case "$id" || exit 1; done
cd ../PureJsImage
node scripts/check-terrain-grids.ts ../PureJsImage-corpus
PUREJSIMAGE_CORPUS=../PureJsImage-corpus npm run browser:test -- browser-tests/geo-terrain-grids.pw.ts
```

The [checker](../scripts/check-terrain-grids.ts) verifies each input SHA-256 before
opening it. The 21 grids contain 44,079 samples across 29 bands. To reproduce the independent digests,
open each input under its original name with Rasterio 1.5.2 and GDAL 3.12.2.
Read each band separately with `read(i)` without scaling. Serialize it in row-major order
with the band's native sample type and little-endian byte order. Append the bytes of
`read_masks(i)` in the same order, using 0 for invalid and 255 for valid. Hash the
concatenation with SHA-256. Record dimensions, type, nodata, scales, offsets,
the first six affine coefficients and the `AREA_OR_POINT` tag separately.
For point grids the checker moves the GDAL corner origin half a cell along each axis.
The GTX, NTv2 and point BYN files store node coordinates but omit the GDAL point tag.
The adjusted origins match the coordinates in the headers.

For [EHdr](../tests/helpers/ehdr-oracle.ts), repeat the digest for each
listed window with `read(1, window=window)` and `read_masks(1, window=window)`.
Check every value against the BIL bytes in the declared byte order. Compare
`xy(0, 0)` and `xy(height - 1, width - 1)` with the two extreme cell centers.
The real files have no missing cells. The [synthetic fixtures](../tests/helpers/ehdr.ts)
use a five-column, three-row grid. Rasterio marks sample 5 invalid with
`-9999` and sample 12 invalid with `-2.3`, counting from zero in row order.

For [ER Mapper](../tests/helpers/ers-oracle.ts), use the window's band
indices plus one for Rasterio. Read both the samples and the masks in
that order. Transpose each array from band, row, column to row, column,
band before hashing the little-endian sample bytes followed by the validity
bytes. Compare the two extreme cell centers as for EHdr. The real signed
file has only nonnegative values. The [offline examples](../tests/helpers/ers.ts)
include -128, -1 and 127 and a separate elevation file with two invalid cells.

For [USGS DEM](../tests/helpers/usgsdem-oracle.ts), use the
[GDAL USGSDEM driver](https://gdal.org/en/stable/drivers/raster/usgsdem.html).
For each listed window hash the little-endian int16 values followed by
the mask bytes from `read_masks(1, window=window)`. Compare the point origin
with `xy(0, 0)`. To check partial columns and rounding, write the
[generated profiles](../tests/helpers/usgsdem.ts) from `demBytes('\n', phase)`
to a `.dem` file with offsets of 0, 9, 15 and 21 metres. At 9 metres the
extra row is at the north end. At 15 and 21 metres it is at the south end.

The [unit tests](../tests/geo-terrain-grids.test.ts) and
[browser tests](../browser-tests/geo-terrain-grids.pw.ts) use generated grids and run offline.

## Remaining work

The remaining unsupported geospatial case is `fakegsc.gsc`. The
[GDAL test](https://github.com/OSGeo/gdal/blob/c09da7bace12c3ce9c00421dccc83a5db2a197ff/autotest/gdrivers/gsc.py)
describes its input as artificial and incorrect. This 56-byte file has
one valid float32 zero, no CRS and zero spacing on both axes. Keep the
original coefficients. The grid cannot establish orientation or registration.

In a local 13 by 5 control built from the
[GDAL driver layout](https://github.com/OSGeo/gdal/blob/37d8fb785f6ca88b78460462942f328f1f60aeab/frmts/raw/gscdataset.cpp),
GDAL 3.12.2 returned the 65 expected values, including two missing cells,
and spacings of 2 and −3. This checks driver behavior only. Before adding
support, find a public grid with multiple rows, known spacing and producer
documentation identifying the origin as a cell center or corner. Compare
the first and last rows, mask and registration against that evidence.

The [NITF 2.0 case](geo-tiled-rasters.md#nitf-20-bilevel-images) passes in pixel space.
The [RPC-only GeoTIFF](geo-architecture.md#geotiff-rpc-metadata) passes
pixel and metadata checks. Use the explicit RPC transform for positioning at a known height.
The [Zarr case](geozarr-reader.md#pixel-only-reads) passes its numeric checks.
Its map attributes remain unverified.

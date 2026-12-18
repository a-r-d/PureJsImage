# Map, elevation, bathymetry and imagery rasters

A registered file exposes a geo dataset named `grid`. The reader keeps its
affine and leaves the CRS unresolved. An unregistered file has an empty
`datasets` list and exposes native arrays through `pixelSpace`. Use the
first array for a single band or the red channel. No map transform is inferred.

## Raster Matrix Format

Import `rmfReader` from `purejsimage/geo/readers/rmf`. The reader handles
the primary raster in selected RSW and MTW files. The [Panorama format
description](https://gisweb.ru/bitrix/components/bitrix/forum.interface/show_file.php?action=download&fid=13021#page=5)
lists the file header fields. See also the [GDAL RMF driver](https://gdal.org/en/stable/drivers/raster/rmf.html).

- Versions 1.04 and 2.00 use a 320-byte header. The reader handles both byte orders.
- RSW can contain one-bit or four-bit indices with byte-aligned rows, 24-bit BGR
  or 32-bit BGRX. The reader returns indices without expanding the palette.
  Color maps expose red, green and blue in that order. X is padding.
- The MTW profile reads raw float64 heights. No vertical conversion is applied.
- Compressed maps can mix raw tiles with 12-bit LZW or sequential 4:2:0 YCbCr
  JPEG. The JPEG path uses the shared coefficient parser and a fixed-point
  inverse transform for stored raster colors. It crops padded columns.
- The reader skips overviews. It rejects inverted rasters, sparse tiles, other
  sample depths, RMF DEM compression and version 2.01 scaled offsets.

A region request fetches complete intersecting tiles. Both the number of tiles
and the pixels per tile are limited to 1,048,576. The directory takes up to 8 MiB.
An MTW tile takes up to 8 MiB for its input and another 8 MiB for byte conversion.
JPEG coefficient storage is capped at 8 MiB per tile. JPEG needs additional
component planes and RGB output. A partial tile also needs a crop buffer.

## ERDAS IMAGINE

Import `hfaReader` from `purejsimage/geo/readers/hfa`. It reads one internal
layer in HFA version 1 files with 128-byte directory entries. The reader checks
the embedded type dictionary before using the corresponding record layouts.

- Samples can be unsigned bytes, signed 32-bit integers or 32-bit floats.
  Thematic layers return indices. A finite scalar byte or double marker
  identifies missing values without changing the samples.
- Tiles can contain raw samples or run-length compressed data. The reader
  also handles packed differences without run counts. Float differences
  operate on the stored bit patterns.
- North-up map coordinates refer to pixel centers. The reader checks both
  corners against the spacing before converting to a corner-based affine.
  It retains the projection name and map unit as evidence.
- External spill files, multiple primary layers, other sample types, rotated
  transforms and invalid tiles are unsupported. The reader skips overviews.

The reader inspects up to 512 directory entries and 64 KiB each for the
dictionary and map information. The tile table takes up to 14 MiB. A request
decodes one intersecting tile at a time, with up to 1,048,576 samples per tile.
Input is limited to 8 MiB plus a 13-byte header. Output and a partial crop
can each take up to 4 MiB.

## Bathymetric Attributed Grid

Import `bagReader` from `purejsimage/geo/readers/bag`. It reads the base grid
of BAG 1.x files with float32 elevation and uncertainty surfaces. Select band
0 for elevation and band 1 for uncertainty. Band 2 is nominal elevation when
present. The reader returns metres and keeps the explicit HDF5 fill value of
each surface in `descriptor.bands[i].noData`. Test each band separately.

The [BAG specification, section 4.2](https://www.ngdc.noaa.gov/mgg/bathymetry/noshdb/ons_fsd.pdf#page=23)
places the first stored node at the southwest corner. The reader reverses rows
to match the [GDAL base grid](https://gdal.org/en/stable/drivers/raster/bag.html).
For a north-first view, pixel (0, 0) is at the western coordinate and
`south + (height - 1) * rowSpacing`. The reader reports `source-bounds-differ`
if the northeast XML coordinate conflicts with the dimensions and spacing.
This occurs in `true_n_nominal.bag`.

The reader requires point geometry, two named dimensions and GML corner
coordinates in the embedded XML. Detection checks the initial HDF5 signature
and looks for `BAG_root` within 4 KiB. XML is limited to 4 MiB. Each region
reads all base surfaces in blocks of up to 262,144 nodes, then selects the
requested bands. Interleaved output takes up to 3 MiB per block. HDF5
decompression can require a complete chunk, capped at 16 MiB decoded.
Variable-resolution refinements and tracking lists are excluded.
`metadata.hasVariableResolution` indicates that refinement records are present.

## National Imagery Transmission Format

Import `nitfReader` from `purejsimage/geo/readers/nitf`. It reads selected
unencrypted NITF 2.1 images and one NITF 2.0 profile. The
[GDAL NITF driver](https://gdal.org/en/stable/drivers/raster/nitf.html)
provides independent image and coordinate checks.

- For a single image with four north-up geographic corner centers in degrees,
  minutes and seconds, open `grid`. The reader derives a corner-based affine
  and keeps the CRS unresolved. These locations can be approximate.
- For images without coordinates or with four identical corners, use
  `document.pixelSpace.openDataset('image-1')` after checking for pixel space.
  Images are numbered from one in file order. A scene with several registered
  images or a mix of registered and unregistered images is unsupported.
- Uncompressed blocks support byte grayscale and RGB with band or pixel
  interleaving. The reader fetches only intersecting blocks. An unregistered
  single-block SAR image with interleaved big-endian float32 I and Q samples
  exposes both components in that order. The reader does not apply calibration,
  convert to magnitude or interpret SICD sensor geometry.
- C3 and C8 require one grayscale block covering the image. C3 uses sequential
  JPEG with embedded tables. C8 uses a raw JPEG 2000 codestream. Both return
  unsigned 8-bit samples and decode the whole block for a crop. A C8 codestream
  whose size or sample type differs from the image header is rejected before
  any tile is decoded.
- NITF 2.1 limits are 64 images per file, 1,048,576 blocks per image and 1,048,576
  pixels per block. Each compressed image can use up to 8 MiB of input plus
  codec working memory. Lookup tables, encrypted
  or masked blocks and skewed corner coordinates are unsupported.

### NITF 2.0 bilevel images

For C1 with the `2DH` code, use `document.pixelSpace.openDataset('image-1')`.
The result has index axes and one unsigned byte per sample. Both 0 and 1
are valid. The reader supplies no map grid. This profile requires the short
headers without extensions, one unregistered monochrome image and one
full-size block in mode B. Width must be a multiple of eight and height a
multiple of four. Each dimension is limited to 1,024.

A crop needs the complete compressed block, up to 8 MiB. The reader checks
Group 3 bits most significant first. Each group starts with a one-dimensional
row followed by three rows coded relative to the previous row. Only the
tested framing is supported, with an unpadded tagged end-of-line marker
before each row, seven tagged markers at the end and zero fill to the next
byte. Each read validates the block before returning samples. It keeps at
most 128 KiB of packed pixels plus two row change lists and expands only
the requested window in blocks of up to 32 rows (32 KiB).

## PCIDSK

Import `pcidskReader` from `purejsimage/geo/readers/pcidsk`. Open `grid` for
the primary north-up raster. The reader uses the six affine coefficients from
a `POLYNOMIAL` or `PROJECTION` segment and keeps the original projection label
in `descriptor.formatEvidence.projection`. It leaves the CRS unresolved.

- `BAND` holds one to four contiguous unsigned byte planes. Read bands in
  any order with zero-based `sourceBands`. Each row read fetches spans of
  up to 4,096 samples from every plane before selecting bands.
- `FILE` must reference a single internal, uncompressed byte layer at
  `/SIS=0`. TILEV1.1 uses linked 8 KiB pages. TILEV2 uses a binary page
  table and power-of-two page sizes from 8 KiB to 1 MiB. Both directories
  must be little-endian. The reader loads the index, fetches intersecting
  tiles and removes padding at the right and bottom edges.
- The segment table is limited to 128 KiB, metadata to 1 MiB and the
  directory to 8 MiB. A tiled layer can use up to 2 GiB, 262,144 pages
  and 262,144 tiles of up to 1,048,576 pixels each.
- Only rasters with all samples valid are supported. The reader rejects
  sparse tiles, tile fill values and explicit no-data metadata. It reads
  the primary file alone. GDAL masks or no-data values held in sidecars
  such as `.aux.xml` are outside this profile. Overviews, external images,
  pixel interleaving, compressed tiles and rotated grids are unsupported.

## BSB nautical charts

Open the `.kap` file with `bsbReader` from `purejsimage/geo/readers/bsb`.
The reader returns zero-based byte indices into the default RGB palette.
Use `renderBsbRgba(document, indices)` from the same entry point to expand
a packed window of up to 16,777,216 indices into opaque RGBA bytes.

For a registered chart, open `grid`. Check `document.metadata.controlPoints`
and `document.metadata.maxResidualMetres` before using the transform.
**Do not use these charts for navigation.** The affine is a least-squares
fit to three or four projected reference points. The Australian sample
differs from the fit by about 66.8 km at each point. The reader reports
the `bsb-affine-fit` warning even for a close fit. Without reference points,
use `document.pixelSpace.openDataset('palette')` after checking for pixel
space. The projection name alone cannot locate pixels.

- BSB versions 2.0 and 3.0 support 3-bit and 7-bit runs with consecutive
  RGB entries starting at one. The row directory uses big-endian offsets.
  The reader decodes each intersecting scanline in full. Without a directory
  it scans up to 8 MiB of encoded data once to locate rows.
- Limits are 64 KiB for the header, 262,144 rows and columns per axis,
  and 32-bit file offsets. Alternate palettes, polynomial warps, longitude
  phase changes, datum shifts and separate chart catalogs are unsupported.
- The supported profiles use the WGS 84 ellipsoid with an equatorial
  origin and zero false offsets. Lambert conformal conic uses `PP` as the
  central meridian and `P2` and `P3` as standard parallels. The sample
  omits its datum. The reader follows GDAL's ellipsoid choice and keeps
  the CRS unresolved. Transverse Mercator requires WGS 84, metres, unit
  scale and points within six degrees of `PP`. See the
  [Lambert equations](https://epsg.io/9802-method) and
  [Transverse Mercator series](https://proj.org/en/stable/operations/projections/tmerc.html).

## ERDAS LAN

Import `lanReader` from `purejsimage/geo/readers/lan`. Open the `.lan` file
as a single source. The reader accepts 128-byte `HEAD74` headers in either
byte order with one to seven bands. Each row contains one span per band,
in file order. For a registered three-band image, `sourceBands: [2, 0]`
returns the third and first bands in that order.

- Byte rows can have odd or even widths. Packed 4-bit rows require an even
  number of pixels. The high nibble comes first. A crop can start at an
  odd column and can have an odd width. Values stay in the range 0 to 15
  in a `Uint8Array`. Zero is a valid sample.
- With map type zero and positive cell sizes, the stored coordinates locate
  the first pixel center. Subtract half a cell in X and add half a cell in Y
  for the top-left outer corner. Neither reference file identifies a datum.
  The reader preserves the map type and leaves the CRS unknown.
- With both cell sizes zero, read `document.pixelSpace` using `band-1`,
  `band-2` and so on. A single missing cell size is invalid. Other registered
  map types, 16-bit samples, padded payloads, pre-7.4 headers and external
  registration or palette files are outside the supported profile.

A single-band read fetches only the bytes that intersect the requested
columns in that band. A multiband read fetches those columns from all
bands, then selects the output bands. The limits are 2,147,483,647 cells
per grid, 64 MiB per interleaved row and 1,048,576 payload reads per request.

## PCRaster local drain direction

Use `pcrasterReader` from `purejsimage/geo/readers/pcraster` for a CSF 2
local drain direction map. Open `grid` and select band 0. The returned
unsigned bytes are categories. Use the band’s `categories` to label them.

| Northwest 7 | North 8 | Northeast 9 |
| --- | --- | --- |
| West 4 | Pit 5 | East 6 |
| Southwest 1 | South 2 | Southeast 3 |

Code [5 identifies a pit](https://pcraster.geo.uu.nl/pcraster/4.4.2/documentation/pcraster_manual/sphinx/op_pit.html).
Code 255 marks a missing cell. The reader rejects other codes in the
requested window. It does not traverse a drainage network when opening a file.

Both header byte orders are supported. The upper-left corner and square
cell size give the grid location, with rows running south. The CRS is
unknown. The reader checks the 256-byte header and reads selected spans
in blocks of up to 32 rows and 64 MiB. Other value scales, other cell
types, attribute tables, rotated grids and reversed row order are unsupported.

## FARSITE LCP

Use `lcpReader` from `purejsimage/geo/readers/lcp` to open a FARSITE v4
landscape. Open `grid` and check `descriptor.bands` before selecting themes.
The first five are elevation, slope, aspect, fuel model and canopy cover.
An optional crown group adds canopy height, canopy base height and canopy
bulk density. An optional ground group adds duff and coarse woody debris.
For example, duff is band 5 without crown fuels and band 8 with them,
using zero-based indices.

Reads return the original signed 16-bit values. Multiply by the band's
`scale` when present to get physical units. In the corpus file the first
canopy height is 175, or 17.5 metres. The [LCP header](https://gdal.org/en/stable/drivers/raster/lcp.html)
does not declare a missing value. The mask treats every cell as valid.
Check the source's conventions before interpreting a value of -9999.

The western and northern edges locate the upper-left corner. The CRS stays
unknown. The reader ignores projection sidecars and supports only little-endian
files with GDAL's default metric theme options and standard fuel models.
Opening the file reads the 7,316-byte header. A window reads all themes
for just the selected pixels, then returns the requested bands in order.
The reader limits each block to 32 rows and 64 MiB.

## Northwood GRC

Use `nwtGrcReader` from `purejsimage/geo/readers/nwt-grc` for version 2
`HGPC8` classified grids. Band 0 of `grid` returns one unsigned byte per
cell. Look up the code in `descriptor.bands[0].categories` to get its
label and `#rrggbbaa` color. Zero means missing and has transparent white
as its color. An unknown class raises an error when you read that cell.

The grid bounds locate the outer cell centers. The reader shifts by half
a cell to give the upper-left corner. It preserves the MapInfo coordinate
string in `metadata.projection` and leaves the CRS unresolved. It does
not read a companion `.tab` file.

The reader checks the 1,024-byte header and at most 67,326 bytes of class
records at the end of the file, then reads just the requested row spans.
It supports square cells, 1 to 255 consecutive RGB classes starting at
one and printable ASCII labels up to 255 bytes. Packed codes, sparse tables
and single-row or single-column grids are unsupported.

## Northwood GRD

Use `nwtGrdReader` from `purejsimage/geo/readers/nwt-grd` to open a numeric
Vertical Mapper grid. Choose the dataset by its ID.

| ID | Samples | Use |
| --- | --- | --- |
| `grid` | One float32 measurement per cell | Use this for analysis. The missing value is `Math.fround(-1e37)`. |
| `codes` | One unsigned 16-bit integer per cell | Inspect the stored values. Zero is missing. The band carries the scale and offset. |
| `display` | Three unsigned byte bands | Select red, green and blue in any order. White can mean missing or a valid low value. Use the grid for validity. |

For a valid code, the reader computes `low + (code - 1) * scale` and
rounds the result to float32. The scale is the float32 range divided
by 65,534. Do not apply the scale again to `grid`. The display uses the
upper 12 bits of each code to index a 4,096-color table. It rounds
half levels up. Some generated ramps differed from GDAL by one channel
level at these ties. The numeric grid is independent of color rounding.

The reader accepts version 2 `HGPC1` grids with square cells, little-endian
codes, a four-byte zero trailer and 2 to 32 ordered color stops covering
the entire numeric range. Other encodings, clipped ramps and stops that
share a display bin are unsupported. The header stores outer cell centers.
The reader recognizes explicit WGS 84 UTM definitions in metres with
standard parameters. Otherwise it retains the coordinate string and
leaves the CRS unknown. The reader ignores `.tab` sidecars.

Opening a grid reads 1,024 header bytes and the trailer. Every dataset
reads two source bytes per requested cell in blocks of up to 32 rows.
Only the selected window needs conversion.

## Check real files

Use the [paired corpus revision](scientific-corpus-expansion.md#reproduce).
The test files stay in its checksum-verified cache. To fetch just these files
and run the checks from adjacent checkouts, use the following commands.

```sh
cd ../PureJsImage-corpus
npm run --silent corpus -- list --domain geo |
  awk '$2 ~ /^(rmf|hfa|bag|nitf|pcidsk|bsb|lan|pcraster|lcp|nwt-grc|nwt-grd)$/ { print $1 }' |
  while read -r id; do npm run corpus -- sync --case "$id" || exit 1; done
cd ../PureJsImage
node scripts/check-tiled-rasters.ts ../PureJsImage-corpus
PUREJSIMAGE_CORPUS=../PureJsImage-corpus npm run browser:test -- browser-tests/geo-tiled-rasters.pw.ts
```

The [reference digests](../tests/helpers/tiled-references.ts) cover 1,130,979
samples in 45 bands across six RMF, five HFA, four BAG, three PCIDSK, three BSB,
two LAN, one PCRaster, one LCP, one Northwood GRC and one Northwood GRD file.
For each band, use `read(i)` in
Rasterio 1.5.2 with GDAL 3.12.2. Serialize samples in row-major order with
big-endian byte order, then append the bytes of `read_masks(i)` and take SHA-256.
Compare every band exactly, including the JPEG tiles. Record the dimensions,
sample type, scalar no-data marker and affine separately. For the six files
without a map transform the checker requires pixel arrays.

For [Northwood GRD](https://gdal.org/en/stable/drivers/raster/nwtgrd.html),
use band 4 and `read_masks(4)` for measurements and validity. Read the
little-endian codes from byte 1,024. Hash them in big-endian order with
the mask appended. Compare band 4's mask with the nonzero codes. Hash
bands 1 through 3 separately as pixel-interleaved RGB bytes. Check
`crs.to_epsg()` and the positions of the first and last centers. The
[offline test](../tests/geo-nwt-grd.test.ts) also writes every 16-bit
code in ascending order to a 256 by 256 grid. Open it with the same driver
and compute the RGB and float32 digests as above.

To repeat the larger comparison, use NumPy's `default_rng(5201)`. For
each stop count from 2 through 32, generate three ramps in sequence.
Draw two endpoints with `uniform(-250, 250, size=2)`, cast to float32
and sort. Convert both endpoints to Python floats and use
`linspace(low, high, count, dtype="f4")` for the stop values. Then draw
the colors with `integers(0, 256, size=(count, 3))`. Write the endpoints
as both ranges and reuse the same 256 by 256 code grid for every ramp.

For [Northwood GRC](https://gdal.org/en/stable/drivers/raster/nwtgrd.html),
use GDAL's `GetRasterCategoryNames` for labels and Rasterio's `colormap(1)`
for colors. The last label is `thre` in the file. There are 22,164 missing
cells and three classes with 12,203, 6,237 and 7,361 cells. Compare all
six affine terms and five windows, including class boundaries. Reopen the
[generated 5 by 3 grid](../tests/helpers/northwood.ts) with the same driver
to check labels, colors, mask and the center of the first cell at (-12, 43.5).

For LCP, compare all eight `descriptions`, band unit codes, masks and corner
coordinates. The first cell center is (-1328130, 2961720). For the
[synthetic landscapes](../tests/helpers/lcp.ts), write a 5 by 3 signed int16
GeoTIFF with 5, 7, 8 or 10 bands. Store `100 * band + 5 * row + column`
with zero-based indices and replace the first row of elevation with
`[-32768, -9999, -1, 0, 32767]`. Use `from_origin(510000, 4200000, 12.5, 12.5)`
and Rasterio's `shutil.copy` with driver `LCP`, `LATITUDE=-31`,
`LINEAR_UNIT=METER`, `CALCULATE_STATS=NO` and `CLASSIFY_DATA=NO`.
Reopen the output to compare samples and theme order. The test fixtures
also use a 7.5 metre row interval to check unequal cell dimensions.

For [PCRaster](https://gdal.org/en/stable/drivers/raster/pcraster.html), check
`PCRASTER_VALUESCALE=VS_LDD` and compare the stored bytes with band 1.
The 80 by 100 map has 3,844 missing cells. Following the keypad directions
from each of the 4,156 valid cells reaches the single pit at zero-based
column 22, row 29. The [checker](../tests/helpers/tiled-oracle.ts) also
compares five windows, including the pit and the bottom-right edge.

For LAN, the [GDAL LAN driver](https://gdal.org/en/stable/drivers/raster/lan.html)
returns rows `[1, 2]` and `[3, 4]` in both files. The center of pixel (0, 0)
is (1.5, 48.5). The files contain no evidence for GDAL's default datum.
For the [generated cases](../tests/helpers/lan.ts), compare all one-to-seven
band counts in both byte orders, with and without registration. Each image
has four rows and either five byte samples or six packed samples per band
per row. The zero-based value is `(37 * band + 23 * row + 5 * column)`
modulo 256 or 16. An additional five-column packed example with a padding
nibble per band row disagreed with GDAL. That layout is rejected.

For BSB, use the [GDAL BSB driver](https://gdal.org/en/stable/drivers/raster/bsb.html)
with its default palette. Hash the RGBA bytes from `colormap(1)` in index
order and hash the rendered pixels in row order separately. Compare four
windows per chart. Read geographic coordinates from each `REF` record and
compare projected easting and northing with Rasterio's `gcps` to within
one micrometre. Measure each point's distance to the affine evaluated at
its original column and row, including positions outside a cropped image.

Rasterio also decoded the six [synthetic charts](../tests/helpers/bsb.ts)
with and without row directories. The 296-pixel run alternates between
indices 0 and 2. Each row ends with indices 1, 1, 2, 0. Rows 128 to 130
exercise multi-byte row numbers.

For PCIDSK, open each `.pix` with the [GDAL PCIDSK driver](https://gdal.org/en/stable/drivers/raster/pcidsk.html).
Each file has one byte band, an unset no-data marker and a mask of 255 throughout.
Compare all six affine terms exactly and check that only band index zero is
selectable. For each of the four windows per file, compare `read(1, window=Window(x, y, width, height))`
in row order. The two tiled images share the same samples and coordinates
but have different directories. The 5 by 4 window crosses four tiles.

The [synthetic PCIDSK files](../tests/helpers/pcidsk.ts) use 65 rows and
65 columns with `(7 * x + 11 * y + 19 * band + 1) % 251` for zero-based
indices. Rasterio verified all samples and the transform
`from_origin(500000, 4100000, 2, 3)` for one to four contiguous planes,
both tiled directories with reordered pages and TILEV2 with 16 KiB pages.

For BAG, open the file with its `.bag` extension and confirm the driver is
`BAG`. Use `xy(0, 0)` to compare the origin of the point grid. Check each
Rasterio band against its HDF5 dataset with reversed rows and compare
`nodatavals[i - 1]` with the dataset fill value. In the southern hemisphere
sample, all 3,692 uncertainty nodes are missing and every elevation is valid.

The synthetic BAG is a 5 by 4 h5py grid with 2 by 3 gzip chunks. For a stored
row-major index `i`, use `-i - 0.5` for elevation, `i / 8` for big-endian
uncertainty and `i + 20` for nominal elevation. Set indices 12, 8 and 6
respectively to the fill values 1,000,000, 1,000,000 and 0. The southwest
node is (100, 200) and the column and row intervals are 2 and 3.

The [NITF digests](../tests/helpers/nitf-references.ts) cover 1,057,776 sample
components in seven images across five files. Read every Rasterio subdataset
in order. Check that all masks are valid. Take SHA-256 of pixel-interleaved
RGB, grayscale bytes or big-endian complex64 samples. Compare the registered
image's transform separately. Both multi-image files have a blank first
image and a nonzero compressed second image. The checks compare each image
exactly.

For `U_1050A.NTF`, compare the 1,048,576 codes with Rasterio and decode the
same 3,224 bytes at offset 847 with libtiff in a Group 3 strip. These paths
can share libtiff. Check every code separately against the diagonal pattern.
Using zero-based indices, the value is 1 where `x + y >= 1024` and 0 elsewhere.
In the [16 by 8 control](../tests/helpers/nitf-c1.ts), each row starts with
zeros. The first one occurs at columns 4, 3, 4, 4, 9, 9, 10 and 9 in row order.

The synthetic RGB fixture uses two 16 by 16 blocks and the value
`64 * band + 2 * y + x` with zero-based indices. The three-image fixture
uses `(5 * x + 9 * y) % 256` in a 32 by 16 grayscale frame. Store it as raw
bytes, a quality 85 JPEG and a reversible JPEG 2000 codestream using Pillow.
The SAR fixture stores `i - 3.25` and `-i - 0.5` for each row-major index
in a 5 by 3 image. Rasterio verified each synthetic image.

The offline JPEG test uses a separate synthetic tile. NumPy 2.5.5 generated
`default_rng(37).integers(10, 246, size=(69, 84, 3), dtype="u1")`. Pillow 13.0.0
encoded it at quality 29 with subsampling 2. The test checks the SHA-256 of
Pillow's decoded RGB bytes. No external raster is bundled.

The three synthetic HFA fixtures use the [GDAL HFA driver](https://gdal.org/en/stable/drivers/raster/hfa.html)
through the same Rasterio installation. To recreate their sample values and layout,
write one band with 75 columns, 35 rows, `blocksize=32`, `compress="YES"` and
`from_origin(500000, 4900000, 2, 3)`. Use zero-based indices and compute
`v = (x // 8 + 2 * y) % 55`. Store `v` for uint8, `v - 20` for int32 and
`(v - 20) / 4` for float32. Set `nodata=7` only on the uint8 file.

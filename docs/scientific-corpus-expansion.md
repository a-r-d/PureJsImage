# Scientific corpus results

## 713 cases on 19 December 2026

[PureJsImage `3a1f7676`](https://github.com/PureJsImage/PureJsImage/tree/3a1f7676a4b061fa7e93e156246790685924bcf9)
passed 712 of 713 cases in [corpus `d175ac8`](https://github.com/PureJsImage/PureJsImage-corpus/tree/d175ac8f7e93a76d24ff4476be9a0125b7906672).
The artificial GSC grid remains unsupported. There were no failures, crashes,
timeouts or missing inputs. The [additional checks](verified-scientific-measurements.md#corpus-after-the-additional-checks)
cover 57 new regions and five optical windows on 21 logical datasets.

The [comparison of both builds and catalogs](verified-scientific-measurements.md#comparing-both-corpus-revisions)
also reran the original 701 cases at corpus `ed9956d`. Every record matched
after excluding elapsed time and peak RSS. Browse the [measurement cases](https://purejsimage.com/scientific/corpus/)
to check the inputs and operations behind each result.

## 701 cases on 18 December 2026

The offline comparison passed 700 of 701 cases. All 499 scientific datasets,
63 ordinary images and 15 expected rejections passed. Of 124 geospatial cases,
123 passed and one was unsupported. The artificial GSC grid lacks an
independent reference for registration. There were no failures, crashes,
timeouts or missing inputs.

This catalog included checks for [satellite analysis](geo-optical.md),
[positioning](geo-architecture.md#geotiff-rpc-metadata),
[climate grids](netcdf-cf.md) and [cloud arrays](geozarr-reader.md#replaying-the-cloud-checks).
A pass covers the declared measurements on the pinned inputs. It says nothing
about variants or measurements outside those checks.

The comparison can select a reader by ID. A separate detection check covers
397 tagged scientific cases that need no extra selection or processing. Both
the full registry and the browser candidate catalog select the expected
reader at default probe limits. The check runs in Node with local files.

## Original 682-case comparison

The [original corpus](https://github.com/PureJsImage/PureJsImage-corpus/tree/99a2387a031266f69f7416bb57d15d326d830fca)
contained 497 scientific datasets. All 497 passed their declared checks after the initial expansion.
The baseline is [19556d13](https://github.com/PureJsImage/PureJsImage/commit/19556d13d296281ac4c372d8892e64e6a9ed234c).
The [roadmap](scientific-roadmap-progress.md) tracks a separate set of 60 targets.

| Domain | Baseline passes | Passes after expansion | Unsupported |
| --- | ---: | ---: | ---: |
| Scientific | 421 | 497 | 0 |
| Geospatial | 39 | 106 | 1 |
| Ordinary images | 63 | 63 | 0 |
| Expected rejections | 15 | 15 | 0 |
| **Total** | **538** | **681** | **1** |

All runs had zero failures, crashes, timeouts and missing inputs. The scientific registry grew from
106 to 135 reader entries, including ordinary image adapters. The 29 new readers and two
extensions to existing readers account for all 76 scientific changes.

The first batch reached 614 passes. The [terrain grid readers](geo-terrain-grids.md)
added 12 passes across eight geospatial formats. The corpus checks selected regions.
A separate comparison against Rasterio covers all 37,170 cells in those 12 files.

The first [NetCDF adapters](netcdf-cf.md) added six passes. The three classic files use
named pixel indices and the three NetCDF-4 grids use regular dimension scales.
The latter include two different HDF5 chunk layouts and a weather grid with a
time coordinate. A local check with netCDF4 1.7.5.1.post1 compared all 810
classic samples and 1,200 NetCDF-4 samples in file order, including the selected
five-dimensional variable. The same samples and axis coordinates matched in
Chromium, Firefox and WebKit.

Two [NetCDF-4 subgroup grids](netcdf-cf.md#subgroup-coordinates) added two more passes.
netCDF4 and h5py agreed on all 330 temperatures, the fill masks and all 52
coordinate values. The reader keeps native row order and reports a conflicting
latitude label in the sibling group example.

The [legacy NetCDF-4 case](netcdf-cf.md#legacy-record-arrays) added one pass.
netCDF4 and h5py agree on two stored records, even though the unlimited
dimension scale is empty. The reader exposes 83 native pixel arrays.
The independent check covers all 1,154 values, their masks, the dimension
links and the default fill markers. Physical coordinates are unknown.

The [unregistered Zarr array](geozarr-reader.md#pixel-only-reads) added
one numeric pass. Rasterio and Zarr agree on the six signed samples and
two edge windows. The harness checks the raw map attributes separately
and rejects a fabricated map grid. Geographic registration remains unverified.

The [RPC-only GeoTIFF](geo-architecture.md#geotiff-rpc-metadata) added one
pass. Rasterio and tifffile agree on all 400 native byte values. The harness
checks the original 92 doubles by digest. The original case did not test
positioning. The 701-case catalog checks positioning separately.

The [IRIS CAPPI reader](geo-iris.md) added one pass. The corpus oracle checks
all 68,120 samples against Rasterio before applying Vaisala's missing-code rule.
Three windows cover missing cells and the weakest and strongest returns.

The [datum grids](geo-terrain-grids.md#read-datum-grid-values) added four passes
across GTX, BYN and both NTv2 byte orders. All 1,415 samples and mask values
matched Rasterio, including all four bands in the two NTv2 grids.

All six [RMF and five ERDAS IMAGINE files](geo-tiled-rasters.md) passed, including
raw and compressed tiles. A separate check compares all 570,049 RMF and 158,090
HFA samples and their validity with Rasterio in Node and three browser engines.

The four [BAG files](geo-tiled-rasters.md#bathymetric-attributed-grid) add four
base grids. All 7,780 samples and masks in nine bands matched Rasterio. A
separate h5py comparison checked the southern row first, the fill value of
each surface and the reversal needed for a north-first view.

Four [NITF 2.1 files](geo-tiled-rasters.md#national-imagery-transmission-format)
passed. The complete image checks compared 9,200 sample components, including
unscaled SAR I/Q pairs and the second image in each multi-image file.
The [NITF 2.0 C1 image](geo-tiled-rasters.md#nitf-20-bilevel-images) passed
four crops and a full image check. All 1,048,576 codes matched Rasterio,
libtiff and a separate calculation of the diagonal pattern. Both codes
are valid. No affine or CRS is available.

All three [PCIDSK files](geo-tiled-rasters.md#pcidsk) passed. The contiguous
and tiled images matched Rasterio for all 11,950 samples and masks, 12
windows and three affine transforms. Each real file has a single band.
Synthetic images cover selection and reordering of up to four bands.

All three [BSB charts](geo-tiled-rasters.md#bsb-nautical-charts) passed.
Rasterio supplied the 305,000 indices, masks and rendered colors, 12 windows
and seven projected control points. Two charts have approximate affine
grids. The third has only pixel coordinates.

Both [EHdr BIL grids](geo-terrain-grids.md#read-an-ehdr-raster) passed.
All 1,042 float32 values and validity masks matched Rasterio, including the
big-endian lower-left corner grid and the little-endian upper-left center
grid. The checks also compare each source read with the requested rows.

Both [ER Mapper grids](geo-terrain-grids.md#read-an-er-mapper-raster) passed.
The 300 signed samples and 1,080 big-endian float32 values matched Rasterio,
including all masks, 897 missing elevation cells and ten full or cropped reads.
The checks cover band order, source offsets, both transforms and cell centers.

Both [ERDAS LAN files](geo-tiled-rasters.md#erdas-lan) passed. Rasterio
confirmed all eight samples, validity masks, edge windows and center
coordinates. Another 56 generated rasters cover both header byte orders
and up to seven bands. All 4,928 values matched.

The [PCRaster map](geo-tiled-rasters.md#pcraster-local-drain-direction)
matched all 8,000 native bytes and validity marks. Every valid drainage
path leads to the same pit.

The [FARSITE landscape](geo-tiled-rasters.md#farsite-lcp) matched Rasterio
for all 19,176 signed samples and masks across eight themes. A separate
comparison covered 500 windows in this file and four GDAL-generated layouts,
including signed extremes and changes in band order.

The [Northwood GRC grid](geo-tiled-rasters.md#northwood-grc) matched GDAL
for all 47,965 class codes and masks, all four palette entries and labels,
and the transform derived from the outer cell centers.

The [Northwood GRD grid](geo-tiled-rasters.md#northwood-grd) matched all
2,961 measurements and masks, including 381 missing cells. The stored
codes, RGB display bands and WGS 84 UTM zone 12S registration also matched.
Across 93 generated ramps all 6,094,848 float32 values matched GDAL.
At exact rounding ties, 256 of 18,284,544 RGB channel values differed by one.

The [USGS DEM](geo-terrain-grids.md#read-a-usgs-dem) matched GDAL for
2,048 signed elevations in metres, 1,024 missing points and the NAD27
UTM zone 11N point transform. Six windows include the full grid, both
corners and a crop across a 64-column read boundary.

Both [complex GeoTIFFs](geo-architecture.md#complex-geotiff-samples) matched
Rasterio across 800 pixels, including the validity masks, area registration
and EPSG:26711 coordinates. Eight generated files check nonzero imaginary
values, both byte orders and reads spanning multiple strips.

## What was measured

Each of the 76 cases has one independent reference selection. The corpus records
42 from RosettaSciIO, 21 from SurfaceTopography, six from FabIO, two each from
netCDF4 and NumPy, and one each from pydicom, ecCodes and h5py. See the
[measurement recipes](https://github.com/PureJsImage/PureJsImage-corpus/blob/99a2387a031266f69f7416bb57d15d326d830fca/docs/ORACLES.md).
The harness checks axes and sample values for a region or series. It also requires a
full decode for 70 cases. The two FIT2D arrays, FIT2D mask, GE detector, KCD and MPA
cases require a region read only. A full decode checks that all samples can be read.
Independent value comparisons apply to the selected samples.

| Files newly passing | Case count | What to expect |
| --- | ---: | --- |
| Jobin Yvon (9), TriVista (9), SPX (2), ELID (5) | 25 | Spectra with explicit coordinates or linear energy calibration. LabSpec coordinates and intensities reverse together for descending spectra. |
| SEMPER (9), TVIPS (2), Hamamatsu IMG (5), Panta Rhei (2), ARINA (1) | 19 | Numeric arrays and camera frames. Panta Rhei reads the numeric NPY member and skips object metadata. ARINA requires the caller to provide the companion. |
| FIT2D (2), mask (1), GE (1), KCD (1), MPA (1) | 6 | FIT2D uses the declared byte order. KCD adds all readouts into signed 32-bit counts. |
| AL3D (1), BCRF (1), DATX (2), FRT (2), LEXT (2), MDT (1), MI (1), OPD (2), OPDx (2), PLU (1), PLU-X (1), SDF (2), VK (3) | 21 | Height maps and a line profile. Check the component units before combining heights. DATX returns stored doubles including invalid-value sentinels. LEXT uses pixel indices laterally and micrometres for height. |
| MINC1 (2), MINC2 (1), DICOM (1) | 4 | MINC1 exposes stored unsigned bytes. MINC2 can read dimension order from a dense HDF5 attribute index. The DICOM case exposes palette indices without applying a color table. |
| GRIB1 (1) | 1 | First simply packed latitude/longitude field. Inline bitmap gaps use the ecCodes default missing value of 9999. |

The ARINA file contains only zero counts. Its master supplies a trigger count but no
scan dimensions. The reader follows the RosettaSciIO square scan convention, with Y
varying fastest. The [offline tests](../tests/scientific-instrument-arrays.test.ts)
use distinct counts in each frame to check both scan order and detector orientation.
The [height tests](../tests/scientific-height-fields.test.ts) include asymmetric grids,
reversed rows, unit conversion and truncated payloads.

## Browser verification

For this change, a local Playwright replay opened each of the 76 original inputs as
a browser File, passed the name and first 2,048 bytes to the candidate loader, then
opened the selection through the registry. The corpus comparator checked the returned
descriptor and canonical block bytes. Chromium, Firefox and WebKit each selected the
intended reader and matched all 76 reference regions. These measurements cover the
selected regions only. The replay used a local cache outside the fast test suite.

The [browser regression tests](../browser-tests/scientific-instruments.pw.ts) exercise
file selection in the explorer with five synthetic inputs. The
[benchmark cases](../benchmark/scientific-readers/instrument-cases.ts) exercise each
new reader on small files. Use them to check correctness. Larger representative files
are needed for performance comparisons.

## Bundle sizes

During the first batch the minified scientific all-readers entry grew from 1,831,898 to 1,878,899 bytes. Its gzip
size grew from 573,833 to 591,428 bytes. The core and base scientific entries stayed
at 28,520 and 253,653 minified bytes. Import individual readers to load only the
formats an application needs. The [package measurements](../benchmark/generated/package-metrics.json)
include individual entry sizes and ceilings. The NetCDF changes added 158,731 minified bytes
to the combined geo entry, 131 to the scientific NetCDF-4 reader and 133 to the combined
scientific entry. Most of the geo increase comes from including the shared HDF5 reader.
The datum grid batch added 4,409 minified bytes to the combined geo entry and
168 bytes to the base geo entry. RMF added 10,202 minified bytes and HFA
added 6,952 to the combined geo entry. BAG added 7,303 bytes to that entry.
NITF added another 8,505 bytes. PCIDSK added 8,080 minified bytes and
2,961 gzip bytes to the combined geo entry. The other measured entry
points stayed the same in the PCIDSK batch. BSB added 8,075 minified bytes
and 3,352 gzip bytes to the combined geo entry. EHdr added 5,465 minified
bytes and 1,522 gzip bytes to that entry. ER Mapper added 7,664 minified
bytes and 2,561 gzip bytes to the combined geo entry. ERDAS LAN added 3,462
minified bytes and 999 gzip bytes to that entry. The shared row reader
added 576 minified bytes and 262 gzip bytes to the ER Mapper import.
PCRaster added 1,738 minified bytes and 546 gzip bytes to the combined geo entry.
FARSITE LCP added 2,039 minified bytes and 761 gzip bytes to that entry.
Northwood GRC added 2,518 minified bytes and 849 gzip bytes.
Northwood GRD added 4,717 minified bytes and 1,481 gzip bytes.
USGS DEM added 5,849 minified bytes and 1,761 gzip bytes to the combined geo entry.
Complex TIFF added 742 minified bytes and 347 gzip bytes to the combined
geo entry, 744 and 331 to the scientific TIFF reader, and 765 and 340
to the combined scientific entry. The TIFF codec grew by 573 minified
bytes and 234 gzip bytes. The base geo and scientific entries stayed the same.
NetCDF-4 subgroup support added 3,746 minified bytes and 1,311 gzip bytes to the
geo NetCDF-4 reader and 3,730 and 1,301 to the combined geo entry. Shared HDF5
attribute handling added 747 minified bytes and 304 gzip bytes to the combined
scientific entry. The scientific NetCDF-4 reader grew by 764 and 320 bytes.
IRIS added 5,004 minified bytes and 1,570 gzip bytes to the combined geo entry.
Importing the IRIS reader alone costs 92,818 minified bytes or 26,385 gzip bytes.
Legacy record support added 4,062 minified bytes and 1,276 gzip bytes to the
geo NetCDF-4 reader and 4,071 minified bytes and 1,322 gzip bytes to the
combined geo entry. Other measured entries were unchanged.
The Zarr pixel option added 2,489 minified bytes and 821 gzip bytes to the
GeoZarr reader and 2,484 minified bytes and 698 gzip bytes to the combined
geo entry. Other measured entries were unchanged.

RPC metadata added 832 minified bytes and 304 gzip bytes to the GeoTIFF
reader and 815 minified bytes and 333 gzip bytes to all geo readers.
The scientific TIFF, Sentinel-1 and combined scientific reader entries
grew by 739, 736 and 742 minified bytes respectively. Their gzip increases
were 268, 243 and 263 bytes. Other measured entries were unchanged.

Sharing the fax decoder added 10,163 minified bytes and 3,040 gzip bytes
to the NITF reader. The combined geo entry grew by 2,904 and 757 bytes,
the combined scientific entry by 391 and 99, and the TIFF codec by 387
and 133. The full codec entry grew by 394 minified bytes and one gzip byte.
Individual scientific TIFF readers grew by 364 to 387 minified bytes.

## Limits and next checks

Consult the [capability manifest](../capabilities/manifest.json) for individual profiles.
Small single-file instrument readers that use the shared array parser buffer up to
32 MiB of input and accept up to 8,388,608 array samples. Compressed members have
separate decoded limits. MINC1 and DATX support selected reads from the source.
The [remaining GSC grid](geo-terrain-grids.md#remaining-work) needs an
independent reference with known registration.

For stronger coverage, add a nonzero ARINA acquisition with explicit scan geometry,
compare LEXT invalid-pixel masks and corrected distances, and test MINC1 intensity
scaling separately from stored voxels. DICOM color rendering needs its own palette
lookup tests. These readers are for research use.

## Reproduce

For the 713-case comparison, follow the [offline commands](verified-scientific-measurements.md#first-full-comparison)
with the [pinned revisions](verified-scientific-measurements.md#comparing-both-corpus-revisions).

For the 18 December comparison use corpus revision
[`cf9af4d3e041e9c7206f74d63facf34d0a810d9e`](https://github.com/PureJsImage/PureJsImage-corpus/tree/cf9af4d3e041e9c7206f74d63facf34d0a810d9e).
Its `generated/cases.jsonl` has 701 cases and SHA-256
`53ff19ff6d03a9c3bc780f0e450e97bac1b952c18a39c5545282798a689b6965`.

The original 682-case comparison used corpus revision
[`f1a89f52b33cc83a04aaefe6f0aa9ece7279c028`](https://github.com/PureJsImage/PureJsImage-corpus/tree/f1a89f52b33cc83a04aaefe6f0aa9ece7279c028)
after the initial expansion. Its catalog SHA-256 was
`968a438f30f30b649121077d927e9c4319fa365ec17bb8169948ee22400495a9`.
The RPC case retains the pinned input and original selection at (6, 7).
Its additional checks cover the lower right corner, the full image and tag 50844.
The Zarr fixture retains both original object hashes. Its numeric checks
use `pixelSpaceOnly`, with the original CRS string and transform numbers
recorded as unverified claims.
The historical ID `geo/netcdf/netcdf4-grouped` now checks seven selections
in pixel space. It retains the four original `br2` samples and adds checks
for repeated dimensions and second-record values.
The revision selects the pixel-space API for the three classic NetCDF files
and checks index axes and the time vector. Input hashes, selections and sample
expectations are unchanged. The earlier corpus requests a map grid for those
three files, which do not supply one. Revision `cf9af4d` also checks four
datum grids at the first node from Rasterio.
The header coordinates independently confirm these positions. The GTX mask
check now compares the original no-data metadata and the stored float32 marker
separately. Four unregistered RMF maps and one HFA thematic layer use native
pixel arrays with scalar no-data and mask checks.
Four NITF files use pixel arrays. The C1 image retains its original all-zero
crop and adds mixed codes, edge windows and a full-plane digest.
For each two-image file, Rasterio supplies
a separate selection for the compressed image in addition to the original
blank first image. The BSB case `rgbsmall_index.kap` selects the palette
array in pixel space and retains its original Rasterio sample window.
The Northwood GRD case keeps the red display window and adds two band 4
windows with the float32 measurements and masks.
Revision 3 of `cint16.tif` and `cfloat32.tif` requests both components.
Rasterio reads both as complex64. The oracle restores the signed int16
type for `cint16.tif` after checking every value. The original 5 by 3
windows, values, affine transforms and file hashes are unchanged.

Use adjacent checkouts of PureJsImage and the corpus. Build the library and install
the corpus development dependencies with `npm ci`. Follow the instructions in the
matching corpus checkout's README to populate its verified cache before running
offline. Allow about 12.3 GB for downloads plus space for materialized cases.
The library's fast tests run without these downloads.

```sh
# From PureJsImage
npm run build
cd ../PureJsImage-corpus
npm run report:purejsimage -- --library ../PureJsImage --offline --jobs 4 --output /tmp/purejsimage-corpus
cd ../PureJsImage
node scripts/check-scientific-detection.ts ../PureJsImage-corpus
```

The SHA-256 of `generated/cases.jsonl` for the original baseline was
`70a9cc29af320bf1371678c01166c8288e90dcb5626469e462cd3f0f4ebdbb58`.

The JSON report records the executed build digest, implementation, operations and verdict
for each case. Compare cases by ID. A future corpus revision can add files or change
requirements.

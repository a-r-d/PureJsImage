# Scientific imaging roadmap progress

This is a record of checks on the [60 proposed targets](purejsimage-scientific-roadmap.md).
Of those, 59 have an initial implementation and a check against external data.
Some rows extend one reader or use an existing container. The registry also
includes earlier work and ordinary image readers.

For the exact supported profiles, see the [capability manifest](../capabilities/manifest.json).
Each implemented target links to a local regression test. The reference column links to
the measurements used to check a particular file. The tests and measurements
can cover different cases. A passing crop does not validate every axis,
acquisition mode or calibration a producer can write.

The [18 December 2026 comparison](scientific-corpus-expansion.md#701-cases-on-18-december-2026)
included 499 scientific datasets in a 701-case catalog. On 19 December 2026,
[the expanded comparison](verified-scientific-measurements.md#comparing-both-corpus-revisions)
passed 712 of 713 cases with library `3a1f7676` and corpus `d175ac8`.
The artificial GSC grid remains unsupported.

The [measurement checks](verified-scientific-measurements.md) cover
spectral windows, compressed chunk reuse, reproducible jobs and calibrated
OME-Zarr output. The [corpus comparison](verified-scientific-measurements.md#corpus-after-the-additional-checks)
counts 57 new regions and five optical windows on 21 logical datasets.

## Additional geographic checks

The following tests extend the original targets. The original benchmark
table retains its own pinned selections.

- [Compressed maps](tiff-cog-compatibility.md#grayscale-compressed-maps) check
  Zstandard, LERC with Zstandard, reversible JPEG 2000 and Modular JPEG XL.
- [Large remote windows](geo-terrain-grids.md#large-remote-windows) check
  selective HTTP transfers, cancellation and retry for six readers.
- [Sentinel-1 stripmap SLC](scientific-reader-registry.md) adds signed complex
  samples to target 40. The Rosamond IW2 VV pair adds a real burst subset
  with a complex float32 TIFF. The external reference in the table remains GRD.
- [Sentinel-2 and Landsat](geo-optical.md) check the June 25, 2024 Bay Area
  acquisitions. T10SEG uses 15-bit JP2 with one part per tile. Split parts
  have a separate OpenJPEG control. Landsat 9 path 044 row 034 adds point
  registration, thermal measurements and quality flags. The corpus checks
  24 Sentinel-2 layers and 19 Landsat layers, including classification,
  cloud and snow probabilities, temperature uncertainty and aerosol quality.
  [Satellite analysis](geo-optical.md#analyze-a-satellite-window) checks calibrated
  NDVI and NDWI, true and false color, cloud screening and Landsat surface
  temperature against independent arrays and display pixels.
  [Earth Search STAC items](satellite-archives.md#calculate-ndvi-or-a-cloud-mask-from-a-stac-item)
  feed the same analysis from band COGs over HTTP range requests.
  A real split-part Sentinel-2 granule remains open.
- [Sentinel-1 IW SLC](scientific-reader-registry.md) checks six original
  measurements across IW1 to IW3, VV and VH, from the 2021-06-01 05:16:39
  UTC S1A acquisition over Germany. Rasterio and NumPy verified 48 seam
  windows for I/Q, validity, row selection and three calibrated powers.
  This range check is separate from the offline corpus.
- [Positioning](geo-architecture.md#geotiff-rpc-metadata) covers RPC and ground
  control point transforms and windows that cross the antimeridian.
- [NetCDF and CF grids](netcdf-cf.md) include CDF-5 records and curvilinear
  coordinate planes. GRIB2 checks cover missing cells and spatial differencing.
- [Cloud GeoZarr checks](geozarr-reader.md#replaying-the-cloud-checks) compare
  selected Sentinel-2 pyramid levels and ERA5 weather windows with independent
  measurements.

## Reproduce the measurements

Use Node 24 and the [fixture instructions](../tests/fixtures/scientific-containers/README.md#scientific-roadmap-checks).
The two scripts use local copies and check file hashes. The initial set uses a
flat directory of six inputs. The second set uses the subdirectories shown
by `--list`. The reference names are also filters for the second script.

```sh
node benchmark/scientific-readers/verify-roadmap.ts /path/to/initial
node benchmark/scientific-readers/verify-references.ts --list
node benchmark/scientific-readers/verify-references.ts /path/to/corpus scn mirax
node benchmark/scientific-readers/verify-references.ts /path/to/corpus
node benchmark/scientific-readers/verify-references.ts --browser /path/to/corpus
```

Node and Chromium each matched 96 selections on 119 files and compared
1,487,229 samples in the second set. The counts include companions. Some inputs are public test arrays,
some are observations and some need an extracted archive or a reconstructed
header. The initial EMPAD test supplies the dimensions in synthetic XML.
Only small synthetic fixtures ship with these tests. Check the source terms
before redistributing an observation.

## Browser checks on large files

These measurements come from local files in one Chromium run with **All
package readers**. The first column of numbers is the size of the selected
files together. The next two columns count bytes returned by completed file
reads, including repeated reads and companions. The final count includes
the first render and a level-zero preview of the crop in the reference script.
It excludes the later NPY download. A small crop can still touch several
compressed tiles. Scalar previews may read them once to measure the range
and again to render it.

| Input | Selected | First preview | Through crop | Crop origin | Export compared with reference |
| --- | ---: | ---: | ---: | --- | --- |
| CMU-1-Saved-1_16 MRXS and folder | 5.42 MiB | 212.2 KiB | 256.1 KiB | 4651, 9842 | 5 × 3 RGBA, maximum difference 2 |
| Sentinel-1 GRD HH in grdm.SAFE | 67.71 MiB | 7.40 MiB | 26.89 MiB | 5119, 1023 | 3 × 2 uint16, exact |
| Ventana-1.bif | 216.84 MiB | 4.54 MiB | 6.66 MiB | 12226, 10239 | 4 × 2 RGB, maximum difference 1 |
| Leica-1.scn | 278.29 MiB | 1.50 MiB | 1.88 MiB | 17919, 18943 | 3 × 2 RGB, maximum difference 2 |

To repeat a row, open the file or parent folder, leave the initial range
settings in place and note **File reads through this view**. Expand **Preview
or export a numeric crop**, select level zero and enter the origin and size
above. Choose **Preview crop**. Use **Prepare crop** to compare the NPY
values with the reference. The three slide crops allow a difference of two
per color channel for JPEG rounding. The initial MRXS view can be transparent
if the scan starts far from the origin.

The [Viv example](../benchmark/README.md#view-a-local-czi-or-nd2-file-with-viv)
measures a separate path through a virtual NGFF store. These single runs
used local Chromium. Warm pan times cover a return to center after a 32-pixel
shift. Tile cache measurements exclude decoder buffers, GPU textures and
the rest of the browser. Cancelling during the first render interrupted two
reads in each of two separate trials.

| File and SHA-256 | First loaded view | Peak decoded tile cache | Warm pan |
| --- | ---: | ---: | ---: |
| [OverViewScan.czi](https://media.githubusercontent.com/media/bioio-devs/bioio-czi/ba0d855007db063b5a2753ff8386878cd45d9bdc/bioio_czi/tests/resources/OverViewScan.czi) · `bff62579396bce3e702abb58aa59c68112ecc970136a4406d548c80d3102143f` | 1,682,764 bytes | 1,179,648 bytes | 2.8 ms |
| [Experiment_0001.nd2](https://downloads.openmicroscopy.org/images/ND2/zenodo-17186598/Experiment_0001.nd2) · `cdba1aa1625a9a93cd0ee00628400ef049a7034f90cd6a33161e502846e099aa` | 663,418 bytes | 589,824 bytes | 2.9 ms |

## Checks by target

The last column gives the number of bytes read per selection in the
`--browser` run. Ranges show the smallest and largest totals across the
listed reference cases. Each selection starts with a fresh reader and
includes opening the dataset. Input hashing, automatic detection and
display rendering are separate. A dash means this run did not measure that
row. For example, both the SDT and PTU checks produce eight samples, but
PTU reads the time-tagged events to reconstruct a measurement that SDT
already stores as a histogram.

### Chemical imaging and spectroscopy

| # | Target and regression test | Check | Reference | Chromium bytes |
| --- | --- | --- | --- | ---: |
| 01 | [Renishaw WiRE WDF](../tests/scientific-wdf.test.ts) | Check an X-fast map, a Y-fast map and Raman shifts across a complete acquisition. | [Initial set](../benchmark/scientific-readers/verify-roadmap.ts) | - |
| 02 | [imzML + IBD](../tests/scientific-imzml.test.ts) | Compare continuous image planes with a processed spectrum summed over a mass window. | [imzml](../benchmark/scientific-readers/references/signals.ts) | 57,618–31,299,679 |
| 03 | [Nanonis 3DS](../tests/scientific-nanonis-3ds.test.ts) | Read a bias sweep in descending order and sum selected channels on a grid. | [nanonis-3ds](../benchmark/scientific-readers/references/detectors.ts) | 302,496 |
| 04 | [Bruker BCF](../tests/scientific-bcf.test.ts) | Compare a spatial energy window with the separately stored XML total. | [Initial set](../benchmark/scientific-readers/verify-roadmap.ts) | - |
| 05 | [FEI/Thermo Velox EMD](../tests/velox-emd-reader.test.ts) | Read two sparse SpectrumStream detectors without combining their counts. | [velox-stream](../benchmark/scientific-readers/references/signals.ts) | 1,702,656–1,706,752 |

### Surface measurements

| # | Target and regression test | Check | Reference | Chromium bytes |
| --- | --- | --- | --- | ---: |
| 06 | [Bruker NanoScope images](../tests/scientific-nanoscope.test.ts) | Distinguish trace and retrace counts. Check calibrated height separately on supported layouts. | [nanoscope](../benchmark/scientific-readers/references/surfaces.ts) | 41,228–81,240 |
| 07 | [Gwyddion GWY](../tests/scientific-gwy.test.ts) | Match a saved field and its mask, including offsets and SI units. | [gwy](../benchmark/scientific-readers/references/surfaces.ts) | 1,694–3,160 |
| 08 | [Nanosurf NID](../tests/scientific-nid.test.ts) | Check both scan directions against a feature away from the center. | [nid](../benchmark/scientific-readers/references/metrology.ts) | 31,768 |
| 09 | [JPK image TIFF](../tests/scientific-jpk.test.ts) | Compare stored counts with values after the channel scaling chain. | [jpk](../benchmark/scientific-readers/references/metrology.ts) | 24,072 |
| 10 | [Zygo MetroPro DAT](../tests/scientific-metropro.test.ts) | Separate intensity, phase and height. Exclude the reserved invalid code. | [metropro](../benchmark/scientific-readers/references/metrology.ts) | 846–858 |

### Time-resolved measurements and cameras

| # | Target and regression test | Check | Reference | Chromium bytes |
| --- | --- | --- | --- | ---: |
| 11 | [PicoQuant PTU](../tests/scientific-ptu.test.ts) | Reconstruct one complete forward PicoHarp 300 T3 frame and select a delay gate. | [ptu](../benchmark/scientific-readers/references/signals.ts) | 59,943,628 |
| 12 | [Becker & Hickl SDT](../tests/scientific-sdt.test.ts) | Sum a time window over an SPC-730 decay histogram. | [sdt](../benchmark/scientific-readers/references/signals.ts) | 3,589 |
| 13 | [Prophesee EVT3](../tests/scientific-evt3.test.ts) | Count ON and OFF events across a timestamp rollover. | [evt3](../benchmark/scientific-readers/references/events.ts) | 9,641,882–18,743,090 |
| 14 | [Princeton Instruments SPE 3](../tests/scientific-spe.test.ts) | Select the second region of interest and a later frame by XML offsets. | [spe](../benchmark/scientific-readers/references/detectors.ts) | 40,925–57,471 |
| 15 | [Andor SIF](../tests/scientific-sif.test.ts) | Read a float32 camera sequence and preserve its acquisition metadata. | [sif](../benchmark/scientific-readers/references/detectors.ts) | 4,124–4,148 |

### Electron imaging and diffraction

| # | Target and regression test | Check | Reference | Chromium bytes |
| --- | --- | --- | --- | ---: |
| 16 | Direct Electron DE5 | Deferred pending a camera-produced file. See [scan order](#why-de5-is-open). | None | - |
| 17 | [EMPAD XML + RAW](../tests/scientific-empad.test.ts) | Compare a rectangular virtual detector sum with NumPy after dropping two footer rows. | [Initial set](../benchmark/scientific-readers/verify-roadmap.ts) | - |
| 18 | [Oxford H5OINA](../tests/scientific-h5oina.test.ts) | Match processed patterns to positions on a rectangular EBSD scan. | [h5oina](../benchmark/scientific-readers/references/hdf5.ts) | 589,344 |
| 19 | [Oxford EBSP](../tests/scientific-ebsp.test.ts) | Read version 2 patterns in offset-table order with a missing slot. | [ebsp](../benchmark/scientific-readers/references/hdf5.ts) | 4,425 |
| 20 | [Cryo-EM EER](../tests/scientific-eer.test.ts) | Count electrons by group and confirm subpixel placement for compression 65001. | [eer](../benchmark/scientific-readers/references/electron.ts) | 771,244–12,574,476 |

### X-ray detectors

| # | Target and regression test | Check | Reference | Chromium bytes |
| --- | --- | --- | --- | ---: |
| 21 | [EIGER NXmx](../tests/scientific-eiger.test.ts) | Follow a master file into the second data file and check a later frame. | [eiger](../benchmark/scientific-readers/references/hdf5.ts) | 2,413,548 |
| 22 | [ESRF EDF](../tests/scientific-edf.test.ts) | Read a final frame with different dimensions and byte order. | [edf](../benchmark/scientific-readers/references/detectors.ts) | 16,800 |
| 23 | [ADSC SMV](../tests/scientific-smv.test.ts) | Check unsigned 16-bit values and retain the original detector geometry units. | [smv](../benchmark/scientific-readers/references/detectors.ts) | 524 |
| 24 | [MAR345](../tests/scientific-mar345.test.ts) | Recover packed intensities and high values in CCP4 PCK v1 data. | [mar345](../benchmark/scientific-readers/references/diffraction.ts) | 137,264–4,067,488 |
| 25 | [Bruker SFRM](../tests/scientific-sfrm.test.ts) | Restore the baseline and overflow values in FORMAT 100 VERSION 18. | [sfrm](../benchmark/scientific-readers/references/diffraction.ts) | 532,160 |

### Microscopy acquisition

| # | Target and regression test | Check | Reference | Chromium bytes |
| --- | --- | --- | --- | ---: |
| 26 | [Zeiss LSM](../tests/scientific-lsm.test.ts) | Skip thumbnails and select a channel, depth and time in a classic TIFF. | [lsm](../benchmark/scientific-readers/references/microscopy.ts) | 874–4,725 |
| 27 | [Micro-Manager multipage TIFF](../tests/scientific-micro-manager.test.ts) | Use acquisition indices to choose a position and distinguish a missing plane. | [micro-manager](../benchmark/scientific-readers/references/slides.ts) | 17,723 |
| 28 | [ScanImage TIFF](../tests/scientific-scanimage.test.ts) | Check frame order and channel order for a single scan region. | [scanimage](../benchmark/scientific-readers/references/microscopy.ts) | 115,289 |
| 29 | [Olympus OIR](../tests/scientific-oir.test.ts) | Compare shuffled channel fragments with an independent OME-TIFF export. | [oir](../benchmark/scientific-readers/references/crystals.ts) | 168,444–906,317 |
| 30 | [DeltaVision DV](../tests/scientific-dv.test.ts) | Check section ordering, wavelength and depth in classic DeltaVision data. | [dv](../benchmark/scientific-readers/references/slides.ts) | 13,836–31,768 |

### Whole slides

| # | Target and regression test | Check | Reference | Chromium bytes |
| --- | --- | --- | --- | ---: |
| 31 | [Leica SCN](../tests/scientific-scn.test.ts) | Follow XML to each region and pyramid. Check a crop across four tiles. | [scn](../benchmark/scientific-readers/references/slides.ts) | 179,726–393,834 |
| 32 | [Philips TIFF](../tests/scientific-philips-tiff.test.ts) | Check the visible image boundary and alpha of an absent tile. | [philips-tiff](../benchmark/scientific-readers/references/slides.ts) | 24,278–628,176 |
| 33 | [Ventana BIF](../tests/scientific-ventana.test.ts) | Cross a DP 200 overlap and a tile row. Check the result against libtiff. | [ventana](../benchmark/scientific-readers/references/ventana.ts) | 151,835–2,364,360 |
| 34 | [MIRAX MRXS](../tests/scientific-mirax.test.ts) | Compare a level-zero seam and transparent gaps with OpenSlide. | [mirax](../benchmark/scientific-readers/references/mirax.ts) | 218,305–482,188 |
| 35 | [DICOM WSI](../tests/scientific-dicom-wsi.test.ts) | Assemble the total matrix for a focal plane and optical path in a TILED_FULL instance. | [dicom-wsi](../benchmark/scientific-readers/references/imaging.ts) | 11,428–141,428 |

### Planetary and satellite data

| # | Target and regression test | Check | Reference | Chromium bytes |
| --- | --- | --- | --- | ---: |
| 36 | [NASA PDS4](../tests/scientific-pds4.test.ts) | Resolve a detached image array and select a band with a special value. | [pds4](../benchmark/scientific-readers/references/imaging.ts) | 71,101 |
| 37 | [NASA PDS3](../tests/scientific-pds3.test.ts) | Resolve attached and detached labels with byte and record pointers. | [pds3](../benchmark/scientific-readers/references/planetary.ts) | 3,620–5,119 |
| 38 | [USGS ISIS3](../tests/scientific-isis3.test.ts) | Compare tile boundaries and special pixels in attached and detached cubes. | [isis3](../benchmark/scientific-readers/references/planetary.ts) | 1,926–4,112 |
| 39 | [VICAR](../tests/scientific-vicar.test.ts) | Check a multiband image with binary headers and line prefixes. | [vicar](../benchmark/scientific-readers/references/planetary.ts) | 536–17,996 |
| 40 | [Sentinel-1 SAFE](../tests/scientific-sentinel1.test.ts) | Compare both polarizations of a GRD measurement across four TIFF tiles. | [sentinel1](../benchmark/scientific-readers/references/satellite.ts) | 8,312,867–11,772,735 |

### Weather, geophysics and thermal measurements

| # | Target and regression test | Check | Reference | Chromium bytes |
| --- | --- | --- | --- | ---: |
| 41 | [GRIB2](../tests/scientific-grib2.test.ts) | Check alternating scans, simple packing, first and second order spatial differencing, single statistical intervals and missing cells. | [grib2](../benchmark/scientific-readers/references/weather.ts) | 211–1,179 |
| 42 | [NEXRAD Level II](../tests/scientific-nexrad-level2.test.ts) | Read the first complete reflectivity sweep. Separate missing and range-folded gates. | [nexrad](../benchmark/scientific-readers/references/weather.ts) | 1,127,437 |
| 43 | [ODIM_H5 radar](../tests/scientific-odim-h5.test.ts) | Preserve raw ray order and distinguish undetected gates from missing samples. | [odim-h5](../benchmark/scientific-readers/references/hdf5.ts) | 1,299,785 |
| 44 | [SEG-Y](../tests/scientific-segy.test.ts) | Compare fixed-length traces and map sample, inline and crossline indices. | [segy](../benchmark/scientific-readers/references/imaging.ts) | 6,424–99,772 |
| 45 | [FLIR radiometric JPEG](../tests/scientific-flir.test.ts) | Read raw thermal counts and display the visible image separately. | [flir](../benchmark/scientific-readers/references/imaging.ts) | 71,208 |

### Research volumes

| # | Target and regression test | Check | Reference | Chromium bytes |
| --- | --- | --- | --- | ---: |
| 46 | [FreeSurfer MGH / MGZ](../tests/scientific-mgh.test.ts) | Check the voxel-to-RAS matrix on a volume. Account for whole-stream MGZ inflation. | [mgh](../benchmark/scientific-readers/references/imaging.ts) | 1,471,689 |
| 47 | [AFNI HEAD + BRIK](../tests/scientific-afni.test.ts) | Select a labeled sub-brick and apply its own scale. | [afni](../benchmark/scientific-readers/references/imaging.ts) | 1,935–179,723 |
| 48 | [MINC2](../tests/scientific-minc2.test.ts) | Compare full-resolution slice scaling and direction cosines. | [minc2](../benchmark/scientific-readers/references/hdf5.ts) | 28,454 |
| 49 | [Philips PAR + REC](../tests/scientific-par-rec.test.ts) | Resolve slice, echo and dynamic indices from header rows in V4 to V4.2 data. | [par-rec](../benchmark/scientific-readers/references/imaging.ts) | 13,380 |
| 50 | [DICOM series](../tests/scientific-dicom-series.test.ts) | Sort explicit CT and MR instances by patient position and read an orthogonal crop. | [dicom-series](../benchmark/scientific-readers/references/series.ts) | 6,654–531,034 |

### Arrays and interchange

| # | Target and regression test | Check | Reference | Chromium bytes |
| --- | --- | --- | --- | ---: |
| 51 | [N5](../tests/scientific-n5.test.ts) | Check first-axis-fastest layout, partial edge blocks and absent blocks. | [n5](../benchmark/scientific-readers/references/stores.ts) | 100–396 |
| 52 | [Neuroglancer precomputed](../tests/scientific-neuroglancer.test.ts) | Read an unsharded raw scale with signed offsets and a clipped edge. | [neuroglancer](../benchmark/scientific-readers/references/stores.ts) | 477–610 |
| 53 | [MATLAB Level 5](../tests/scientific-mat5.test.ts) | Check dense numeric arrays with MATLAB column order. | [mat5](../benchmark/scientific-readers/references/microscopy.ts) | 290 |
| 54 | [VTK XML ImageData](../tests/scientific-vti.test.ts) | Distinguish cell centers from points in a compressed single-piece grid. | [vti](../benchmark/scientific-readers/references/microscopy.ts) | 13,783–380,427 |
| 55 | [Zarr](../tests/scientific-zarr.test.ts) | Choose axes for a v3 array and read a gzip v2 array in Fortran order. | [zarr](../benchmark/scientific-readers/references/stores.ts) | 740–2,474 |

### Computational chemistry and material fields

| # | Target and regression test | Check | Reference | Chromium bytes |
| --- | --- | --- | --- | ---: |
| 56 | [Gaussian Cube](../tests/scientific-gaussian-cube.test.ts) | Match atom positions and a sample in a skewed scalar lattice. | [Initial set](../benchmark/scientific-readers/verify-roadmap.ts) | - |
| 57 | [VASP CHGCAR](../tests/scientific-fields.test.ts) | Preserve the primary charge grid and its lattice conversion factor. | [chgcar](../benchmark/scientific-readers/references/fields.ts) | 596,890 |
| 58 | [XCrySDen XSF](../tests/scientific-fields.test.ts) | Check a named 3D grid with repeated endpoints. | [xsf](../benchmark/scientific-readers/references/fields.ts) | 13,652,185 |
| 59 | [OpenDX](../tests/scientific-fields.test.ts) | Check a point grid with skewed delta vectors and Z varying fastest. | [opendx](../benchmark/scientific-readers/references/fields.ts) | 3,372,351 |
| 60 | [DSN6 / BRIX](../tests/scientific-dsn6.test.ts) | Read an edge block in both encodings and compare scaled density. | [dsn6](../benchmark/scientific-readers/references/crystals.ts) | 2,560 |

## Why DE5 is open

The vendor describes scan-first storage and column-shaped coordinate arrays
in [SpyDE 162](https://github.com/directelectron/spyde/pull/162) and
[SpyDE 164](https://github.com/directelectron/spyde/pull/164). A generic
NCEM transpose could exchange navigation axes with detector axes. The
available examples we found were synthetic or converted to other formats.
Before advertising DE5, compare an original camera file with an independent
reader at asymmetric scan positions. Check the direction and scale of each
axis and verify the detector pattern values.

## Further checks

- Test a second acquisition mode for the single-profile readers. Check a
  traceable height standard for surface data and additional nonuniform
  scans for virtual detectors.
- Measure actual browser reads on more of the original inputs. Keep a
  failed comparison visible when a producer variant falls outside a profile.
- Expand the viewer checks beyond one regular scalar resolution. Preserve
  irregular coordinates and spatial transforms in the original dataset.
- Keep ambiguous raw layouts explicit. A reviewable local layout editor and
  a CI report that separates detection, calibration and writing remain open.

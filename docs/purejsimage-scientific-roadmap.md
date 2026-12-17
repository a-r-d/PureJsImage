# PureJsImage | A browser library for scientific images across disciplines

Engineering roadmap · 17 December 2026 · [PR #97](https://github.com/PureJsImage/PureJsImage/pull/97) at [a702435](https://github.com/PureJsImage/PureJsImage/tree/a702435742d5aa21000cf5a58dbc9c04fbaaa7fd)

**The promise** is that a developer can build a scientific image tool once. A new instrument arrives, the developer updates the library, and the same tool can open the file, locate a measurement in physical coordinates, extract the underlying values and save the result.

The [manifest at this revision](https://github.com/PureJsImage/PureJsImage/blob/a702435742d5aa21000cf5a58dbc9c04fbaaa7fd/capabilities/manifest.json) lists 50 scientific registry entries, including ordinary image codecs. Of those, 35 advertise some direct range access. There are additional geospatial and astronomy capabilities outside this count. This is a source review of an open branch. It does not certify the latest build.

## Where to compete

| Project to learn from | What to borrow | Where to push PureJsImage |
|---|---|---|
| [OpenReadout](https://openreadout.github.io/openreadout/formats.html) and its [browser demo](https://openreadout.github.io/openreadout/demo/) | Broad coverage, public validation confidence, known gaps. It lists 132 formats including many non-image instruments. | Make it straightforward for developers to build interactive, quantitative tools across disciplines. Compare specific files, operations and bytes read. |
| [Bio-Formats](https://bio-formats.readthedocs.io/en/stable/formats/index.html) and [OpenSlide](https://openslide.org/formats/) | Instrument metadata, series, pyramids, associated images and vendor conventions | Use the same viewport code for a slide, tiled microscope mosaic and planetary image. |
| [RosettaSciIO](https://hyperspy.org/rosettasciio/supported_formats/index.html), [Gwyddion](https://gwyddion.net/documentation/user-guide-en/file-formats.html) and [FabIO](https://www.silx.org/doc/fabio/latest/) | Signal axes, physical calibration and detector-specific quirks | Let a spectrum, a bias sweep and an electron diffraction pattern all drive a spatial map. |
| [GDAL](https://gdal.org/en/stable/drivers/raster/index.html), [NiBabel](https://nipy.org/nibabel/) and [ITK-Wasm](https://docs.itk.org/projects/wasm/en/latest/) | Georeferencing, volume orientation and browser integration | Preserve native numbers, masks and transforms through selection and export. Make browser costs observable. |

## The first twelve projects I would start

| Work in parallel | First four targets | What the demo has to prove |
|---|---|---|
| Interactive spectroscopy | Renishaw WDF, imzML, Nanonis 3DS, Bruker BCF maps | Drag across a spectrum and watch a spatial map appear. Click two regions to compare signals. Use the same component on an existing FITS or ENVI cube. |
| Fast expansion through existing code | Direct Electron DE5, EMPAD, Zeiss LSM, Leica SCN | Open a scan, detector pattern, channel stack or pyramid through the same public APIs. Verify navigation order against a specialist reader. |
| New territory | Mars PDS4, EIGER NXmx, Gaussian Cube, FLIR radiometric JPEG | Demonstrate a Mars camera product, a multi-file X-ray detector run, a computed molecular field and a photograph with separate measurement data. |

The three tracks can start immediately. Pick the first real file for each before writing a parser. When a fixture is unavailable, keep its scope public and take another independent target. Avoid making shared infrastructure a prerequisite for simple readers.

## 60 expansion targets

Each row is an engineering target. Some are new binary formats, some are instrument conventions over an existing container, and others deepen a current reader. The table does **not** imply 60 additional registry IDs. Rows describe proposed first deliverables. The reference links are starting points for implementation and verification, without any assumption of code or data redistribution rights.

### 1. Chemical imaging and scanning spectroscopy

| # | Input | First useful capability and decisive check |
|---|---|---|
| 01 | [Renishaw WiRE WDF](https://hyperspy.org/rosettasciio/supported_formats/renishaw.html) | Regular Raman maps. Overlay on the white-light image where registration is available. Verify scan direction and Raman shifts at opposite corners. |
| 02 | [imzML + IBD](https://pyimzml.readthedocs.io/en/stable/_modules/pyimzml/ImzMLParser.html) | Start with continuous mode. Add processed mode with separate mass axes. Match coordinates, UUID and an ion map for an explicit mass window. |
| 03 | [Nanonis 3DS](https://github.com/D-gitt/nanonis_reader) | Show grid spectra and a map at a selected bias. Check sweep direction and per-point sweep limits against exported curves. |
| 04 | [Bruker BCF](https://hyperspy.org/rosettasciio/supported_formats/bruker.html) expansion | Decode spatial EDS data beyond the current summed spectrum. Compare a spatially asymmetric energy-window map and verify count totals. |
| 05 | [Velox EMD](https://hyperspy.org/rosettasciio/supported_formats/index.html) expansion | Decode sparse SpectrumStream records. Preserve detector and frame boundaries and verify counts after selection. |

### 2. Surface metrology and scanning probes

Use [Gwyddion’s format inventory](https://gwyddion.net/documentation/user-guide-en/file-formats.html) and independently exported calibrated fields. The [current roadmap](https://github.com/PureJsImage/PureJsImage/blob/a702435742d5aa21000cf5a58dbc9c04fbaaa7fd/docs/PUREJSIMAGE_CORE_FORMAT_ROADMAP.md) already documents difficult NanoScope calibration cases.

| # | Input | First useful capability and decisive check |
|---|---|---|
| 06 | Bruker / Veeco NanoScope III+ | Ship measured counts for known layouts. Advertise height units only for validated calibration families. |
| 07 | Gwyddion GWY | Recover multiple fields, masks and units from a saved analysis session. Keep this separate from the existing GSF reader. |
| 08 | Nanosurf NID | Pair forward and reverse scans. Verify orientation against a non-symmetric feature. |
| 09 | JPK image TIFF | Resolve per-channel scaling chains. Compare raw counts and calibrated height independently. |
| 10 | Zygo MetroPro DAT | Separate intensity and phase-derived height. Mask invalid values and check step height against a reference export. |

### 3. Time-resolved imaging and scientific cameras

| # | Input | First useful capability and decisive check |
|---|---|---|
| 11 | [PicoQuant PTU](https://github.com/cgohlke/ptufile/) | One documented T3 imaging record type with frame and line markers. Reconstruct intensity and decay histograms. Verify overflow handling. |
| 12 | [Becker & Hickl SDT](https://github.com/cgohlke/sdtfile/) | Read stored decay histograms. Sum a time gate and compare counts at a known position. |
| 13 | [Prophesee EVT3](https://docs.prophesee.ai/stable/data/encoding_formats/evt3.html) | Make polarity images over an adjustable time interval. Test timestamp rollover and restart from a saved decoder state. |
| 14 | [Princeton Instruments SPE 3](https://github.com/AntoineTUE/spexread) | Read frames, ROIs and available wavelength calibration from XML. Test non-square binned ROIs. |
| 15 | [Andor SIF](https://github.com/fujiisoup/sif_parser) | Read a bounded camera sequence, preserve acquisition metadata and verify the last frame. |

### 4. Electron imaging and diffraction mapping

| # | Input | First useful capability and decisive check |
|---|---|---|
| 16 | [Direct Electron DE5](https://hyperspy.org/rosettasciio/supported_formats/de5.html) | Test the existing NCEM EMD machinery against real DE5 data. Prefer a validated profile if layout permits. |
| 17 | [EMPAD XML + RAW](https://hyperspy.org/rosettasciio/supported_formats/empad.html) | Inspect a detector pattern at a scan position, accounting for non-image rows. Verify a virtual detector image. |
| 18 | [Oxford H5OINA](https://kikuchipy.org/en/stable/tutorials/load_save_data.html) | Link EBSD patterns to correct map positions. Distinguish stored processed and raw patterns. |
| 19 | [Oxford EBSP](https://kikuchipy.org/en/stable/tutorials/load_save_data.html) | Start with one uncompressed binary version. Validate offset-table order and missing patterns. |
| 20 | [Cryo-EM EER](https://github.com/teamtomo/eerfile) | Accumulate electron events into selectable frame groups. Check count conservation and subpixel orientation. |

### 5. X-ray and synchrotron detectors

Use [FabIO](https://www.silx.org/doc/fabio/latest/) for independent frame comparisons and [DECTRIS test datasets](https://www.dectris.com/support/downloads/datasets) for EIGER. Existing CBF coverage gives the same UI an immediate control case.

| # | Input | First useful capability and decisive check |
|---|---|---|
| 21 | [EIGER NXmx](https://openreadout.github.io/openreadout/formats/nxmx.html) | Follow master-file links within supplied companions. Add HDF5 bitshuffle + LZ4. Verify consecutive frames spanning two data files. |
| 22 | ESRF EDF | Index repeated headers and payloads. Read the last frame of a mixed-size sequence. |
| 23 | ADSC SMV | Interpret declared header size and byte order. Preserve the detector geometry and its original units. |
| 24 | MAR345 | Reconstruct packed intensities and high-value exceptions. Test saturated and ordinary pixels. |
| 25 | Bruker SFRM | Start with a single version. Check overflow tables and intensity restoration before expanding to other revisions. |

### 6. Microscopy acquisition software

Compare [Bio-Formats](https://bio-formats.readthedocs.io/en/stable/formats/index.html) and [tifffile](https://github.com/cgohlke/tifffile) for covered variants. A generic TIFF preview alone does not demonstrate instrument support.

| # | Input | First useful capability and decisive check |
|---|---|---|
| 26 | Zeiss LSM | Separate thumbnails from full planes. Resolve physical spacing, channel order and time points. |
| 27 | Micro-Manager multipage TIFF | Map position, channel, Z and time through acquisition indexes. Preserve missing planes. |
| 28 | ScanImage TIFF | Recover saved channel order, frame times and ordinary single-region acquisitions. Reject ambiguous multi-ROI layouts initially. |
| 29 | [Olympus OIR](https://bio-formats.readthedocs.io/en/stable/formats/olympus-oir.html) | Read one documented acquisition family and check channel labels, plane ordering and calibration. |
| 30 | DeltaVision DV | Reuse MRC-related parsing where validated. Resolve image sequence order and extended headers. |

### 7. Whole-slide pathology

Use [OpenSlide vendor documentation](https://openslide.org/formats/) and its [public slide collection](https://openslide.cs.cmu.edu/download/openslide-testdata/). Compare level geometry, associated images and asymmetric crops across tile boundaries. Scope the work to research visualization.

| # | Input | First useful capability and decisive check |
|---|---|---|
| 31 | Leica SCN | Select a region and pyramid using XML. Keep the macro image separate. |
| 32 | Philips TIFF | Resolve the level structure and absent tiles. Distinguish associated images from data. |
| 33 | Ventana BIF | Reconstruct tile placement from metadata and check seams where tiles overlap. |
| 34 | MIRAX MRXS + directory | Resolve indexes and data companions, including nontrivial tile placement. Display missing resources clearly. |
| 35 | DICOM WSI | Extend DICOM with a narrow tiled color profile. Verify total pixel matrix, focal plane, optical path and frame placement. |

### 8. Planetary and satellite imaging

| # | Input | First useful capability and decisive check |
|---|---|---|
| 36 | [NASA PDS4](https://gdal.org/en/stable/drivers/raster/pds4.html) | Pair XML with referenced arrays. Verify axis order, special constants, scaling and an off-center cutout from [Perseverance camera products](https://pds.nasa.gov/ds-view/pds/viewCollection.jsp?identifier=urn%3Anasa%3Apds%3Amars2020_ecam%3Adata). |
| 37 | [NASA PDS3](https://gdal.org/en/stable/drivers/raster/pds.html) | Resolve attached and detached labels, record pointers, line prefixes and sample types. Start with uncompressed arrays. |
| 38 | [USGS ISIS3](https://gdal.org/en/stable/drivers/raster/isis3.html) | Read tiled and band-sequential cubes. Keep special pixel categories distinct when applying base and multiplier. |
| 39 | [VICAR](https://gdal.org/en/stable/drivers/raster/vicar.html) | Read declared organization and binary line prefixes. Check interleaving on a multi-band product. |
| 40 | [Sentinel-1 SAFE](https://gdal.org/en/stable/drivers/raster/safe.html) | Organize GRD measurements by polarization with annotation metadata. Add SLC complex samples separately. Clearly label raw digital numbers. |

### 9. Weather, geophysics and thermal imaging

| # | Input | First useful capability and decisive check |
|---|---|---|
| 41 | [GRIB2](https://codes.ecmwf.int/grib/) | Begin with a regular lat/lon grid, simple packing and bitmap. Verify scan flags, forecast time, vertical level and missing cells with ecCodes. |
| 42 | [NEXRAD Level II](https://www.roc.noaa.gov/level-two-data-types.php) | Start with a well-defined reflectivity sweep. Preserve ray angles, gate distances and range-folded or absent bins. |
| 43 | [ODIM_H5](https://docs.openradarscience.org/projects/xradar/en/stable/io.html) | Resolve radar sweeps in HDF5. Use the NEXRAD polar display while preserving gain, offset, undetect and nodata. |
| 44 | [SEG-Y](https://github.com/sixty-north/segpy) | Begin with fixed-length post-stack traces. Verify sample format, time interval and location. Require explicit geometry when headers are ambiguous. |
| 45 | [FLIR radiometric JPEG](https://github.com/torkian/Drone-Thermal) | Present the visible preview and underlying thermal plane side by side. Expose temperature only on independently checked models with explicit environmental assumptions. |

### 10. Research volume imaging

Use [NiBabel](https://nipy.org/nibabel/reference/nibabel.html) to compare native and scaled samples, shape, affine and world coordinates for the first four. Include asymmetric landmarks to catch left-right reversals.

| # | Input | First useful capability and decisive check |
|---|---|---|
| 46 | FreeSurfer MGH / MGZ | Preserve volume geometry and expose the cost of gzip access in MGZ. |
| 47 | AFNI HEAD + BRIK | Map sub-bricks to labels, types and independent scaling factors. |
| 48 | MINC2 | Build on HDF5 to recover dimension direction cosines, axis order and per-slice scaling. |
| 49 | Philips PAR + REC | Map header rows to correct slices, echoes and dynamic scans. Expose scaling choices. |
| 50 | DICOM series assembly | Group existing supported instances by compatible geometry and identity. Sort spatially, report gaps and split incompatible stacks. Compare with [ITK-Wasm](https://docs.itk.org/projects/wasm/en/latest/) on de-identified research fixtures. |

### 11. Arrays, simulation and large-volume interchange

| # | Input | First useful capability and decisive check |
|---|---|---|
| 51 | [N5](https://github.com/saalfeldlab/n5) | Read regular datasets and boundary blocks. Verify storage order and missing chunks. |
| 52 | [Neuroglancer precomputed](https://github.com/google/neuroglancer/blob/master/src/datasource/precomputed/README.md) | Begin with unsharded raw image scales. Check voxel offset and partial edge chunks. |
| 53 | [MATLAB Level 5](https://docs.scipy.org/doc/scipy/reference/generated/scipy.io.matlab.loadmat.html) | Complement HDF5-based v7.3. List dense numerical matrices, including compressed elements. Validate column-major orientation. |
| 54 | [VTK XML ImageData](https://docs.vtk.org/en/latest/vtk_file_formats/vtkxml_file_format.html) | Read scalar arrays from VTI, distinguishing point and cell location, nonzero extents and origin. |
| 55 | [Generic Zarr](https://zarrita.dev/packages/storage.html) | Expose the existing chunk work as a generic array picker for stores without OME or astro conventions. Require explicit axis choices where semantics are unknown. |

### 12. Computational chemistry and material fields

Field values may represent density, potential, orbitals or another computed quantity. Preserve supplied units, lattice vectors and sample placement. Compare against [VMD](https://www.ks.uiuc.edu/Research/vmd/plugins/molfile/) and [Mol*](https://molstar.org/docs/v5/plugin/file-formats/) where applicable.

| # | Input | First useful capability and decisive check |
|---|---|---|
| 56 | [Gaussian Cube](https://www.ks.uiuc.edu/Research/vmd/plugins/molfile/cubeplugin.html) | Attach atoms and grid vectors to a scalar volume. Verify a skewed lattice and signed field slices. |
| 57 | [VASP CHGCAR](https://vasp.at/wiki/CHGCAR) | Read the primary grid with its lattice, preserve stored numbers and verify normalization against an independent density integral. |
| 58 | XCrySDen XSF | Read a named 3D data grid. Respect its origin and spanning vectors, including repeated boundary points. |
| 59 | OpenDX | Start with regular scalar grids. Verify delta vectors, item count and fastest-varying index. |
| 60 | DSN6 / BRIX | Decode block-ordered crystallographic maps. Check edge blocks, scaling and unit-cell placement relative to an equivalent CCP4 map. |

## How a small team can sustain this

### Put one shared operation in front of many readers

The [current dataset contract](https://github.com/PureJsImage/PureJsImage/blob/a702435742d5aa21000cf5a58dbc9c04fbaaa7fd/src/scientific/dataset.ts) already has blockwise plane reads and optional one-axis series reads. Use them directly for dense data. Add optional capabilities for position-dependent signal axes and event batches only where the existing representation loses information.

A useful flagship is **select a region to get a signal, then select part of that signal to get an image**. For WDF that could mean summing a Raman band. For processed imzML each pixel can have different mass coordinates. For EDS the input can be sparse counts. For a 4D-STEM scan the selection is a region of a 2D detector. Reuse the interaction and rendering, keep the reduction scientifically explicit.

* Expose raw samples, coordinates, validity and calibration evidence separately. Require explicit selection of sum, mean, integral or another operation. Preserve units. A sum of channels and a coordinate-weighted integral can differ.
* Offer a derived plane with the same tile interface as a stored plane. Key cached results by source identity, series, physical selection, mask, calibration and reduction. Offer cancellation when the selection changes.
* For event streams, keep record state and build optional indexes or checkpoints. Report when a first map requires a scan. A bounded working set does not guarantee a tiny network transfer.
* Export a native numeric crop to NPY with a coordinate and provenance sidecar, a spectrum to CSV, or a rendered PNG. Add OME-Zarr writing for compatible datasets. Report discarded metadata before export.

### Let existing viewers adopt the library

For compatible regular grids, offer a read-only **virtual Zarr store**. Generate array metadata and compute each requested chunk from the source reader. Use a documented NGFF subset only when axes and transformations can be represented faithfully. Test a store with [zarrita](https://zarrita.dev/packages/storage.html) and build a working example in one viewer. A [Viv discussion](https://github.com/hms-dbmi/viv/issues/954) explicitly proposes virtual stores. Treat it as evidence of developer interest, not proof that an arbitrary viewer accepts the adapter today.

Show the developer a CZI or ND2 opened in the viewer without writing a converted dataset. Measure first-view bytes, peak live decoded memory, warm pan latency and cancelled reads. Preserve source-specific metadata outside the standard view. Expose an explicitly binned derivative for irregular data.

### Scale detection before the registry crosses 64

At this revision the [browser catalog](https://github.com/PureJsImage/PureJsImage/blob/a702435742d5aa21000cf5a58dbc9c04fbaaa7fd/src/scientific/browser-reader-catalog.ts) returns the whole catalog when no hints match. The [registry](https://github.com/PureJsImage/PureJsImage/blob/a702435742d5aa21000cf5a58dbc9c04fbaaa7fd/src/scientific/reader.ts) rejects automatic detection if more than 64 readers are registered under its default limits. Explicit selection bypasses that check.

Generate a small signature index. Fetch shared header bytes once, identify likely containers and inspect a bounded set of discriminating tags, paths or companion names. Dynamically import the remaining candidates and keep final byte validation. For ambiguous raw data, offer a user-supplied layout. Test with 200 catalog entries, extensionless files, wrong extensions, unrelated XML, ambiguous HDF5 and remote URLs. Record how much JavaScript and data each case loads.

### Use AI to turn real files into regression tests

1. Track source files by hash, producer version, provenance and redistribution rights. Use reproducible retrieval instructions where redistribution is unavailable.
2. Generate reference answers outside the TypeScript implementation using a pinned independent tool. Capture native values, coordinates, acquisition order, a crop spanning a boundary, a final plane and one domain-specific result. Include a deliberately asymmetric test case.
3. Give each implementation task a narrow profile and executable reference values. Have a separate review compare an unseen real file, especially versions that differ in metadata, compression or byte order.
4. Generate a support page from CI. Show detection, preview, numerical read, calibration, selective access, writing, fixture count and known limits independently. Label early support so new readers can land continuously.
5. Offer a local file inspector for unsupported inputs. Let users inspect inferred offsets, dimensions and channel layout before saving a declarative reader recipe. Keep file contents local by default. Require review and explicit consent for any shared diagnostic.

**Measure progress with a public corpus.** Publish how many files produce a correct calibrated selection, the browser cost on the original data, and how many readers work with each example app unchanged. Include results for failed and partial reads. A count of distinct working instrument families and workflows is harder to inflate than a count of extensions.

# Scientific reader registry

See the [scientific corpus results](scientific-corpus-expansion.md) for the tested
instrument profiles, independent references and reproduction commands.

The scientific reader API is explicit by design. Importing `purejsimage`,
`purejsimage/browser`, or `purejsimage/scientific` does not create or mutate a reader registry.
An application selects the trusted readers it needs:

```ts
import { MemorySource } from 'purejsimage'
import { createScientificLibrary } from 'purejsimage/scientific'
import { fitsReader } from 'purejsimage/scientific/readers/fits'
import { gsfReader } from 'purejsimage/scientific/readers/gsf'
import { mrcReader } from 'purejsimage/scientific/readers/mrc'

const science = createScientificLibrary({ readers: [fitsReader, gsfReader, mrcReader] })
const document = await science.open({
  primary: { id: 'upload-1', name: 'surface.gsf', source: new MemorySource(bytes) },
  signal,
})

for (const summary of document.datasets) {
  console.log(summary.id, summary.descriptor.axes)
}
const image = document.datasets.find(
  ({ descriptor }) => descriptor.capabilities.planeReads.kind !== 'none',
)
if (!image) throw new Error('No dataset in this file has an image plane')
const dataset = await document.openDataset(image.id, { signal })
```

`capabilities()` returns only frozen JSON-safe reader descriptors and resource patterns. It contains
no executable reader functions and is suitable for application menus or machine-readable capability
inspection.

## Ordinary image codec fallbacks

PNG, JPEG, WebP, BMP, and JP2 are available as individually composable scientific reader fallbacks:

```ts
import { createScientificLibrary } from 'purejsimage/scientific'
import { jpegReader } from 'purejsimage/scientific/readers/jpeg'
import { pngReader } from 'purejsimage/scientific/readers/png'
import { webpReader } from 'purejsimage/scientific/readers/webp'
import { bmpReader } from 'purejsimage/scientific/readers/bmp'
import { jp2Reader } from 'purejsimage/scientific/readers/jp2'

const science = createScientificLibrary({
  readers: [pngReader, jpegReader, webpReader, bmpReader, jp2Reader],
})
```

The base scientific entry also exports `createImageCodecScientificReader({ descriptor, codec,
limits })` for applications that deliberately adapt another registered codec. The adapter exposes
`gray8`, `rgb8`, and `rgba8` pixels as canonical uint8 raster blocks without copying their backing
data. The PNG reader also preserves 16-bit grayscale, RGB and RGBA data. It skips display
color conversion for these samples and returns big-endian uint16 values.
Selectable frames become separate `frame-N` datasets. Selectable resolution levels remain
levels within each frame dataset. A codec's metadata-only frame count and decode-time scaling
shortcuts do not create selectable scientific coordinates.
Experimental HEIC is intentionally not exposed through this fallback set.

## Numeric containers

The read-only HDF5 import exposes two ways to read numeric arrays. Register `hdf5Reader`
to open each array as a scientific dataset. Its ID is the absolute path. The axes follow
storage order, so a Z/Y/X array uses `axis2` for X and `axis1` for Y.

For repeated reads, the development build offers a
[decoded chunk cache](https://purejsimage.com/scientific/hdf5/). Set
`hdf5ChunkCacheBytes` on the open context for HDF5, Delmic, HSpy or EIGER,
or pass `decodedChunkCacheBytes` directly to `openHdf5File`. Use a positive
integer. Omit the option to leave caching off. Budget filter scratch space
and output separately.

Use `openHdf5File` to inspect a group or read a rectangular selection in file byte order.
This example reads two counts from a chunked array in the checkout.

```ts
import { createScientificPathContext } from 'purejsimage/scientific/node'
import { openHdf5File } from 'purejsimage/scientific/readers/hdf5'

const context = await createScientificPathContext('tests/fixtures/scientific-containers/signal.nxs')
const file = await openHdf5File(context.primary.source)
try {
  console.log(await file.list('/entry/data'))
  console.log(await file.attributes('/entry/data', ['signal']))
  const path = '/entry/data/counts'
  const counts = await file.get(path)
  if (counts?.kind !== 'dataset') throw new Error('Missing counts')
  console.log(counts.metadata.dataspace.dimensions) // [2, 3, 4]
  for await (const block of file.readDataset(path, { start: [1, 2, 1], shape: [1, 1, 2] })) {
    console.log(block.start, block.data) // 21 and 22 as little-endian uint16
  }
} finally {
  file.close()
}
```

In a browser, pass the source from `createScientificFileContext(file)` instead.

For a strided detector plane in a contiguous array, the Node file source
reuses a handle until the selection ends. For nearby samples it can read
ahead and keep up to four 16 KiB pages per source. Set
`reads.maxInputBlockBytes` below 16 KiB to disable this read-ahead.
HTTP and custom sources still receive the selected ranges. If you pause
an iterator, close the file or cancel the read to release its handle.

The HDF5 layer can also decode LZ4 (32004) and bitshuffle with LZ4 (32008,
compressor 2). The default rejects external links. Pass
`allowExternalLinkMetadata: true` to `openHdf5File` to list their target names
without opening them. The EIGER reader resolves only the requested numbered
data files through the caller's companion resolver.
Use the `ims`, `netcdf4` or `nexus` reader for Imaris pyramids, raw NetCDF-4 variables
or named NXdata signals. The NeXus reader uses array indices for coordinates.

### NetCDF-4 packed values

The default `netcdf4Reader` preserves raw samples, including fill values.
To read physical values, import `createNetcdf4Reader` from
`purejsimage/scientific/readers/netcdf4` and register
`createNetcdf4Reader({ decodeCF: true })`. Select the same variable path and
axis IDs as for the raw reader.

CF mode reads one-dimensional dimension scales. A regular scale gives a linear axis.
A monotonic irregular scale gives a lookup table. Times remain offsets in the
declared units. The default limit is 65,536 coordinate values at open. Set
`maxCoordinateValues` to change it. Repeated axis lookups have an aggregate limit
of 1,048,576 entries.

The reader checks `_FillValue`, `missing_value`, `valid_range`, `valid_min` and
`valid_max` before applying `raw * scale_factor + add_offset`. It returns decoded
samples as float64 with NaN for masked values. For example, a raw value of 10 with
scale 0.5 and offset 273.15 becomes 278.15 K. A declared fill value stays missing.
Packed 64-bit integers, `_Unsigned` conversion, auxiliary coordinates, projections
and calendar conversion are outside this mode.

### MATLAB and BigDataViewer

Import `matReader` from `purejsimage/scientific/readers/mat` for MATLAB v7.3.
Choose a top-level variable by name. Use `displayAxes: ['column', 'row']` and
fix `dim3`, `dim4` and any higher axes by index. The reader returns dense real
numeric arrays in MATLAB order. It skips cells, structures and complex arrays.

Import `bdvReader` from `purejsimage/scientific/readers/bdv` to read a BigDataViewer
view such as `t00000/s00`. Select the level with `resolutionLevel`. The axes are
`z`, `y` and `x` in native voxel indices. Sample types follow HDF5 storage, including
signed integers. The reader does not apply registration transforms or fuse views.
Open a `.bdv.h5` file directly or supply the SpimData XML and its relative HDF5
companion. For a plain `.h5` file, set `readerId: 'purejsimage/bdv'`. The
`bdv.hdf5.ulong` loader requires uint64 label cells. The HDF5 reader also supports
automatic lossless Scale-Offset packing for little-endian 8, 16 and 32-bit integers.
It expands only the requested chunks.

### Vendor microscope files

| Reader | Selecting data | Storage limits |
| --- | --- | --- |
| CZI | For multiple scenes, choose a dataset such as `scene-0`. For a single scene, use `image`. Choose a level with `resolutionLevel`. At overlapping pixels the tile with the highest M index wins. | Single-file Gray8, Gray16 or Gray32Float. Raw, Zstd0 and Zstd1 tiles are supported. Compressed tiles and their decoded contents must each fit in 64 MiB. No JPEG, JPEG XR or gaps in the mosaic. |
| ND2 | Use the recorded time, position, Z and channel axes when present. Ambiguous sequences keep a frame index. Z spacing is relative to the first slice. Time uses the first acquisition at each time point or the recorded period. | Versions 2.1 and 3.0 with unsigned 8-bit or 16-bit samples. Uncompressed files support direct reads. Lossless zlib needs `DecompressionStream` and caches the selected frame. Both compressed and decoded frames must fit in 64 MiB. |
| LIF | Channels with the same sample type follow XML order, even when stored out of order. For mixed types, select `<memory-id>/channel/<index>`. | Byte-aligned uint8, uint16, uint32, float32 and float64. Planar and interleaved storage may include padding. No bit packing or tile stitching. |
| NDPI | Select a focus plane and level, then request an XY region. The reader follows 64-bit offsets and reads the intersecting strips or indexed JPEG restart intervals. | Images must use top-left orientation and decrease in size within each focus plane. Separate JPEG strips need valid 16-bit JPEG dimensions. Oversized images need a baseline 4:4:4 restart index aligned to MCU rows. Indexed headers are limited to 1 MiB and spans to 16 MiB. JPEG limits apply per strip or span. |

The [Leica LIF example](https://purejsimage.com/scientific/ome-zarr-writing/)
uses the unreleased stack writer. It checks channel types, spatial calibration
and metadata before creating an OME-Zarr store.

### Delmic Odemis HDF5

Register `delmicReader` from `purejsimage/scientific/readers/delmic` alongside the
generic HDF5 reader. Detection checks the company record in the first numbered
acquisition. The reader skips secondary electron surveys, concurrent secondary
electron images and drift anchors. Use the acquisition path as the dataset ID.

The reader accepts five storage dimensions with a single Z plane. It drops
singleton axes and exposes wavelength, time or angle, then X and Y when present.
Read a spot spectrum with `readSeries`. For the temporal spectrum in
`odemis.h5`, display `['wavelength', 'time']` and fix X and Y. At X = 1, Y = 0,
the three wavelengths starting at index 1 give 17, 29 and 41 at time index 1.

Wavelengths use metres and times use seconds. An angle scale with missing
values uses detector indices for the whole axis. Ordinary image pixels also use
indices. For angle-resolved scans the reader groups detector images by
polarization, then orders the stage positions in metres by increasing X and
decreasing Y. Each polarization must form a complete rectangular grid with
one image per position. Read the detector plane with `['angle-a', 'angle-b']`.

### HyperSpy and detector spectra

Use `hspyReader` from `purejsimage/scientific/readers/hspy` for HDF5 experiments.
For `.h5` and `.hdf5` files, detection looks for an experiment marker in the
first KiB and checks the HyperSpy metadata or legacy parameter groups. If
those records lie outside the probe limits, select the reader explicitly.
Use `zspyReader` from `purejsimage/scientific/readers/zspy` for Zarr v2 ZipStore
archives. Both use experiment names as dataset IDs. For a directory, pass the root
`.zgroup` with a companion resolver. Since the resolver cannot list a directory,
select a named experiment with `createZspyReader({ experiment: 'Scan' })`. The
default directory experiment is `__unnamed__`.

For a single-axis spectrum in HyperSpy 1.0 through 1.2, a missing navigation
flag means the axis carries the signal. Unversioned HDF5 experiments must also
have both `mapped_parameters` and `original_parameters` groups.

The axes follow storage order. Check `descriptor.metadata.hyperSpy` for
`navigationAxes` and `signalAxes`. For example, the Scan fixture has two navigation
axes and one calibrated energy axis. Read the spectrum at the third column of the
second row with `readSeries({ axisId: 'axis2', fixedIndices: [{ axisId: 'axis0',
index: 1 }, { axisId: 'axis1', index: 2 }] })`. The samples are 20 through 23 at
10, 10.25, 10.5 and 10.75 eV.

The `velox-emd` reader also returns dense detector spectra as `Spectrum/<id>`.
Choose one series and vary the energy axis. These arrays require a single shared
metadata column. For supported sparse acquisitions, select
`SpectrumStream/<id>` for one detector. Fix the frame and energy bin to read
an XY count map. For a point spectrum fix X, Y and frame. An energy window
uses the detector's calibration. Each selected channel can require a scan
of event records, even for a small crop. Check `skippedSpectrumStreams` in
the document metadata for streams that could not be mapped.

The `npz` reader uses each member name without its `.npy` suffix as the dataset ID.
Stored members support range reads. Deflated members require `DecompressionStream` and
inflate in memory when the document opens. The default limits are 128 MiB per member
and 256 MiB total. Set smaller limits with `createNpzReader({ zip: { maxMemberBytes,
maxTotalDecodedBytes } })`.

## Raman, EDS and hyperspectral maps

For a map of total counts, select **All package readers** in the [explorer](https://purejsimage.com/scientific/).
Open [raman.wdf](../tests/fixtures/scientific-containers/raman.wdf), choose
**Sum channels**, enter 520 and 580 cm⁻¹, and use the full dataset range.
The 525 and 575 cm⁻¹ channels give counts from 32 to 42. Choosing **Mean of channels**
gives 16 to 21. The same controls work with the calibrated ENVI demo and Bruker EDS maps.

The development examples use [calibrated spectral windows](https://purejsimage.com/scientific/spectral-windows/)
to compare ENVI layouts, measure a [WDF Raman ratio](https://purejsimage.com/scientific/raman/)
or compare a [Bruker BCF map with its EDS spectrum](https://purejsimage.com/scientific/eds/).

The following example runs from this checkout after `npm run build` on Node.js 24.

```ts
import { readFile } from 'node:fs/promises'
import { MemorySource } from 'purejsimage'
import { readRegionSpectrum, reduceSpectralRange } from 'purejsimage/scientific'
import { wdfReader } from 'purejsimage/scientific/readers/wdf'

const source = new MemorySource(await readFile('tests/fixtures/scientific-containers/raman.wdf'))
const acquisition = await wdfReader.open({ primary: { id: 'map', name: 'raman.wdf', source } })
const image = await acquisition.openDataset('image')
const spectrum = await readRegionSpectrum(image, {
  displayAxes: ['x', 'y'], fixedIndices: [], x: 1, y: 0, width: 2, height: 2,
  spectralAxis: 'shift', reduction: 'mean',
})
console.log([...spectrum.coordinates]) // 500, 525, 575, 610 cm⁻¹
console.log([...spectrum.values]) // 4, 14, 24, 34 counts
const counts = reduceSpectralRange(image, {
  spectralAxis: 'shift', from: 520, to: 580, reduction: 'sum',
})
for await (const block of counts.readPlane({
  displayAxes: ['x', 'y'], fixedIndices: [], x: 2, y: 1, width: 1, height: 1,
})) {
  console.log(new DataView(block.data.buffer, block.data.byteOffset).getFloat64(0)) // 42
  block.release?.()
}
await acquisition.close?.()
```

`reduceSpectralRange` includes both endpoints and weights selected channel centers
equally. `sourceIndices` lists the channels in storage order. A missing or nonfinite
contribution yields NaN. The float64 result retains the sample unit. For a trapezoidal
integral weighted by the distance between centers, use `integrateSpectralRange`.

The sum and mean require one stored component, region reads and a common calibration
across resolution levels. A read visits each selected channel for the requested crop.
The accumulator holds up to 64 rows or 1,048,576 samples. The spectral axis is limited to
1,000,000 channels. Supply a `signal` on the plane request to cancel it. A wide window can
read the same underlying spectra many times.

### Compare two regions

Click a pixel or drag a rectangle on the image. The next selection goes into
region B. Use **Enter pixel coordinates** to select exact, zero-based rectangles.
Drag between two channel centers on the plot to sum that window on the map.
Choose **Mean of channels** to average instead. **Download CSV** saves the original
coordinates and region means. A blank field means the channel had a missing
or nonfinite contribution.

`readRegionSpectrum` sums or averages across pixels at each calibrated center.
It reads one series at a time if the reader supports it. Otherwise it reads the
rectangle in strips for each channel. It accepts one component and a linear or
lookup axis, including photon delay in nanoseconds. The centers and results use
two float64 arrays of up to 1,000,000 entries each. The explorer limits a plot
to 65,536 centers and 4,194,304 input samples. Pass an abort signal to cancel.

### Export a native array

Use **All package readers** and select a single plane. Expand **Preview or export
a numeric crop**, choose a resolution if available and enter a zero-based
rectangle at that level. **Preview crop** shows the rectangle and measures
its display range. **Reset view** restores the initial preview. When you click
a cropped spectrum image, the plot and CSV give the original coordinates
within that level.

For large images the explorer chooses the first resolution that fits within
16,777,216 pixels and 16,384 pixels per side, or a corner crop up to 1024 × 1024
when no level fits. MIRAX allows 4,194,304 pixels per crop. These previews
require a reader with region reads. Radar projections and ENVI classifications
use their own views. **File reads through this view** counts bytes returned
by the selected files from opening through the displayed render, including
companions and repeated reads. The source size is the total size of the files.

Choose **Prepare crop** to export the rectangle in the fields. Save the NPY
and JSON together. Python can read the array with `numpy.load("crop.npy")`.

```ts
import { exportScientificNpy } from 'purejsimage/scientific'

const { npy, sidecar } = await exportScientificNpy(image, {
  displayAxes: ['x', 'y'],
  fixedIndices: [{ axisId: 'shift', index: 2 }],
  x: 1, y: 0, width: 2, height: 2,
})
```

The NPY v1 file keeps the selected dataset's sample type and bits in row-major
order. Its dimensions are height, width and, for multiple components, component
count. Multi-byte samples are big-endian. The limit is 64 MiB of samples and
1,048,576 rows. The reader can impose a smaller region limit.

The JSON string records the selected level, cropped axes in array order, fixed
coordinates, units, components and available calibration evidence. A declared
NaN missing value appears as the string `"NaN"` in JSON. For identified
datasets it also records the reader version, dataset ID, resource sizes and
available content hashes. Check identifiers and calibration notes before sharing.
The export omits vendor metadata, spatial transforms and display settings. Keep
the original files for measurements that depend on those details. The sidecar
allows 65,536 explicit coordinates per axis and 4,194,304 characters in total.

### Form a virtual detector image

Open an EMPAD scan or an Oxford H5OINA pattern dataset. Enter the detector
rectangle under **Preview or export a numeric crop**. Choose **Map detector
sum** or **Map detector mean** to reduce that rectangle at every scan position.
Click a position on the map to see its original diffraction pattern. The
explorer allows 65,536 scan positions and 33,554,432 input samples per map.

```ts
import { reduceVirtualDetector } from 'purejsimage/scientific'

const map = reduceVirtualDetector(diffraction, {
  detectorAxes: ['kx', 'ky'],
  scanAxes: ['scanX', 'scanY'],
  x: 73, y: 45, width: 5, height: 3,
  reduction: 'sum',
})
const rows = map.readPlane({
  displayAxes: ['scanX', 'scanY'],
  fixedIndices: [],
  x: 0, y: 0, width: 2, height: 2,
})
```

For H5OINA use `['patternX', 'patternY']` and `['x', 'y']`. The map reads one
detector rectangle per requested scan position and keeps the scan coordinates.
The float64 sum or mean excludes non-finite and declared missing samples.
An empty result is NaN. This is a reduction over detector pixels with equal
weights. It does not apply background correction. The coverage check needs
one byte per selected detector pixel, up to 16,777,216 pixels.

### Local stores and event recordings

Select a folder in **All package readers** to retain chunk paths. For an N5
dataset choose the folder containing `attributes.json`. For Neuroglancer
precomputed choose the folder containing `info`. Both examples in the fixture
directory have a clipped chunk on the right edge. An absent N5 block gives zero.
An absent raw Neuroglancer chunk fails the read.

For a generic Zarr array, choose the folder with `zarr.json` or `.zarray`.
Select two display axes and fix the other indices. WebKit may leave hidden
files out of a folder selection. If the primary file list shows only chunks,
use **Add hidden Zarr v2 files** to supply `.zarray` and any `.zattrs` together
from the same folder. For Sentinel-1 GRD or stripmap SLC, select the extracted SAFE folder and
open `manifest.safe`. Each polarization has its own raw measurement image.
GRD reports detected unsigned digital numbers. Stripmap SLC returns signed int16
real and imaginary components in that order. Its X axis measures slant range.
Both axes use distances relative to the first sample. These spacings do not locate
the image on Earth. These two modes return raw samples only.

The [stripmap test](../tests/helpers/stripmap.ts) creates two synthetic measurements
in each byte order. Save the map entries as relative files in a SAFE folder and open
`manifest.safe` with Rasterio 1.5.2 and GDAL 3.12.2. Compare the complex samples in
window `((1,3),(1,4))` by the band's `POLARIZATION` tag. GDAL lists VH first and
the scientific reader follows the manifest's VV, VH order. The empty calibration
object lets GDAL open the raw bands. It supplies no radiometric reference.

For a complete IW SLC acquisition, open the extracted `manifest.safe` with
all three measurement TIFFs, product annotations and calibration XML files
per polarization. Choose a dataset such as `IW2-VV`. A normal plane read
keeps the original signed 16-bit I/Q pairs and overlapping stored lines.
The following API on this branch uses debursted Y coordinates.

```ts
import { readSentinel1IwRegion } from 'purejsimage/scientific/readers/sentinel1'

const dataset = await doc.openDataset('IW2-VV')
const tile = await readSentinel1IwRegion(dataset, { x: 13402, y: 1428, width: 5, height: 7 })
console.log(tile.sourceLines, tile.valid, tile.sigma0)
```

Use `dataset.descriptor.metadata.deburstedHeight` for the output height.
Each swath retains its own slant range. Burst starts round to the nearest
line relative to the first azimuth time. In overlaps the closer burst
center wins. Ties use the earlier burst. The reader copies the selected
lines without phase interpolation. The inclusive valid sample bounds
set the byte mask. Invalid samples have zero I/Q and NaN power.

The [ESA calibration tables](https://sentinels.copernicus.eu/documents/247904/1877131/Sentinel-1-Product-Specification-18052021.pdf#page=186)
give gains at named pixels and acquisition times. The reader interpolates
each gain across range and azimuth time and divides squared I/Q magnitude
by squared gain. `sigma0`, `beta0` and `gamma0` are linear Float32 power.
Each request covers up to 1,048,576 pixels. No thermal noise subtraction,
terrain correction, swath mosaic, geocoding or phase correction runs here.

For an extracted IW burst subset, place the original annotation XML and
the matching LZW complex float32 TIFF side by side. Keep their matching
basenames and open the XML. This path covers the IW2 VV pair in the
[OPERA Rosamond dataset](https://zenodo.org/records/7668411). The archive
contains only one populated measurement. Its other measurement files
are empty. The standalone pair preserves the stored line order.

Read `dataset.descriptor.metadata.burstLayout` for the start line, azimuth
time and inclusive first and last valid samples for each line. Both bounds
are −1 for a line outside the annotated swath. They describe the original
acquisition. They cannot tell which bursts a derivative retained. The
Rosamond subset retains signal only in burst six. The Y axis is a line
index because adjacent bursts overlap in time. No stitching, zero masking
or radiometric conversion runs on read.

The [IW control](../tests/fixtures/iw-pair) uses a synthetic 6 by 4 array.
For zero-based row-major index i, write real i − 10.5 and imaginary
50.25 − 3i with Rasterio 1.5.2 as complex64 in single-row little-endian
LZW strips. Read rows 1 and 2, columns 2 through 4, across the two bursts.

Opening a Prophesee EVT3 recording scans its event words and builds a restart
index. Choose all, ON or OFF events, then count an inclusive interval in sensor
microseconds. The clock continues across a 24-bit rollover. In code,
`selectEvt3Window(document, { fromUs, toUs })` returns a new document that
shares the index. Use its dataset IDs for the new window.

For Falcon 4 EER, register `createEerReader({ framesPerGroup: 10, superResolution: 2 })`
from `purejsimage/scientific/readers/eer`. Select a zero-based `group` in
`events`. The last group can contain fewer frames. Each uint16 value is a
count at the chosen sampling. Reading a small crop can still require scanning
the compressed strips of each contributing frame.

### Open slides and CT or MR volumes

Select a region in Leica SCN or a level in Philips TIFF or Ventana BIF.
Ventana DP 200 uses a single scan area with horizontal LEFT overlaps and
unshifted UP joints. The reader splits overlaps at the midpoint, rounding
the cumulative positions at each level. It rejects older RIGHT joints.
For MIRAX, select the parent folder containing both `scan.mrxs` and `scan/`
and choose the MRXS file. The level-zero reader requires a 1.9 JPEG slide
with an uncompressed position table. Unscanned patches are transparent.
Limit each MIRAX crop to 4,194,304 pixels.

For DICOM whole slides, open one TILED_FULL volume instance at a time with
`dicomReader`. Choose dataset `slide` and fix `z` and `optical-path`. The
reader assembles the total pixel matrix from native RGB or baseline JPEG
YBR_FULL_422 frames. See `document.metadata.wsi` for orientation and origin.
It skips ICC color management and does not combine pyramid instances.

To assemble classic CT or MR slices, choose **DICOM series** in the explorer.
In code, register the following reader in place of the single-file reader.

```ts
import { createDicomSeriesReader } from 'purejsimage/scientific/readers/dicom'

const reader = createDicomSeriesReader({ fileNames: ['slice-b.dcm', 'slice-c.dcm'] })
```

Open `slice-a.dcm` with the explicit reader ID `purejsimage/dicom` and supply
the other two names through the companion resolver. The `volume` dataset
supports XY, XZ and YZ crops of stored monochrome values. Patient positions
determine the order. The row-major `indexToPatientLpsMm` matrix maps column,
row and slice indices to patient coordinates at pixel centers. Mixed series,
duplicates and irregular grids fail. Without a declared spacing the reader
cannot distinguish a regularly thinned stack from a complete one. These
readers have no validation for diagnosis or for removing patient identifiers.

### Use a regular grid in a Zarr viewer

```ts
import { createVirtualOmeZarrStore } from 'purejsimage/scientific'

const store = createVirtualOmeZarrStore(image, {
  fixedIndices: [{ axisId: 'channel', index: 0 }],
  includeZ: true,
  tileSize: 256,
})
const chunk = await store.get('/0/0.1.2', { signal })
```

This read-only Zarr v2 group exposes one resolution as an NGFF 0.4 array at
`0`. Fix each extra non-singleton axis. The example reads depth zero, tile row
one and tile column two. Omit `includeZ` for a YX array. Keep the document
open while the viewer uses the store. Read original metadata from
`store.dataset.descriptor`.

The source must support rectangular scalar reads on regular spatial axes.
Descending depth is reversed with a matching physical origin. The adapter
rejects unsupported units, irregular axes and separate spatial references.
Each chunk is uncompressed with zero padding outside the array. A source
reader may decode larger blocks to answer a request. See the
[Viv example](../benchmark/README.md#view-a-local-czi-or-nd2-file-with-viv).

### Reader profiles in this checkout

These examples follow the
[scientific imaging roadmap](purejsimage-scientific-roadmap.md). The
[progress report](scientific-roadmap-progress.md) links checks for all 60
targets and describes the remaining DE5 gap. The
[fixture notes](../tests/fixtures/scientific-containers/README.md#scientific-roadmap-checks)
give public input files and independent reference values.

| Target | Selection | Current boundary |
| --- | --- | --- |
| 01 · Renishaw WiRE WDF | Import `wdfReader` from `purejsimage/scientific/readers/wdf`. Read an XY map at a fixed `shift` index or call `readSeries` along `shift` at fixed X and Y. | Complete rectangular X-fast or Y-fast scans. Opening checks the recorded stage positions. Irregular or interrupted maps and white-light registration are outside this profile. |
| 02 · imzML | Open the XML with the matching IBD file. For a continuous cube reduce `mz`. For a processed image, call `createImzmlReader({ massWindow: { from: 500, to: 505, reduction: 'sum' } })` or select `point: { x, y }`. | Processed spectra have separate mass coordinates. Choose the window or point before opening. The reader checks the UUID and requires a complete 2D grid. |
| 03 · Nanonis 3DS | Select a `channel/` dataset and read a spectrum along `bias`. Inspect the per-point sweep limits before comparing regions. | The calibration must agree across the map for a physical bias window. Descending sweeps retain their order. |
| 04 · Bruker BCF | Import `bcfReader` from `purejsimage/scientific/readers/bcf`. Select `map/0` and reduce `energy` in keV, or read a point spectrum. `SpectrumData0` is the independently stored sum. See `descriptor.metadata.bcf` for both totals. | Single-detector grids with up to 1,048,576 sites and 4,096 channels. Each member must fit in 16 MiB before and after decompression. AACS requires `DecompressionStream`. Unsupported maps leave the embedded images and summed spectra available. Check `document.metadata.bcf.skippedMap` for the reason. |
| 17 · EMPAD | Import `empadReader` from `purejsimage/scientific/readers/empad`. Supply the XML and resolve the named RAW companion. Read `diffraction` on `kx` and `ky` at fixed `scanX` and `scanY` or a series `frame`. | Each 128 × 130 little-endian float32 record contains a 128 × 128 pattern and two metadata rows. Coordinates are indices. Values have no background correction. |
| 56 · Gaussian Cube | Import `gaussianCubeReader` from `purejsimage/scientific/readers/gaussian-cube`. Read `field` and use `descriptor.metadata.gaussianCube` for atoms, origin and grid vectors. For a skewed lattice, add each index times its vector to the origin. | One scalar field. Opening stores the float64 volume in memory. Defaults limit text to 256 MiB and values to 128 MiB. Positive grid counts mean Bohr. For all-negative counts the default is angstrom. Use `createGaussianCubeReader({ negativeGridUnit: 'bohr' })` for producers that retain atomic units. |

## AFM and surface formats

The Milestone F readers are explicit imports and are also re-exported by the optional all-readers
entry:

```ts
import { digitalSurfReader } from 'purejsimage/scientific/readers/digital-surf'
import { igorBinaryWaveReader } from 'purejsimage/scientific/readers/igor-binary-wave'
import { nanonisSxmReader } from 'purejsimage/scientific/readers/nanonis-sxm'
import { x3pReader } from 'purejsimage/scientific/readers/x3p'

const science = createScientificLibrary({
  readers: [nanonisSxmReader, igorBinaryWaveReader, digitalSurfReader, x3pReader],
})
```

SXM exposes each recorded channel and direction separately and preserves top-to-bottom file-row
order with a negative Y coordinate step. IBW accepts numeric version-5 waves with two through four
dimensions. Digital Surf accepts the bounded integer surface/profile subset and converts values to
float64 with the declared scale and offset. X3P accepts one-layer ISO 5436-2 surface matrices through
the shared bounded ZIP/ZIP64 layer. The exact exclusions are documented in
[`scientific-surface-formats.md`](scientific-surface-formats.md).

## Interchange and detector formats

Milestone H adds explicit entries for RPL/RAW, EMSA/MAS, NRRD, MetaImage, NIfTI, NPY, NanoMegas
BLO, Merlin MIB, and ANG/CTF orientation maps. They are re-exported only by the optional
`purejsimage/scientific/readers/all` entry. The exact numeric, compression, companion, grid, and
unsupported-variant boundaries are documented in
[`scientific-interchange-formats.md`](scientific-interchange-formats.md).

Codec adapters probe at fallback confidence so a specialized scientific reader with the same file
signature wins. They preserve source identity, `AbortSignal`, and caller-owned block release.
Importing the PNG or JPEG reader is explicit; neither is linked by `purejsimage/scientific`, and
experimental HEIC is not included in the all-readers entry.

## Ordinary TIFF native rasters

Use the TIFF reader for ordinary TIFF files.

```ts
import { createScientificLibrary } from 'purejsimage/scientific'
import { omeTiffReader } from 'purejsimage/scientific/readers/ome-tiff'
import { tiffReader } from 'purejsimage/scientific/readers/tiff'

const science = createScientificLibrary({ readers: [tiffReader, omeTiffReader] })
```

The generic TIFF probe has lower confidence than OME-TIFF and Aperio SVS. The reader forwards
native signed, floating-point, planar, and interleaved N-channel blocks from
`TiffDirectory.createRasterDecoder()`. It groups only contiguous top-level pages with identical
native format and pyramid geometry, labels those coordinates as `page`, and keeps incompatible
series as separate datasets. If ImageJ channel, slice and frame counts match the page series,
the reader exposes channel, Z and time axes. Channel changes fastest. Direct SubIFDs are
resolution levels. Standard optional tags and selected DigitalMicrograph, FEI, and Zeiss private
tags are normalized under aggregate and per-tag byte limits; oversized or malformed optional tags
do not prevent pixel opening.

For multi-file OME-TIFF, supply the named siblings with the primary file. In a browser,
use `createScientificFileContext(primary, { companions: files })`. The OME-TIFF reader checks
each referenced file's UUID before mapping its directories. Missing or mismatched companions
fail at open. Each RGB plane counts as one logical channel with three components.
Two logical planes in one image cannot point to the same directory in the same file.
Missing physical size units default to micrometers. Pyramid levels use the base
image's field of view, so reducing a dimension increases the pixel spacing on that axis.

For time series, the reader uses `Plane` timestamps when every time index has
a `DeltaT` value and all reported values for that index agree. It preserves irregular
intervals as a lookup table. Mixed time units convert to seconds. Otherwise a positive
`Pixels TimeIncrement` sets a linear step from zero. Both attributes default to
seconds when the unit is missing. Without usable timing, the axis uses frame indices.

GeoTIFF georeferencing is part of the ordinary reader's scientific descriptor rather than a
microscopy calibration profile. The base raster uses `descriptor.spatialReference`; each SubIFD
level may carry its own transform, with missing overview transforms derived from the base raster
geometry. The six affine values map raster `(x, y)` to model coordinates as
`(a*x + b*y + c, d*x + e*y + f)`:

```ts
const summary = document.datasets[0]
if (summary === undefined) throw new Error('GeoTIFF contains no scientific datasets')
const dataset = await document.openDataset(summary.id)
const spatial = dataset.descriptor.spatialReference
if (spatial?.pixelToModel) {
  const [a, b, c, d, e, f] = spatial.pixelToModel
  const model = { x: a * 100 + b * 200 + c, y: d * 100 + e * 200 + f }
  console.log(spatial.crs, model, spatial.bounds, spatial.noData)
}

// Regions are still raster pixel coordinates, not CRS/model coordinates.
dataset.readPlane({ displayAxes: ['x', 'y'], fixedIndices: [], x: 100, y: 200, width: 256, height: 256 })
```

## OME-Zarr / NGFF

Import the OME-Zarr reader directly.

```ts
import { createScientificLibrary } from 'purejsimage/scientific'
import { omeZarrReader } from 'purejsimage/scientific/readers/ome-zarr'

const science = createScientificLibrary({ readers: [omeZarrReader] })
```

The primary resource is the store-root `zarr.json` for v3 or `.zgroup` / `.zattrs` for v2. Child
metadata and chunks resolve by normalized relative name through the existing companion resolver.
A ZIP archive with that root metadata, or a single nested `*.zarr/` prefix, is accepted as a
single-file store (`.ozx`, `.zip`, and `.zarr` names are probe hints; `__MACOSX/` sidecars are
ignored). Image `multiscales` from NGFF 0.4, 0.5 and 0.6 become scientific resolution levels.
Version 0.6 supports images, labels and scenes. Read `document.metadata.scene`
for scene placement and `dataset.descriptor.metadata.omeZarrCoordinates` for the
named systems and transforms of an image. Each image keeps its native pixels.
Plates and wells in 0.6 are unsupported.
For versions 0.4 and 0.5, the following mappings also apply.
Sibling `labels/` groups, plate/well fields, and `bioformats2raw.layout` series become additional
datasets. The reader fetches only intersecting chunks, including Blosc 1 LZ4/zlib/zstd payloads
with byte shuffle or 8-element-aligned bitshuffle, and rejects BloscLZ, Snappy, malformed bitshuffle,
tables and multi-root ZIPs. See [supported codecs and stores](scientific-ome-zarr.md).

This reader and the [virtual store](#use-a-regular-grid-in-a-zarr-viewer) are read-only.
For persistent output, the separate [unreleased writer](ome-zarr-stack.md)
exports one regular, calibrated multichannel CZYX image as uncompressed
NGFF 0.4 on Zarr v2. It cannot export pyramids, labels, plates or Zarr v3.

## Detection and budgets

Readers are probed in registration order. The unique highest confidence wins. Equal nonzero top
scores are ambiguous, and all-zero results mean no match. Extensions and media types are hints.
The first-party readers check the bytes. Supplying both
`readerId` and, when needed, `readerVersion` bypasses probing.

One detection shares a ledger across every reader and every primary or companion resource. Defaults
are 64 readers, 64 non-empty reads, 32 companion resolutions, 65,536 logical bytes total, and
16,384 logical bytes per read. Reservations happen before I/O, and a source must return exactly the
admitted byte count. Repeated and overlapping reads count again. Zero-length and wholly out-of-range
reads do not. Override these limits through `ScientificOpenContext.probeLimits`.

If the registry has more entries than `maxReaders`, a shared read of up to 512
bytes can eliminate readers with incompatible signatures. This read counts
against the same limits. An optional `matchesHeader` must treat the prefix as
read-only and return false only when the reader cannot match. All remaining
readers still run their probes. Detection fails before probing if that list
still exceeds the limit.

For browser discovery, give `loadCandidateScientificBrowserReaders` the
first 2,048 bytes in `header`, the file name and any `companionNames`. The
explorer shares a 4 KiB source buffer with the probes. A recognized signature
can override a wrong extension and limits which modules load. Without a
header, an unrecognized name still requests the full catalog. Choose an
explicit reader for ambiguous inputs or layouts that require a file name.

## Multi-resource formats

Portable readers ask a `ScientificCompanionResolver` for a normalized relative name or semantic
role. They do not import filesystem APIs or infer unrestricted paths. ENVI accepts either its header
or named data file as the primary resource and resolves the other through this interface.

Node applications can import `createScientificPathContext` from `purejsimage/scientific/node`.
Browser applications can import `createScientificFileContext` or
`createScientificFileCompanionResolver` from `purejsimage/scientific/browser`. Duplicate browser
relative names and ambiguous Node companion candidates fail explicitly.

Readers are trusted in-process code. The registry is an extension composition point, not a sandbox;
untrusted extensions require the future Worker or iframe RPC boundary described in the application
platform architecture.

## Labeled-axis reads

`ScientificDataset` is the sole public scientific dataset contract. Its `schemaVersion: 1`
descriptor names every axis and does not assume that data can be expressed as XYZCT. Read a plane
with stable axis IDs:

```ts
dataset.readPlane({
  displayAxes: ['x', 'y'],
  fixedIndices: [
    { axisId: 'z', index: 4 },
    { axisId: 'channel', index: 2 },
    { axisId: 'time', index: 0 },
  ],
  x: 100,
  y: 200,
  width: 256,
  height: 256,
})
```

Do not infer meaning from array position in new code. Select axes by stable ID, preserve their
`kind`, units, calibration/lookup/labels, components, level geometry, sample type, no-data value,
and typed metadata, and require one fixed index for every non-displayed non-singleton axis.

A native one-dimensional spectrum or profile keeps only its real axis, advertises
`planeReads: { kind: 'none' }` plus `seriesReads`, and yields bounded canonical big-endian
`ScientificSeriesBlock` segments through `readSeries()`. Each request selects one axis, fixes every
other non-singleton axis, and may select a bounded `start` and `length`. Existing plane readers can
opt into the explicit `readScientificSeriesFromPlane()` row/column adapter when that is their native
storage boundary; applications must not add a fake singleton display axis.

Physical coordinates and `unit` remain the normalized numeric calibration. An axis may also expose
`calibration` with a `kind`, contributing `resourceId`, stable machine-readable `locator`, and an
optional derivation formula or note. Applications can therefore label an axis as source-calibrated,
derived, or uncalibrated without parsing format-specific metadata. Absence of `calibration` means
the reader did not supply provenance; it does not authorize an application to infer one.

```ts
const axis = dataset.descriptor.axes.find(({ id }) => id === 'x')!
const status = axis.calibration === undefined
  ? 'uncalibrated'
  : axis.calibration.kind === 'derived'
    ? 'derived'
    : 'source'
console.log(status, axis.coordinates, axis.unit, axis.calibration?.locator)
```

Reader-opened datasets also carry a `ScientificDatasetIdentity` containing the reader ID/version,
stable dataset ID, and every resource identity. The planner recognizes it automatically. Synthetic
or application-created datasets still require an explicit semantic identity.

See [ScientificDataset in 0.10](migration/0.10-scientific.md) for ordinary
X/Y, OME axes, arbitrary-rank FITS, EELS, and 4D-STEM mappings.

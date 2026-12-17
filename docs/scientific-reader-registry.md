# Scientific reader registry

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
const dataset = await document.openDataset(document.datasets[0]!.id, { signal })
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
| NDPI | Select a focus plane and level, then request an XY region. The reader follows 64-bit offsets and reads the intersecting strips or indexed JPEG restart intervals. | Separate JPEG strips need valid 16-bit JPEG dimensions. Oversized images need a baseline 4:4:4 restart index aligned to MCU rows. Indexed headers are limited to 1 MiB and spans to 16 MiB. JPEG limits apply per strip or span. |

### HyperSpy and detector spectra

Use `hspyReader` from `purejsimage/scientific/readers/hspy` for HDF5 experiments.
Use `zspyReader` from `purejsimage/scientific/readers/zspy` for Zarr v2 ZipStore
archives. Both use experiment names as dataset IDs. For a directory, pass the root
`.zgroup` with a companion resolver. Since the resolver cannot list a directory,
select a named experiment with `createZspyReader({ experiment: 'Scan' })`. The
default directory experiment is `__unnamed__`.

The axes follow storage order. Check `descriptor.metadata.hyperSpy` for
`navigationAxes` and `signalAxes`. For example, the Scan fixture has two navigation
axes and one calibrated energy axis. Read the spectrum at the third column of the
second row with `readSeries({ axisId: 'axis2', fixedIndices: [{ axisId: 'axis0',
index: 1 }, { axisId: 'axis1', index: 2 }] })`. The samples are 20 through 23 at
10, 10.25, 10.5 and 10.75 eV.

The `velox-emd` reader also returns dense detector spectra as `Spectrum/<id>`.
Choose one series and vary the energy axis. These arrays require a single shared
metadata column. The reader does not bin sparse event streams.

Import `bcfReader` from `purejsimage/scientific/readers/bcf` to read embedded
Bruker microscope images and summed EDS spectra. It reads the HeaderData member
into memory at open. The compressed and decoded limits are each 16 MiB. AACS
compression requires `DecompressionStream`. Per-pixel spectra and EBSD are outside
this reader's scope.

The `npz` reader uses each member name without its `.npy` suffix as the dataset ID.
Stored members support range reads. Deflated members require `DecompressionStream` and
inflate in memory when the document opens. The default limits are 128 MiB per member
and 256 MiB total. Set smaller limits with `createNpzReader({ zip: { maxMemberBytes,
maxTotalDecodedBytes } })`.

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
tables, multi-root ZIPs, and writers. The exact
codec and store boundary is documented in [`scientific-ome-zarr.md`](scientific-ome-zarr.md).

## Detection and budgets

Readers are probed in registration order. One unique highest confidence wins; equal nonzero top
scores are ambiguous, and all-zero results mean no match. Extensions and media types are hints only:
the first-party readers never allow a name to override contradictory bytes. Supplying both
`readerId` and, when needed, `readerVersion` bypasses probing.

One detection shares a ledger across every reader and every primary or companion resource. Defaults
are 64 readers, 64 non-empty reads, 32 companion resolutions, 65,536 logical bytes total, and
16,384 logical bytes per read. Reservations happen before I/O, and a source must return exactly the
admitted byte count. Repeated and overlapping reads count again; zero-length and wholly out-of-range
reads do not. Override these limits through `ScientificOpenContext.probeLimits`.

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

# OME-Zarr / NGFF

The [OME-Zarr viewer](https://purejsimage.com/ome-zarr/) and the reader below are
read-only. Register the reader explicitly in Node.js or in a browser.

To create a new store, try the [Leica LIF conversion example](https://purejsimage.com/scientific/ome-zarr-writing/).
The separate [stack writer](ome-zarr-stack.md) is an unreleased opt-in import from
`purejsimage/scientific/writers/ome-zarr`. It writes one regular, calibrated
multichannel CZYX image as uncompressed NGFF 0.4 on Zarr v2. It accepts
`uint8`, `uint16`, `int16` and `float32`. Check the metadata report before
writing. Pyramids, labels, plates and Zarr v3 output are unsupported.

## Open an existing store

The reader uses the internal generic Zarr substrate described in
[Generic Zarr substrate](./zarr-architecture.md). OME multiscales, OMERO channels, labels, plates,
and wells stay in the OME-NGFF layer. Object stores, v2/v3 metadata, chunks, shards, codecs, and
bounded region reads are shared with future Zarr domain readers.

```ts
import { createScientificLibrary } from 'purejsimage/scientific'
import { omeZarrReader } from 'purejsimage/scientific/readers/ome-zarr'

const science = createScientificLibrary({ readers: [omeZarrReader] })
const document = await science.open(context)
```

The primary resource is the store-root `zarr.json` for Zarr v3 or `.zgroup` / `.zattrs` for Zarr
v2. Child metadata and chunks resolve through `ScientificCompanionResolver` as normalized relative
names. Node callers can use `createScientificPathContext` on that root file; browser callers can
pass a directory `File` list through `createScientificFileContext`. A directory-picker path such as
`plate.zarr/zarr.json` keeps children under the same store prefix.

Remote HTTP(S) callers can pass the public browser context directly to the reader:

```ts
import { createOmeZarrHttpContext } from 'purejsimage/scientific/browser'
import { omeZarrReader } from 'purejsimage/scientific/readers/ome-zarr'

const context = await createOmeZarrHttpContext('https://example.org/image.ome.zarr')
try {
  const document = await omeZarrReader.open(context)
  console.log(context.store.stats())
  console.log(context.store.identitySummary(document))
} finally {
  context.store.close()
}
```

The context normalizes the root, confines companion paths, treats 404/410 as absent objects,
validates strict byte ranges, keeps a bounded source LRU, coalesces reads, propagates cancellation,
and exposes measured request/cache statistics. A naked store URL discovers `zarr.json`, then
`.zgroup` / `.zattrs`, while an explicit metadata URL remains authoritative. Object opening starts
with `GET Range: bytes=0-0`; a successful HEAD supplies object size only when that valid 206
response omits browser-visible `Content-Range`.

### HTTP context ownership and lifetime

`createOmeZarrHttpContext()` creates and owns one `OmeZarrHttpStore`, returned as
`context.store`. The caller owns that context and must call `context.store.close()` when the
document, its datasets, and retained resources are no longer needed. `close()` is synchronous and
idempotent. It aborts a pending context/object open and all in-flight source reads, removes the
external abort listener, and clears the store's source and pending-open maps. Context methods and
resources retained from that context reject with the lifetime abort after close. The helper closes
the store itself when initial context creation fails.

The store source map is a true LRU capped by `maxOpenSources`. Eviction removes the store's cache
reference; it does not revoke a `ScientificResource` already returned to the caller. Such a retained
resource remains readable, continues contributing transfer statistics, and keeps its own bounded
HTTP block cache until it is released or the owning store is closed. Consequently,
`sourceCacheBytes` reports only caches still held by the store LRU, not caches reachable solely
through caller-retained resources. A 404 or 410 lookup returns `undefined` and is not negatively
cached by the HTTP store, so a later resolve checks the server again.

`identitySummary()` returns a frozen, JSON-safe summary without listing or probing child objects.
Before a reader document is supplied it contains the normalized root URL, selected root metadata
name, root object size, and the identity evidence from that root object's range response. Passing
the document returned by `omeZarrReader.open(context)` adds the parsed NGFF and Zarr versions. A
strong ETag or version ID identifies only the selected root metadata object. Last-Modified is weak
evidence, and a session identity is included whenever the root lacks a strong validator. Neither a
root nor chunk validator is presented as a version for the complete store.

### HTTP statistics

`store.stats()` is a snapshot relative to construction or the last `resetStats()` call:

| Field | Meaning |
| --- | --- |
| `objectRequests` | All GET and fallback HEAD requests issued by the store, including negative lookups. |
| `rangeRequests` | Requests carrying `Range`, including probes, retries after eviction, and missing-object probes. |
| `bytesFetched` | Successfully completed range-body bytes, including repeated transfers. |
| `uniqueBytes` | Per-object interval union summed across opened sources; repeated ranges for one source are counted once. |
| `metadataBytesFetched` | Completed bytes for `zarr.json`, `.zgroup`, `.zattrs`, and `.zarray` objects. |
| `arrayBytesFetched` | Completed bytes for other objects, including chunks and shards. |
| `sourceCacheHits` | Reads served by an individual HTTP source block cache. |
| `sourceCacheBytes` | Current bytes in sources still owned by the store LRU; this is not baseline-relative. |
| `coalescedConsumers` | Consumers that joined an already pending block request. |
| `abortedConsumers` | Tracked source-read consumers rejected by consumer or store-lifetime cancellation. |
| `objectsOpened` | Successful HTTP source opens; reopening after eviction increments it again. |

Failed, truncated, oversized, or cancelled bodies do not contribute completed byte or unique-byte
counts. `resetStats()` changes counter baselines without clearing source caches.

A ZIP archive whose root contains `zarr.json` or `.zgroup` is also a store. A single nested
prefix such as `image.zarr/zarr.json` is accepted; two sibling store roots are rejected. macOS
`__MACOSX/` sidecar members are ignored when deciding uniqueness. Stored members stay
range-readable; deflated members are decoded as whole objects and count against the chunk
byte cache at their decoded size. Metadata members must fit `maxMetadataBytes` and chunks
must fit `maxChunkBytes` before decompression. Probe treats `.ozx`, `.ome.zarr`, `.zarr.zip`, and `*.zarr`
ZIP magic as name-plus-magic evidence and does not open the archive. Generic `.zip` is not an
OME-Zarr hint. Deep ZIP validation happens on open. RFC-9 zip-comment and `jsonFirst`
recommendations are not required. The reader does not invent a second store abstraction.

A `bioformats2raw.layout` root without `multiscales` uses an authored `OME/zarr.json`
`ome.series` list when present, otherwise it scans consecutive series groups `0/`, `1/`, … until
the next integer path is missing. A leftover root `labels` list does not replace series discovery.
Extra integer or explicitly listed series beyond `maxDatasets` fail with `LIMIT_EXCEEDED`.

## Metadata validation policy

`createOmeZarrReader()` defaults to `metadataValidation: 'strict'`. Strict mode enforces the
finalized OME-Zarr 0.5 metadata rules and is always used by the conformance Dingus. Consumer code
that must open specifically documented historical metadata can opt into the narrow compatible mode:

```ts
import { createOmeZarrReader } from 'purejsimage/scientific/readers/ome-zarr'

const reader = createOmeZarrReader({ metadataValidation: 'compatible' })
```

Compatible mode currently accepts exactly one deviation: an OME-Zarr 0.5 `plate` without the
required `plate.version`, as found in reviewed cases from the pinned official attribute corpus. It
does not invent a version. Instead, the frozen document metadata contains a frozen warning:

```ts
document.metadata.omeZarrWarnings === [
  {
    code: 'OME_ZARR_PLATE_VERSION_MISSING',
    path: 'ome.plate.version',
    message: 'Accepted a historical OME-Zarr 0.5 plate without required plate.version.',
  },
]
```

The option never relaxes store-root confinement, path validation, ranks, dimensions, shapes,
chunks, shards, codecs, byte/allocation/decompression limits, or other hostile-input checks. It is
not a generic ignore-errors switch. Every future deviation requires a specific warning code,
pinned external evidence, focused strict/compatible tests, and documentation.

## Supported boundary

| Surface | Implemented boundary |
| --- | --- |
| Specification | OME-NGFF 0.4 on Zarr v2 and 0.5 on Zarr v3. Version 0.6 on Zarr v3 covers multiscale images, labels and scenes. Each array maps to the intrinsic system by identity, scale or scale followed by translation. Additional coordinate systems can describe scene placement. Version 0.6 plates and wells are unsupported. |
| Resource model | Directory-like group plus arrays and chunk objects, or a ZIP archive with root-level or one nested Zarr prefix. |
| Chunks | Regular grids and `sharding_indexed` with index-at-end or index-at-start. A missing chunk is fill only when a defined fill exists; Zarr v2 `fill_value: null` leaves missing contents undefined. |
| Codecs | `bytes`, `gzip`, `zlib`, `zstd`, `crc32c`, one `transpose`, `shuffle`, and Blosc 1 with byte shuffle or 8-element-aligned bitshuffle plus LZ4, LZ4HC, zlib, zstd, or memcpy. Index codecs are `bytes` and `crc32c` and must declare endian. |
| Mapping | Each multiscale image is one scientific dataset. Sibling `labels/` groups and root label indexes become separate datasets with `image-label` version, colors, arbitrary per-value properties, and source relationship. OME-NGFF 0.5 and 0.6 associated labels need the same number of levels as their images. legacy 0.4 labels preserve their published pyramids. Plate wells become one dataset per field, with well version, path, indices, and acquisition in metadata; plate metadata preserves name, version, field count, layout, and complete acquisitions. `bioformats2raw.layout` series become one dataset per authored `OME.series` path or consecutive integer fallback. Arrays become resolution levels. Axes, inline or path-backed scale/translation, units, multiscale generation type/metadata, and full authored OMERO channel/rdefs display state are preserved. C- and F-order v2 arrays are converted to canonical plane order. |
| Reads | Selected planes fetch only intersecting shards/inner chunks. A plane session layers a bounded cache over the store LRU (`maxOpenSources` entries and `maxCachedChunkBytes`). One oversized shard may be held transiently for adjacent `rowsPerBlock` subdivisions; it is not retained in the persistent LRU and is reread on a later `readPlane`. Emitted blocks are canonical big-endian rasters with caller-owned `release()`. |

## OME-Zarr 0.6 scene coordinates

A scene opens as separate image and label datasets. Select an image by its dataset ID
and read pixels in that image's native axes. Use `document.metadata.scene` for the
scene graph and `dataset.descriptor.metadata.omeZarrCoordinates` for image coordinates.
Both expose `coordinateSystems` and `coordinateTransformations`. The reader does not
resample the images or combine them into one bitmap.

The matrix for each named transform acts on a column vector in the declared axis order.
The final column is the translation. For example, a translation of one micrometer along X
adds one to the X coordinate when that axis uses micrometers. Sequences compose their
steps in the recorded order. The reader accepts identity, scale, translation, rotation,
affine and `mapAxis` transforms and their sequences for equal ranks from 2 to 5.
Transforms that change rank, displacement fields, `byDimension` and bijections are
unsupported.

## Normalized storage metadata

Each OME-Zarr dataset descriptor exposes a JSON-safe `metadata.omeZarrLevels` array. It is a frozen
summary rather than a parser-internal Zarr object:

```ts
interface OmeZarrLevelStorageMetadata {
  readonly level: number
  readonly path: string
  readonly shape: readonly number[]
  readonly logicalChunkShape: readonly number[]
  readonly storageChunkShape: readonly number[]
  readonly sharded: boolean
  readonly codecs: readonly string[]
  readonly shardIndexLocation?: 'start' | 'end'
}
```

For regular arrays, logical and storage chunk shapes are equal. For `sharding_indexed`, the logical
shape is the inner chunk and the storage shape is the outer shard. Applications can display or plan
viewport reads from this normalized metadata without reparsing `zarr.json`.

When authored OMERO rendering metadata exists, `metadata.omeZarrDisplay` preserves channel
`active`, `coefficient`, normalized RGB `color`, `family`, `inverted`, `label`, and the complete
`window`, plus `rdefs.defaultT`, `defaultZ`, and `model`. The website viewer initializes its axis,
active-channel, color, inversion, coefficient, and display-window state from this object.

Signed and unsigned 64-bit integer arrays remain exact at the canonical byte boundary. Use
`readRasterBigIntSample()` for `int64` or `uint64`; `readRasterSample()` and numeric render/analysis
paths reject values outside JavaScript's exact integer range rather than rounding them.

## Remote whole-slide viewer

The [OME-Zarr WSI demo](https://purejsimage.com/ome-zarr/) opens a store-root URL (or its root
`zarr.json`, `.zgroup`, or `.zattrs`) and resolves normalized companion names within that root. The
demo uses the public `createOmeZarrHttpContext()`, `omeZarrReader`, and
`ScientificDataset.readPlane()` rather than maintaining a website-only store implementation.
The demo explicitly opts into `metadataValidation: 'compatible'` so reviewed historical stores can
open with warnings; the conformance Dingus and public compatibility evidence remain strict.

The verified production inputs are the Jackson Laboratory OME 2024 NGFF Challenge conversions
`41028.zarr`, `46125.zarr`, and `42815.zarr`: OME-NGFF 0.5, Zarr v3,
`sharding_indexed`, 1,024 × 1,024 logical chunks, 32,768 × 32,768 outer shards, and Blosc/zstd
bitshuffle data. Their published catalog sizes are used only for the displayed fetched fraction.
For any other URL, the demo reports `Total store size unknown`; it does not infer a store total by
enumerating objects or summing individual object sizes.

Static hosting must permit cross-origin GET access and byte Range requests to shard objects, return
206 for valid ranges, and normally expose `Content-Range` to browser JavaScript. HEAD and exposed
`Content-Length` are only the fallback when a successful 206 response hides `Content-Range`. The
verified Google Cloud Jackson deployment uses that fallback; every data response must still be 206
with the exact requested length. Other CORS, status, range, or content-encoding failures remain
explicit errors.

Chunk resolution during a plane read is session cache, then the persistent store LRU, then the
companion resolver. Cacheable hits write through to both caches so a later `readPlane` can warm-hit
the store LRU. Each plane session retains at most `maxOpenSources` chunk entries,
`maxCachedChunkBytes` of chunk resources, the same two limits for decoded shard indexes, and a
bounded set of negative lookups. A source larger than `maxCachedChunkBytes` never enters either
LRU; the session may keep one such shard (and its decoded index) only while that plane is open so
`rowsPerBlock` subdivisions of a single-shard plane still resolve and decode the index once.
Traversal walks outer shard coordinates, then the intersecting inner range inside the current
shard, so temporary state stays O(rank plus those bounded caches) rather than one object per
selected chunk.

## Explicit exclusions

- BloscLZ, Snappy, and malformed or non-8-element-aligned Blosc bitshuffle blocks
- Zarr v3 `storage_transformers` (any nonempty list)
- Tables
- RFC-9 zip-comment / `jsonFirst` profile requirements
- Updating an existing store through the reader
- Complex, boolean, and structured data types

Zarr v2 integer `fill_value` still accepts decimal strings, hex bit patterns, and booleans as a
compatibility extension. Zarr v3 integer fills must be numbers. Zarr v3 float fills accept
numbers, `NaN` / `Infinity` strings, and hex bit patterns. Storage fill is recorded in dataset
metadata as `zarrFill` and is not copied to `noDataValue`.

When an axis omits `type`, the reader infers time, channel, or space from the common NGFF names
`t`/`time`, `c`/`channel`, and `x`/`y`/`z`; any other unnamed type is the single allowed custom
axis. Declared types still control composition: time, then at most one channel or custom axis,
then 2 or 3 spatial axes.

`bioformats2raw.layout` must be numeric `3` in both validation modes. Any other explicit layout is a
definitive probe non-match and an open metadata error; the reader does not fall through to
numbered-series scanning. At most one `transpose` codec is supported.

Unrecognized codecs fail with `UNSUPPORTED_OPERATION` and include the codec name.

## Public-corpus compatibility runner

`npm run compat:ome-zarr` reads the pinned manifest at
`benchmark/ome-zarr/official-corpus.json`. For each URL it probes the root, opens the document,
enumerates every dataset and resolution level, and reads bounded top-left, center, clipped-edge,
nonzero channel/Z/T, inner-chunk-boundary, and outer-shard-boundary selections when those dimensions
exist. Each dated report records the selected root metadata object's normalized URL, size, and
validator evidence (or an explicitly session-only identity). Per-dataset output records dtype,
codec stacks, logical chunks, outer shards, requests, and bytes fetched. It never enumerates object
storage or downloads a complete image. Root identity evidence is not presented as a version for
every chunk in the store.
Results are classified as `PASS`, `UNSUPPORTED_CODEC`, `UNSUPPORTED_DTYPE`,
`UNSUPPORTED_METADATA`, `INVALID`, or `NETWORK_FAILURE`. A different reviewed manifest path may be
passed as the first argument. The checked-in roots cover IDR, BIA, Sanger, SSBD, and OME 2024
Challenge stores. The corpus explicitly asserts OME-NGFF 0.4/Zarr v2, OME-NGFF 0.5/Zarr v3,
regular chunks, `sharding_indexed`, multidimensional Z and T, multiple OMERO channels, labels, an
HCS well/field, and bioformats2raw series. The IDR0044 time-series sample has 532 T positions. A
sample may pin an `expectedClassification`; this keeps known compatibility boundaries visible and
makes the command fail if they unexpectedly regress or change. The Sanger sample currently guards
the explicit OME-NGFF 0.2 `UNSUPPORTED_METADATA` boundary. Each remote sample has a five-minute
abort and a timeout is a failing `NETWORK_FAILURE`, never a compatibility pass.

`npm run compat:ome-zarr -- --write` refreshes
`benchmark/generated/ome-zarr-compatibility.json` and
`docs/generated/ome-zarr-compatibility.md`. `--check` reruns the external corpus and fails on stale
semantic evidence, stale Markdown, unexpected failures, or changed expected classifications. These
network commands are intentionally excluded from ordinary `npm run check`; report schema and stale
detection are covered by local tests. `--output-dir <directory>` writes both reports elsewhere for
scheduled validation without modifying the repository.

`npm run compat:ome-zarr:conformance` runs the PureJsImage dingus contract against the official
OME `ngff-spec` source pinned to finalized 0.5 revision
`69b136f1e64e68fead11216ac8dd3f1155668d04`. This is the official OME-Zarr 0.5 **attribute case
corpus**, not hierarchy or pixel-data conformance. The report declares
`conformanceLevel: "attributes"` and records the upstream repository/revision, OME-Zarr version,
normative and optional-strict counts, reviewed exclusions, unexpected normative failures,
generation time, Node version, and platform. The Dingus keeps directory input support for future
hierarchy testing, but no hierarchy claim is made until those upstream suites actually run.

`npm run compat:ome-zarr:conformance -- --write` refreshes
`benchmark/generated/ome-zarr-conformance.json`. Use `--check` to compare your results with the
saved report. The report records the generation time and Node.js version. The comparison ignores
both fields.

The five exclusions are typed, date-reviewed contradictions where the pinned cases expect valid
plates while omitting `plate.version`. That includes `plate/non_alphanumeric_row`: its row name
`A1` is alphanumeric, so the omitted version, not the row, is the conflict. Exclusions record exact
expected and PureJsImage results and are never counted as passes.

The weekly/manual `.github/workflows/ome-zarr-compatibility.yml` job uses the Node.js version
in [`.nvmrc`](../.nvmrc). It writes all three reports to temporary storage, uploads them as
artifacts and prints a job summary. It never commits changing network results.

## Evidence

Focused tests generate structural fixtures for v3 regular/gzip/zstd/sharded stores and v2
C-order, F-order, gzip, zlib, and Blosc memcpy/LZ4 stores. They pin selected samples, missing-chunk
fill, partial last chunks, F-order clipped and padded edge chunks, omitted v3 chunk-key encoding,
string/hex/null v2 fill values, uint16/int16/float32/uint64/int64, big-endian samples and shard indexes,
exact signed int64 canonical bytes and BigInt reads, full OMERO display/rdefs normalization,
image-label properties/source semantics and pyramid parity, rich plate acquisition and well version metadata,
shuffle, six-digit and integer OMERO colors, UTF-8 BOM metadata, 4D and F-order 3D planes,
index-at-start shards, present empty chunk objects, empty optional `.zattrs`, trailing dataset slashes,
`numcodecs.*` ids, case-insensitive NaN fills, gzip/Blosc edge chunks, crc32c array codecs,
all-ones shard-index sentinels, overlapping shard payloads, store-prefix and Node
directory resolution, browser `File` companions, stored and deflated ZIP roots, `*.zarr` /
`*.ome.zarr` ZIP probe hints, `__MACOSX/` sidecars beside a unique nested root, a root `labels`
list that must not hide bioformats2raw series, `maxDatasets` overflow on extra series, and hostile
traversal/limit cases. CRC-32C is checked against the Castagnoli vector `123456789`.

A pinned IDR 6001240 slice (CC-BY-4.0) independently encodes the same coarsest plane as NGFF 0.4
Blosc/LZ4 and NGFF 0.5 sharded Blosc/zstd. Both must decode to the same uint16 2x2 window.
A pinned IDR0033 `BR00109990_C2` 0.5 slice (CC-BY-4.0) is a bioformats2raw layout root; opening it
must publish series `0` and decode the coarsest uint16 plane, including when those members are
zipped under a single `*.zarr/` prefix.
The same IDR 6001240 stores also pin sibling `labels/0` groups. Additional CC-BY-4.0 slices cover
an IDR0010 0.5 plate well, an IDR0001 0.4 plate field, and an IDR0101 0.4 scale+translation image.
Zarrita, Viv, Vizarr, Neuroglancer, and ITK-Wasm remain comparison targets, not runtime
dependencies.

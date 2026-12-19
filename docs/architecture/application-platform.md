# Application platform architecture

Status: design checkpoint approved on 2026-08-12; all ten implementation slices and the final
merge-hardening fixes are included in the authorized 0.10.0 alpha release candidate dated
2026-08-13. Provider and extension APIs remain experimental.

This document defines a target architecture for scientific web applications built on
PureJsImage. It is deliberately additive. The existing image API, codec registry, and streaming
pixel pipeline remain the ordinary-image path; the application platform grows beside them and
shares only the portable source and block foundations.

PR 6 began from commit `624857e647428378ad1c8ebb2c85db47e476b172` (PureJsImage 0.9.0). File
names below describe the
current layout and likely implementation locations, not promises that every proposed file name is
final.

## Current constraints

The useful seams already present in the codebase are:

- `src/source.ts` defines a portable, abort-aware `ImageSource`. It gives a read buffer a precise
  lifetime, supports source sessions, and has bounded buffering. `src/sources/http-range.ts` adds a
  bounded HTTP range cache with measurable request, fetched-byte, and cache-byte statistics.
- `src/raster.ts` defines `RasterBlock` as canonical big-endian bytes with explicit shape, stride,
  planar layout, sample type, and an optional `release()` callback. Scientific readers already
  converge on that boundary.
- `src/scientific/dataset.ts` defines the sole public `ScientificDataset` model: labeled axes,
  lazy bounded `RasterBlock` plane reads, and explicit one-axis `ScientificSeriesBlock` reads.
  Explicitly registered FITS, MRC, CBF, GSF, ENVI, and OME-TIFF readers expose it through
  `ScientificDocument`.
- The format readers validate dimensions and source extents, keep sample data lazy, generally bound
  blocks with `maxDecodedBytes`, and propagate read cancellation through both dataset generations.
- Scientific rendering, measurement, spectral math, volume reduction, and classification now
  convert each canonical block once into a native tile before sample loops. Independent range,
  statistics, histogram, and render passes can share an explicitly created PR 8 `TileRuntime` when
  the application chooses to retain native tiles; importing scientific or analysis APIs still
  creates no long-lived cache.
- `src/image-core.ts`, `src/pipeline.ts`, and `src/executor.ts` implement an immutable linear image
  pipeline. The executor pushes eligible crops and JPEG scale selection toward decoders and streams
  `PixelBlock`s to encoders. This behavior is central to `resize().jpeg()` and must not be absorbed
  into a scientific graph rewrite.
- `src/accelerator.ts` already requires explicit accelerator registration at image-library
  construction. An `ImageCodecAccelerator` wraps a whole codec and owns its workload choice. That
  contract is intentionally too coarse for operation-level semantic matching, cost comparison, and
  provenance, so analysis providers should follow its explicit-registration principle without
  reusing its interface.
- The package isolates `purejsimage/scientific`, `purejsimage/scientific/node`,
  `purejsimage/operations`, `purejsimage/extensions`, explicit codecs, and explicit WASM
  accelerators. `tsconfig.browser.json`,
  `scripts/check-browser-build.ts`, package-type checks, project-contract tests, and real browser
  tests enforce important parts of that separation.
- The scientific explorer already runs parsing and rendering in a browser worker, but its messages
  are a demo-specific protocol. It is evidence that the portable APIs work in a browser, not an
  extension sandbox or a general application command API.

## Architectural shape and dependency direction

Dependencies point downward in the following diagram. Imports in the opposite direction are not
allowed.

```text
Application APIs and immutable workspace snapshots
  -> analysis graph, results, provenance, ROIs, commands, tile runtime
    -> operation descriptors, validation, provider contracts, local registries
      -> native NumericTile conversion and optional native tile-source contract
        -> ScientificScientificDataset descriptors and RasterBlock read selections
          -> format readers and portable RasterBlock primitives
            -> ImageSource and platform-specific source adapters
```

The ordinary image path remains separate:

```text
ImageSource -> ImageCodec -> PixelBlock -> current PipelineOperation/executor -> ImageSink
```

These paths may share `ImageSource`, limits, abort helpers, block-lifetime conventions, and small
portable value types. They must not share application state or make codecs understand graph nodes.
In particular:

- codecs and format readers must never import analysis, application, workspace, ROI, or extension
  modules;
- operation providers may consume numeric tiles but must not reach back into a concrete FITS, MRC,
  ENVI, or TIFF reader;
- the graph stores source references and selections, not live `ImageSource`, dataset, provider, GPU,
  or cache objects; and
- application code chooses registries and runtime policy. Importing a package entry must not mutate
  a package-global registry.

This is slightly stricter than describing readers and `ImageSource` as one bottom layer. In the
current code, readers import the `RasterBlock` contract and `ImageSource`, so the actual bottom is
the portable source and block primitives, with concrete readers immediately above them. Preserving
that truthful dependency direction avoids an artificial reader abstraction that the repository
does not need.

## Dataset migration and labeled axes

### Alpha release boundary

PureJsImage is alpha, and the current scientific dataset model has not been included in an actual
release. `MultidimensionalRasterDataset`, `RasterPlaneRequest`, and the current return types of
`openFits`, `openMrc`, `openCbf`, `openGsf`, `openEnvi`, and `openOmeTiff` may therefore be replaced
before the next versioned release when doing so produces a smaller, clearer public API. Do not add
permanent adapters, overloads, or deprecation layers solely to preserve an unreleased contract.

This freedom does not require a simultaneous rewrite of every format. Define the new contract first,
migrate readers in reviewable slices, and use a temporary internal bridge only if it materially
reduces PR risk. Remove that bridge before the release unless it has a demonstrated use independent
of compatibility. Each completed surface may land and be exported as its PR is merged, but all such
contracts remain provisional until the next actual version increment is published.

The release boundary is the hardening point. Before publishing that version, finalize names and
semantics, remove transitional code, document intentional breaks, run package and browser
compatibility gates, and update the version and changelog through the release process. After an API
or persisted graph format ships in that release, later changes follow normal explicit versioning and
migration rules. The existing ordinary-image pipeline and `resize().jpeg()` behavior remain outside
this scientific API freedom and must continue to pass their regression tests throughout.

### `ScientificDataset`

Use the public name `ScientificDataset` with an explicit `schemaVersion: 1`. The model had not been
published before this alpha, so its first serialized contract starts at one and migration-history
suffixes do not become part of consumer type names.

The descriptor describes dimensions as labeled axes instead of assuming every dataset is exactly `X/Y/Z/C/T`.
An axis has a stable ID, semantic kind, length, and optional unit, regular origin/spacing, or an
explicit coordinate vector. Optional structured calibration evidence records whether those
coordinates came from embedded metadata, a sidecar, a derivation, or a format default, together
with each contributing resource and a stable format-specific locator. A combined interpretation
may retain multiple ordered contributors. Coordinates and units remain
authoritative; the evidence explains their provenance without requiring applications to parse raw
metadata. Channel descriptions remain first-class metadata rather than being
forced into numeric coordinates. `capabilities.planeReads` declares either arbitrary pairs or the
exact supported ordered pairs; `[x, y]` and `[y, x]` are not assumed equivalent. A read selection
names one supported pair and fixes, ranges, or indexes all other axes; it yields two-dimensional
`RasterBlock`s. That keeps the existing portable
block boundary usable without pretending `RasterBlock` is an arbitrary N-dimensional tensor.

Native one-dimensional spectra and profiles remain in the same `ScientificDataset` model. Their
descriptor contains only the true axis, advertises `planeReads: { kind: 'none' }`, and declares the
exact native `seriesReads` axes. A series selection varies one axis, fixes every other non-singleton
axis, and emits bounded tightly packed canonical big-endian `ScientificSeriesBlock` segments. It
does not invent a singleton display axis or claim plane support. The explicit
`readScientificSeriesFromPlane()` fallback compacts one requested row or column from a compatible
plane reader one emitted source block at a time and preserves source release ownership.

The scientific read contract must include `AbortSignal` and a byte budget in its options. Cancellation must
be threaded through `readExactly()` and `ImageSource.read()` as each reader migrates, rather than
being simulated by an adapter that can only check between blocks. Tests must prove axis mapping,
channel selection, coordinate metadata, block shape, cancellation, and release propagation.

The public PR 1 boundary exposes no fixed-axis dataset or adapter. Internal parser compatibility
code may temporarily adapt an old parser result while each parser moves to native ScientificDataset construction;
that seam is not a package contract or a pattern for new readers. The adapter omits legacy singleton
Z, channel, and time dimensions unless they carry real dataset meaning. `ScientificAxisDescriptor.entries`
carries per-coordinate channel identity, name,
unit, color, and spectral center/FWHM without confusing independently selectable channels with
stored components. Generic measurement and rendering now execute from a resolved two-axis plane and
therefore support arbitrary stable display-axis IDs. Spectral helpers require the spectral axis ID;
volume projection requires the reduction axis ID; neither guesses from position. Labeled slice,
projection, integration, and ratio outputs preserve the surviving axis descriptors and remain lazy
and region-bounded. The ENVI classification renderer remains intentionally format-specific because
its class lookup table is an ENVI reader contract, not generic labeled-axis metadata.

The bridge is not release architecture and is not exported. There is no legacy package entry and no
reverse adapter for applications. Internal compatibility tests protect parser byte behavior only;
all public application and reader examples use labeled axes.

## Portable bytes and native numeric tiles

`RasterBlock` remains the canonical portable two-dimensional byte boundary.
`ScientificSeriesBlock` is its tightly packed one-dimensional sibling; both use the same canonical
big-endian sample representation and `RasterFormat`. Their representation is stable across Node.js,
browsers, workers, machines, stored fixtures, and future backends. Readers should continue to emit
bounded blocks and should not be rewritten to produce platform-endian arrays merely for local speed.

Repeated computation uses a separate `NumericTile`. Conversion validates a `RasterBlock` once and
produces a native-endian typed array plus immutable layout metadata: spatial origin, shape, channel
selection, logical sample type, native storage type, strides, and a `release()` operation. The
conversion mapping must be explicit. In particular, `float16` needs lossless expansion to
`Float32Array` until a portable `Float16Array` baseline exists, and `uint64` needs
`BigUint64Array`; it must not silently pass through JavaScript `number` and lose integer precision.
Providers advertise exact support for these logical and storage types.

Tiles are owned resources even though TypedArrays are mutable JavaScript objects. Callers treat tile
contents as read-only, and every consumer must release them exactly once using `try/finally`. A
derived tile either owns a distinct allocation or explicitly retains its input; it may not retain an
input buffer after releasing it.

The permanent source of `NumericTile`s is an adapter over scientific `RasterBlock` reads. A dataset may also
attach an explicit `NumericTileSource` with exact `directSemantics`, allowing a later reader or WASM
backend to produce conforming native tiles directly. `resolveNumericTileSource()` selects that path
only when source type, native type, component count, layout, and requested target support match; it
otherwise returns the adapter. This is an optional fast path, not a second dataset model or a global
provider table. It must preserve the same selection, abort, limits, ownership, sample semantics,
and conformance tests as conversion from canonical blocks.

Generic operations are tile-to-tile or tile-to-result computations. They may request halos or a
bounded reduction state, but they may not call a `readWholePlane()` convenience or concatenate an
unbounded iterable. An operation that fundamentally needs global state must declare its bounded
multi-pass plan and memory formula. If its declared budget cannot be met, planning fails with a
structured issue before execution.

## Operations: data separately from execution

An operation has two distinct public concepts:

- `OperationDescriptor` is JSON-safe data: stable operation ID, semantic version, title,
  input/output kinds, deterministic traits, tile/halo requirements, and a JSON-safe parameter
  schema. Descriptors contain no functions, TypedArrays, class instances, or executable strings.
- `OperationProvider` is trusted executable code. It declares its provider ID and implementation
  version, the exact descriptor versions and semantics it supports, a cost estimate, and an
  execution factory. It is never serialized into a graph.

Parameter schemas should use a documented, project-owned JSON Schema subset sufficient for object,
array, number, integer, boolean, string, enum, required properties, bounds, and defaults. Supporting
an explicit subset keeps validation portable and avoids a runtime dependency. Unknown schema
keywords reject during registration instead of being ignored.

Descriptors and providers are registered into caller-owned instances. A registry constructor takes
an iterable of definitions and freezes the completed snapshot. Duplicate IDs and incompatible
versions reject atomically. There is no package-global mutable singleton, side-effect import, or
hidden auto-registration. Built-in pipeline definitions are an explicitly supplied list.

A permanent strict TypeScript provider defines the reference semantics and portable fallback for
every mature operation. Future WASM and WebGPU providers use distinct explicit imports and explicit
registration, mirroring the successful isolation of codec accelerators. They cannot replace or
weaken the reference implementation.

Provider choice has two phases:

1. Filter by exact semantic support: operation and version, sample/storage types, dimensions,
   layout, no-data and NaN behavior, edge and halo rules, output kind, precision, determinism,
   reproducibility policy, and available budget.
2. Compare an estimated complete cost: setup, host-to-provider transfer, compute, readback, retained
   and peak memory, expected tile reuse, and current cache residency. The cost-model version and the
   measurements used are recorded.

Automatic selection applies caller-supplied `maxRetainedBytes` and `maxPeakWorkingBytes` as hard
constraints before comparing elapsed cost. `OperationCostEstimate` reports retained, peak working,
transfer, and output bytes separately; bytes are not converted into arbitrary time penalties.

There is deliberately no `WebGPU > WASM > JavaScript` priority. TypeScript can win for a small tile,
WASM can win when conversion is already resident, and WebGPU can win only when enough compatible
work amortizes setup, transfer, and readback. A caller policy may exclude a backend or pin one, but
the default planner compares the whole operation.

The existing `ImageCodecAccelerator` remains unchanged. It wraps codecs and owns fallback internally;
an `OperationProvider` participates in graph planning and exposes semantic and cost information.
Making one interface serve both would either break the codec contract or hide the information the
analysis planner needs.

## Analysis graph and runtime

### Graph data

An `AnalysisGraph` is immutable JSON data containing:

- a graph schema version;
- source references and source identities;
- versioned operation nodes with validated JSON parameters;
- typed ports and edges;
- named ROIs with explicit dataset-axis coordinate systems;
- requested result nodes; and
- optional execution policy, including reproducibility requirements and provider pins.

Graphs contain no live results or cache entries. Results are immutable records keyed by graph node,
selection, source identity, operation version, and execution provenance. An ROI is application data,
not a crop operation hidden inside a provider. Pixel/index ROIs and physical-coordinate ROIs are
distinct, and a conversion requires known axis calibration.

Graph JSON has one versioned canonicalization algorithm: reject non-JSON values and non-finite
numbers, normalize omitted optional fields, sort object keys, sort ID-addressed collections by ID,
and preserve order only where the schema says order is semantic. The canonical bytes are suitable
for equality, cache keys, signing, and eventual hashing. They do not by themselves prove that two
providers produce equal numeric results.

During the unreleased alpha implementation, the graph schema, operation versions, canonicalization
algorithm, and their fixtures are provisional and may be rewritten together. The next versioned
release pins their first durable forms. From that release onward, changing one requires a new version
and the explicit migration behavior below.

Parsing validates one graph version exactly. `migrateGraph()` is an explicit operation that returns
a new graph plus a structured migration report. Execution never silently rewrites old parameters,
changes defaults, substitutes a newer operation version, or persists a migration. If a semantic
change cannot be represented mechanically, migration returns an issue requiring a human choice.

### Tile runtime

The tile runtime owns bounded tile scheduling, cache accounting, in-flight deduplication, and release
propagation. Planning stays in the analysis planner, and canonical-byte conversion stays in the
explicit `NumericTileSource` adapter; moving either into the runtime would mix policy or reader
concerns into a cache primitive. A `DerivedTileSource` consumes one exact provider selection already
made for its node; provider choice cannot vary by tile. Every tile request requires an `AbortSignal`; callers that do not need external
cancellation may pass a fresh non-aborted signal. Tile size, cache bytes and entries, key bytes,
queue length, and concurrent executable work have explicit limits. Reader/source-byte limits and
provider/result budgets remain enforced at their owning boundaries and feed the runtime's accounting
when known.

Cancellation stops new admissions, propagates to sources and providers, closes iterators, and
releases cached, in-flight, input, output, and provider resources. Cancellation and failure paths are
tested as strongly as success paths. Concurrency is an input to the scheduler, never an unbounded
`Promise.all()` over tiles.

The public lazy boundary is `TileSource`, not another `ScientificDataset` subtype. The existing
`NumericTileSource` request lacks source runtime identity, cache namespace/generation, priority, and
target layout, all of which are required before a safe cache key can be formed. An explicit
`numericTileSourceToTileSource()` adapter preserves the scientific source contract at the bottom,
while `DerivedTileSource` remains a descriptor-bearing lazy view for application execution. Composite
sources request dependencies through the runtime: the scheduler suspends their current permit while
a dependency runs and reacquires one before provider compute, preventing nested deadlock at a
concurrency limit of one without exposing queue internals.

Cache policy is explicit and local to a runtime instance. Source keys include the complete
reader/dataset/resource identity, generation, selected axes/indices/level/region, and target
storage. Strong reader evidence can reuse across reopened objects; weak evidence requires the same
explicit session; synthetic objects receive a context-instance scope. Derived identities use
domain `purejsimage.analysis-derived-dataset.v1` and hash source identity, operation/version,
canonical parameters, output port, provider/version/build, implementation version, and generation.
The runtime exposes at least hits, misses, admissions,
evictions, current bytes, high-water bytes, conversion bytes/time, and avoided source bytes.
Benchmarks must state tile dimensions, workload, cache budget, cold/warm state, and output
correctness. An optimization is accepted only when those measurements demonstrate the claimed
benefit.

## Reproducibility and source identity

Every operation node pins an operation ID and semantic version. Every result records the chosen
provider ID, provider implementation version, cost-model version, source identity evidence, graph
canonicalization version, and relevant runtime/device facts. Provider selection is therefore
auditable even when it is not pinned in advance.

Source identity uses a ladder so first display does not require reading and hashing a
multi-gigabyte source:

1. **Ephemeral identity:** a caller/session token plus object identity and byte length. It is valid
   only inside that workspace session.
2. **Metadata identity:** a locator with trustworthy metadata such as a strong HTTP ETag and length,
   or a local file handle with size and modification metadata. Weak HTTP validators and file names
   are recorded as weak evidence, not treated as content identity.
3. **Sampled fingerprint:** size plus versioned hashes of declared bounded regions such as headers,
   tails, and selected tiles. This improves collision resistance but is not a full content proof.
4. **Content identity:** a full versioned digest, computed lazily in the background or when a policy
   requires it.

Weak identities must not authorize cross-session or persistent cache reuse. When stronger evidence
arrives, the workspace records an explicit identity refinement and can re-key verified results; it
does not pretend that earlier results were created with the stronger identity.

The reproducibility request and result distinguish four levels:

- **Bit-exact:** the operation contract and selected provider guarantee identical output bytes for
  the recorded inputs and environment constraints.
- **Backend-stable:** the same provider implementation version and relevant runtime/device class are
  expected to repeat, but other conforming providers may differ.
- **Tolerance-based:** comparison uses recorded absolute, relative, and domain-specific tolerances.
- **Provider-pinned:** execution must use the named provider and implementation compatibility range;
  absence is an error rather than permission to fall back.

These dimensions are not a single ascending scale. A provider-pinned floating-point operation may
still be tolerance-based, while a portable integer reference operation may be bit-exact without a
provider pin. The result records both the requested policy and what was actually achieved.

## Application commands, scripts, and agents

UI controls, scripts, trusted plugins, and a future AI agent use the same machine-readable operation
descriptors, graph schema, validation, planner, and command API. There is no AI-only mutation path,
prompt-only operation, hidden registry, `eval`, `Function` constructor, or serialized code.

Commands operate on an immutable `WorkspaceSnapshot`. A command is JSON-safe data such as adding a
node, connecting ports, setting parameters, defining an ROI, or requesting a result. Applying a
command returns either a new snapshot and a structured change record or the unchanged snapshot plus
structured validation issues. Issues include stable codes, severity, JSON paths and graph IDs, and
human-readable messages, so the same response can drive forms, CLI output, plugins, and agent repair.

Graph mutation never executes work. After validating and reviewing a snapshot, the caller explicitly
requests planning and then execution. Execution receives the exact immutable snapshot or canonical
graph digest, an explicit registry and runtime policy, and an `AbortSignal`; it returns structured
progress, provenance, results, warnings, and failure issues. An append-only audit stream can record
commands and execution events without making the graph itself mutable.

### Extension trust boundary

Extension bundles are trusted in-process TypeScript/JavaScript for the first implementation. They
may register descriptors, providers, schemas, and commands only into a registry instance supplied by
the host. The host validates bundle IDs, versions, and declarations, but this is compatibility
validation—not a security sandbox. In-process code has the authority of the host realm.

The bundle descriptor ID is also its ecosystem namespace. Readers use the extension ID followed by
`/`; value types, operations, providers, migrations, and migrated operation IDs use the extension ID
followed by `.`. This keeps one trusted package from contributing unrelated IDs without introducing
a global mutable namespace owner.

A Worker or cross-origin iframe RPC boundary for untrusted extensions is future work. That boundary
will need a structured-clone-safe protocol, capability-scoped source/tile handles, transfer and copy
accounting, cancellation, quotas, timeouts, crash cleanup, and version negotiation. The in-process
registry must not be marketed as safe for untrusted code while that work remains unimplemented.

## Intended package boundaries

The public module graph should develop as follows:

- `purejsimage` and `purejsimage/browser` keep the current ordinary image API and behavior. No
  analysis module is imported from either root.
- `purejsimage/scientific` owns portable `ScientificDataset` descriptors, documents, registries,
  algorithms, and numeric tile contracts/conversion. Concrete readers live in
  `purejsimage/scientific/readers/{gsf,envi,fits,mrc,cbf,tiff,ome-tiff,aperio-svs,png,jpeg}`; the explicit
  `purejsimage/scientific/readers/all` entry is available when an application deliberately wants
  every reader. `purejsimage/scientific/node` remains the place for path-based helpers.
- `purejsimage/operations` exports JSON-safe descriptors and schemas, provider contracts,
  caller-owned registries, and built-in definitions that lower into existing validated pipeline
  constructors. PR 4 supplies provider mechanics and mocks, while PR 5 still owns real strict
  TypeScript scientific operation implementations.
- A future `purejsimage/analysis` entry exports graph parsing/canonicalization/migration, ROIs,
  results and provenance, planning, tile runtime, immutable workspace snapshots, and commands. It
  depends on `operations` and `scientific`, not on concrete readers or Node adapters.
- `purejsimage/extensions` contains trusted bundle composition and keeps those conveniences out of
  `operations` and future `analysis`. It is not a global registry or an implied sandbox. A future
  RPC package can be split again if its transport dependencies would enlarge this entry.

Every new entry receives browser typechecking, a browser bundle traversal that rejects `node:*`,
package export/type checks, and a real browser smoke test. Node-only helpers stay behind explicit
Node subpaths. WASM and WebGPU providers remain explicit optional subpaths and are absent from
default browser bundles.

The current `PipelineOperation` type is not promoted into `purejsimage/operations`. It represents a
linear image-to-encoded-image recipe and includes values such as a `Uint8Array` LUT that are not
JSON-safe. Keeping the names separate avoids implying that persisted analysis graphs can execute
arbitrary image pipeline stages or that changing the new graph engine is necessary to preserve
`resize().jpeg()`.

## Ten-PR implementation runbook

Each PR is independently reviewable and keeps `npm run check` as its final gate. A completed public
surface may be exported in that PR after focused compatibility and browser checks; it does not need
to wait for PR 10. Until the next actual version is published, those new contracts may still change
when the later work demonstrates a cleaner boundary. Proposed new paths are shown to make ownership
concrete; names can change during review without changing the layering.

| PR | Scope | Current files likely to change, plus proposed homes | Compatibility risk | Focused tests | Acceptance gate |
| --- | --- | --- | --- | --- | --- |
| 1 | Define `ScientificDataset` labeled-axis descriptors, replace the unreleased fixed-axis public contract, and migrate the first representative readers. | `src/scientific/dataset.ts`, `src/scientific/index.ts`, selected files under `src/scientific/formats/`; optionally a temporary internal migration bridge. | Current demos and tests must migrate with the intentional break; transitional code could outlive its purpose. | Contract tests using FITS, MRC, ENVI, and an irregular synthetic axis; affected scientific format and demo tests. | The new API is smaller than an adapter-based alternative; migrated readers have no legacy wrapper; temporary bridges are explicitly tracked for removal; `npm run browser:check`; `npm run check`. |
| 2 | Migrate the remaining scientific readers, remove transitional bridges, and require abort- and budget-aware scientific reads. | `src/scientific/formats/{fits,mrc,cbf,gsf,envi}.ts`, `src/scientific/ome-tiff.ts`, `src/scientific/{render,spectral,volume,classification}.ts`, `src/source.ts`, abort/limit helpers. | Partial reads or cancellation could leak blocks; format-specific metadata could be lost during migration. | Focused abort-before-read, abort-during-read, iterator-return, release, metadata, and byte-budget tests for contiguous and strided readers. | All readers use the ScientificDataset contract directly; no compatibility bridge remains; no read continues after observed abort; every yielded/rejected block is released; source-byte cap is enforced; `npm run check`. |
| 3 | Introduce `NumericTile`, validated one-time conversion, explicit caller-owned allocation, and the optional direct native tile-source capability. | `src/scientific/{numeric-tile,render,spectral,volume,classification}.ts`, `src/scientific/index.ts`, focused tests and benchmark. | Endianness, float16 expansion, uint64 precision, planar/interleaved strides, or ownership could change values. | Cross-sample-type golden tests, hostile stride/truncation tests, release-on-error tests, reference-vs-direct-source conformance, existing algorithm result suites. | Canonical block fixtures produce exact native values; no `uint64` number coercion; measured retained-byte bounds; `npm run browser:check`; `npm run check`. |
| 4 | Define JSON-safe operation descriptors and local registries; add provider mechanics, current pipeline lowering, trusted extension composition, and explicit public subpaths without implementing new scientific computation. | New `src/operations/{descriptor,registry,provider,builtins,index}.ts`, `src/extensions/index.ts`, `package.json`, browser/package/size scripts, focused tests, and trust-boundary docs. | Defaults or unknown-key handling could become persisted semantics; provider policy could imply a backend rank; extensions could be mistaken for isolation; ordinary pipeline behavior could drift. | JSON/hostile validation, registry isolation, provider cost/pin/release, IR parity, extension atomicity, strict package-consumer, and browser dependency-graph tests. | Descriptors/manifests contain only data; registries remain local; pipeline IR and fluent APIs remain unchanged; no import-time installation; new entries are browser-portable; `npm run check`. |
| 5 | Define bounded provider-neutral quantitative results, adapt existing scientific measurement without duplicate wrapper scans, and add the explicit analysis entry. | New `src/analysis/{result,scientific,index}.ts`; `src/scientific/render.ts`, scientific exports/tests, package/browser/type/size checks, and result docs. | Typed payload ownership or NaN/unit semantics could be ambiguous; generic adapters could reread planes; large results could be accidentally serialized as JSON. | Synthetic scalar/histogram/profile/table/collection validation, million-row columnar metadata, bounded summaries, legacy/generic differential measurements, cancellation/release, and package-boundary tests. | Result memory is bounded and accounted; legacy and generic outputs share one measurement execution; manifests contain schemas rather than payloads; the analysis entry is browser-portable and explicit; `npm run check`. |
| 6 | Add immutable graph JSON, canonicalization, source identities, explicit migrations, generic planning/execution/provenance, and revisioned commands. | `src/source-identity-contract.ts` and `src/source-identity.ts` beside the bottom-level source contract; new `src/analysis/{graph,canonical-json,migrations,planner,executor,workspace,controller}.ts`; source wrappers, HTTP/File adapters, extension composition, explicit analysis exports, docs, and package/browser checks. Source identity deliberately does not live under `analysis`, because `ImageSource` must not import upward into application code; normalization and hashing are re-exported from the explicit analysis entry so the root size budget stays intact. | Canonical bytes will become durable at release; weak identities could poison persistent caches; command convenience could execute implicitly; provider failures could leak values. | Property-order/hash invariance, graph limits/types/cycles, identity propagation and bounded hashing, migration paths, no-read dry runs, provider policies, releases/cancellation/concurrency, provenance, stale commands, extension atomicity, strict consumer types, and browser dependency checks. | Canonical behavior remains revisable until the release gate; weak identity stays explicitly weak; commands never execute; prepared DAG execution is bounded/cancellable and releases ownership; `npm run browser:check`; `npm run package:types`; `npm run check`. |
| 7 | Define calibrated ROI geometry, tile-local masks, deterministic line sampling plans, built-in ROI value types, and immutable workspace ROI commands. | New `src/analysis/{roi,roi-sampling}.ts`; `src/analysis/{workspace,controller,index}.ts`; operation value-type composition; scientific labeled-axis descriptors; package/browser checks, focused tests, and docs. | Pixel-boundary and pixel-center conventions could be mixed; non-monotonic calibration could be treated as invertible; masks could materialize a whole plane; ROI commands could blur graph mutation and execution. | Geometry/limit/canonical tests, ascending and descending coordinate conversion, 4D fixed indices, partition-invariant tile masks, concave polygons, nearest/bilinear line plans, stale commands, value-type registry isolation, and browser/package checks. | Coordinates and units are explicit; physical inversion rejects unsupported axes; masks stay tile-local; sampling plans read no pixels; commands remain immutable and never execute; `npm run browser:check`; `npm run package:types`; `npm run check`. |
| 8 | Build a bounded local tile runtime, adapt native scientific sources, and execute already planned providers as immutable halo-aware derived sources. | `src/analysis/{tile-runtime,tile-source,index}.ts`, `tests/analysis-tile-{runtime,source}.test.ts`, `benchmark/scientific/run-tile-runtime.ts`, package/type/browser checks, `docs/analysis-tile-runtime.md`, README, and this checklist. Scheduler and LRU mechanics stay private inside `tile-runtime.ts`; splitting files would expose no cleaner boundary at this size. | Double release, nested-scheduler deadlock, retained buffers, starvation, unbounded queues, weak-identity/key collisions, provider-key drift, or halo seams. | True LRU/budget/release, 1,500-task queue stress, cancellation races, in-flight sharing, priority aging, hostile keys/coordinates/accounting, provider fallback/pin/fingerprint, clipped halo partition invariance, dependency release, and queued invalidation. | Byte and concurrency high-water behavior stays within policy; nested reads work at concurrency one; failures and evictions release once; source/derived behavior and provider timing are measurable; package/browser/focused gates and `npm run check`. |
| 9 | Add the first strict TypeScript scientific analysis operations: dataset transforms, ROI-aware reductions, line profiles, threshold, Gaussian blur, capabilities, and data-driven workflows. | New analysis-owned built-in definition/provider modules because these operations depend upward on datasets, tiles, ROIs, results, and graph execution; analysis exports, focused tests, a blur benchmark, docs, and package/browser/size checks. `purejsimage/operations` remains the lower-level descriptor/provider contract and does not import analysis. | Numeric data could be routed through display pixels; transforms could materialize whole datasets; inferred descriptors could read pixels; ROI reductions or halos could vary by tile partition; graph execution could bypass local registries. | Arbitrary-axis/calibration/pushdown, sample-type, integer/no-data, deterministic reduction, ROI partition, line-profile, threshold exactness, blur seam/boundary/tolerance, cancellation/release, graph/provenance, command/capability, extension isolation, and ordinary-pipeline tests. | Every built-in is versioned and explicitly registered with the permanent reference provider; metadata-only inference reads no pixels; execution stays bounded and cancellable through NumericTiles and the tile runtime; the blur benchmark validates output before timing; package/browser/ordinary-image gates and `npm run check`. |
| 10 | Complete release-boundary hardening of the application platform and trusted extension boundary, and prove whole-platform ordinary-image/browser compatibility. | `package.json`, browser/package checks, project-contract tests, `src/index.ts`, `src/browser.ts`, `src/extensions/`, real browser tests, and version/changelog files only during an authorized release. | Provisional subpaths could still pull optional backends into browsers; root bundle or `resize().jpeg()` behavior could drift; contracts could be published prematurely; trust wording could overstate isolation. | Package consumers, bundle graphs, registry isolation, trust-label tests, current pipeline tests, scientific browser smoke, and canonical persisted-contract fixtures. | Transitional code is removed; release contracts and breaks are documented; root/browser exports exclude analysis/backends; existing `resize().jpeg()` and real Chromium scientific workflows pass; `npm run check`. |

New package subpaths and completed capabilities may land incrementally in the PR that makes them
usable. PR 10 is the release-readiness gate, not the first publication point. Repository exports
before that gate are provisional alpha contracts; an actual package release must not occur until the
whole exported surface passes the final browser, package, compatibility, and persisted-contract
checks.

The detailed PR 7 ROI runbook supplied after PR 6 supersedes the earlier coarse allocation of PR 7
to the tile runtime. That runtime moved to PR 8; PR 9 no longer owns the ROI primitives and instead
consumes them through the built-in analysis operations.

The detailed PR 9 built-in-operation runbook supplied after PR 8 supersedes that remaining coarse
persistence/audit allocation. PR 9 now proves the operation system against real scientific work.
The reusable JSON project envelope is specified by
[`docs/contracts/analysis-project-v1.md`](../contracts/analysis-project-v1.md). Full typed result
persistence and append-only audit storage remain intentionally deferred and are not implied by the
in-memory provenance delivered here.

## Decisions and rejected shortcuts

- **Keep `RasterBlock`; add `NumericTile`.** Renaming the existing type to “tile” would blur the
  portable byte contract with native compute ownership and create churn in all readers.
- **Replace the unreleased fixed-axis API cleanly.** Permanent compatibility adapters would preserve
  a contract that has never shipped and make every later call path harder to understand. Temporary
  internal migration code is acceptable only when it keeps reader PRs reviewable and has an explicit
  removal point.
- **Do not turn the image executor into the graph executor.** The current executor contains valuable
  image-specific crop, scaled-decode, orientation, normalization, and encoding logic. A generic DAG
  would make those optimizations less obvious and put stable image behavior at risk.
- **Do not reuse the codec accelerator contract.** Its explicit registration is the right precedent;
  its whole-codec wrapping and internal fallback are the wrong granularity for operation planning.
- **Do not promise transparent reproducibility.** Canonical JSON, versioned operations, and provider
  records make runs auditable. Numeric equivalence still depends on the operation's declared class
  and recorded provider/runtime facts.
- **Do not treat quick source identity as content identity.** Fast first display and durable cache
  reuse are separate goals; the identity ladder must make that distinction visible.
- **Do not call trusted extension registration a sandbox.** Isolation begins only when execution is
  moved behind a capability-limited Worker or iframe protocol and that protocol is tested as a
  security boundary.

## Approved implementation decisions

The maintainer approved the following decisions on 2026-08-12:

1. the `ScientificDataset` public name, `schemaVersion: 1`, labeled-axis selection model, and clean
   replacement of the unreleased fixed-axis dataset contract when that reduces complexity;
2. the `NumericTile` ownership and storage mapping, especially float16 expansion and exact uint64
   handling;
3. separation of analysis operations from both current `PipelineOperation` and
   `ImageCodecAccelerator`;
4. the JSON-schema subset, operation versioning rules, canonical graph format, and explicit migration
   policy, with those contracts becoming durable only at the next versioned release;
5. the source identity ladder and prohibition on persistent reuse under weak identity;
6. the semantic filter and measured total-cost provider policy, including recorded provider and
   implementation versions;
7. the four reproducibility classifications and bit-exact cross-provider claims only when proven by
   conformance tests;
8. caller-owned registries, trusted in-process extension wording, and the Worker/iframe security
   boundary remaining future work;
9. the proposed `scientific`, `operations`, `analysis`, and optional `extensions` package ownership;
   and
10. the ten-PR order, incremental landing of completed exports, freedom to revise unreleased alpha
    contracts between PRs, and final hardening only at the next authorized versioned release.

## Application-platform implementation checklist

### Tile execution convergence and public entry organization

- [x] Replace caller-owned operation-working reservations with lexical
      `withOperationWorkingBytes()` scopes and diagnostic disposal liveness.
- [x] Key source tiles by complete reader/dataset/resource identity when available, with explicit
      weak-session and synthetic-instance fallbacks.
- [x] Give every built-in lazy dataset a deterministic derived identity under
      `purejsimage.analysis-derived-dataset.v1`, including provider and implementation identity.
- [x] Route threshold through the provider-aware pointwise tile-kernel path.
- [x] Route Gaussian blur through the provider-aware neighborhood tile-kernel path.
- [ ] Migrate resample as the next neighborhood kernel; its current bounded lazy implementation is
      retained in this checkpoint.
- [ ] Define the first provider-aware dataset-reducer kernel around projection; projection currently
      remains a bounded reducer with lexical scratch accounting.
- [x] Keep crop and slice as lightweight coordinate views with stable derived identities.
- [x] Keep statistics, histogram, and line profile on the result-reducer path.
- [x] Publish the bounded geo-raster primitive follow-up after its package and browser gates pass:
      parsed band math, normalized difference, linear combination, subtraction, terrain derivatives,
      regional statistics/histograms, line profiles, explicit target-grid resampling, and
      caller-supplied inverse reprojection are implemented as JSON-safe plans over bounded
      `NumericTile` inputs. The downstream virtual-layer integration remains release-gated.
- [x] Add the raster-focused `purejsimage/geo` package boundary over the existing scientific dataset,
      numeric-tile, and target-grid contracts. Keep GeoTIFF and Zarr implementations in their current
      lower layers, publish an initially empty explicit geo reader set, and enforce scientific-to-geo,
      reader, browser, parser-export, packed-consumer, and package-subpath boundaries.
- [x] Define the durable Geo raster model and zero-copy scientific adapter: rich CRS evidence,
      affine grid geometry, source-defined levels, component bands, first-class non-spatial axes,
      bounded pixel and world views, lazy coordinates, typed conversion loss, and deterministic
      validation. Prove COG-like 2D and time/band/Y/X cube shapes without adding GeoZarr parsing.
- [x] Publish the GeoTIFF geo reader over the existing scientific TIFF document and native raster
      path. Normalize GeoKeys, tiepoints, CRS and vertical evidence, per-level geometry, bands,
      nodata, and JSON-safe structural and range-read diagnostics without adding another decoder.
- [x] Consolidate target-grid alignment, pluggable coordinate transforms, bounded inverse-mapped
      reads, antimeridian refusal, and existing raster analysis operations under `purejsimage/geo`
      without adding a projection dependency or another raster engine.
- [x] Expose exact 64-bit nodata in the public reprojection policy, plan, and provenance contracts.
      Validate canonical decimal strings against the active int64 or uint64 sample type and reject
      values that cannot be represented without rounding.
  - Result: `GeoReprojectionNoData` now includes the public `integer64` string variant. Source
        overrides, output fills, canonical plans, and tile provenance preserve full-range values,
        while the existing number-based `RasterNoData` contract remains unchanged for shared raster
        analysis operations.
- [x] Extract the released OME-Zarr storage, v2/v3 metadata, array, chunk, codec, and sharding engine
      into one internal generic Zarr substrate. Preserve OME-Zarr imports and behavior, provide
      HTTP, local-directory, ZIP, and caller-supplied object stores below domain interpretation, and
      prove that future GeoZarr code does not need OME-NGFF parsers.
  - Result: one `src/zarr` substrate now owns root discovery, metadata, arrays, chunk and shard
        decoding, codecs, HTTP Range, directory, ZIP, bounded caches, diagnostics, cancellation, and
        close propagation. Scientific compatibility wrappers preserve the existing OME-Zarr APIs.
        The 146-test Zarr, OME-Zarr, ZIP, and surface-format subset, packed consumer, browser graph,
        docs build, and focused real-Chromium OME-Zarr File workflow pass. The complete 1,958-test
        suite passes with one worker; the ordinary parallel run reached 1,956 passes and only hit
        existing five-second JPEG progressive and TIFF LERC load-sensitive timeouts, both of which
        pass in isolation.
- [x] Add the read-only, version-aware GeoZarr `proj`, `spatial`, and `multiscales` metadata layer
      over extracted v2 or v3 attributes. Pin the official convention UUIDs, v0.1 schemas,
      specifications, tag commits, and fixture sources; preserve bounded future metadata; and keep
      chunk reads, CRS transformation, and a full GeoZarr reader out of scope.
  - Result: `purejsimage/geo/conventions/geozarr` now matches the three Pilot conventions by
        permanent UUID, pins their v0.1 URLs and tag commits, normalizes v2 and v3 attributes through
        one path, and composes group, direct-child, and per-level CRS and grid evidence. Strict and
        compatibility modes retain typed version, schema, inheritance, transform, bounds, and path
        diagnostics without opening a store or chunk. The 59 focused convention, geo-boundary,
        Zarr-boundary, and package-contract tests pass. The packed declaration and browser consumer,
        browser graph, documentation and metrics checks, and complete `npm run check` gate pass with
        1,974 tests and 3 intentional skips.
- [x] Publish the read-only GeoZarr geo reader over the generic Zarr substrate and pinned convention
      metadata. Keep multiscale and multidimensional reads lazy, use the existing scientific and
      numeric-tile adapter, support HTTP, local-directory, ZIP, regular chunks, and supported v3
      shards, and expose bounded structural and I/O diagnostics without listing remote stores.
      Result: the portable and Node-specific public entries share the generic v2/v3 metadata,
      object-store, chunk, shard, codec, cache, and lifecycle implementation with OME-Zarr. Bounded
      discovery follows declared multiscale assets or caller-supplied candidate paths. Native views
      retain labeled non-spatial dimensions and read only intersecting chunks or shards. Focused
      GeoZarr, convention, substrate, OME-Zarr, architecture, package-consumer, and Chromium checks
      pass. The complete `npm run check` gate passes with 1,984 tests and 3 intentional skips.
- [x] Add contained geo readers for world-file TIFF, JPEG, and PNG images, georeferenced ENVI, Esri
      ASCII Grid, and SRTM HGT. Reuse the existing image and ENVI decoders, normalize every format to
      the shared lazy `GeoRasterDataset`, preserve bounded companion and source access, and state
      sequential ASCII limitations explicitly.
  - Result: world-file and PRJ sidecars use exact caller-supplied, local sibling, or bounded HTTP
        resolution; ENVI keeps the released BSQ, BIL, and BIP data path; ASCII Grid enforces file,
        row, token, and memory limits; and HGT accepts only exact standard dimensions plus valid tile
        names or explicit coordinates. Focused format, architecture, package-consumer, browser, and
        full repository gates are recorded with this change.
- [x] Add a browser-native classic NetCDF reader for CDF-1 and CDF-2 plus a bounded rectilinear CF
      subset. Preserve native samples and selectable non-spatial dimensions, use exact or
      range-backed source reads, and reject CDF-5, HDF5-backed NetCDF4, irregular affine fitting,
      and curvilinear misrepresentation. Complete focused, packed-consumer, browser, docs, and full
      repository gates before marking this item complete.
  - Result: the portable reader publishes one lazy Geo dataset per regular CF raster variable,
        keeps record, time, vertical, band-like, ensemble, and custom dimensions selectable, and
        reads native fixed or record data through bounded `ImageSource` regions. Focused parser,
        reader, architecture, and package-contract coverage passes 52 tests. Independently generated
        SciPy 1.18.0 CDF-1 and CDF-2 files match affine, metadata, record selection, and sample
        values. The 632-file packed consumer, focused real-Chromium `File` workflow, browser graph,
        generated docs, package metrics, and size checks pass. The complete repository gate passes
        167 files and 2,015 tests with 3 intentional skips.
- [x] Generate geo compatibility claims, fixture coverage, and selective-access benchmark evidence
      from executable repository contracts. Keep tested, fixture-limited, metadata-only,
      recognized-unsupported, unavailable, and intentionally out-of-scope states distinct. Run the
      required geo benchmark against deterministic local range and object-store servers, retain
      boundedness tests and opt-in live-result provenance, and publish full and compact JSON outputs
      for the website.
  - Result: one checked source now generates the README summary, full Markdown matrix, public JSON,
        compact website data, and test expectations for eight geo format profiles and seventeen
        capabilities. Six correctness-gated workloads record first-tile I/O, cache, memory, level,
        chunk, shard, and reprojection evidence. The 14 focused manifest, corpus, benchmark, live
        record, and hostile-input tests pass. The complete `npm run check` gate passes package,
        documentation, browser, formatting, and 2,029 tests with 3 intentional skips.
- [x] Add the `/geo/` documentation showcase over public package subpaths, with deterministic COG and
      GeoZarr worker labs, bounded package-native analysis, current-state code generation, generated
      capability filtering, direct-browser safety boundaries, and required local browser coverage.
  - Result: `/geo/` now runs deterministic range-backed COG and multidimensional GeoZarr fixtures in
        dedicated workers, exposes level-aware source and transfer telemetry, supports bounded band
        mapping, point sampling, normalized difference, hillshade, statistics, and line profiles,
        and renders the generated eight-format capability manifest. Generated examples compile
        through packed public exports. Eighteen required tests pass in Chromium, Firefox, and WebKit,
        with six public-source cases skipped unless explicitly enabled. The complete `npm run check`
        gate passes 171 files and 2,029 tests with 3 intentional skips.
  - Showcase usability hardening: boundary pans and zooms no longer start no-op worker reads, cached
        renders identify that no network transfer was needed, short cached work does not flash the
        loading overlay, and the live viewport coordinates, analysis band mapping, active result,
        and source attribution remain visible. The final page section now provides a source-aware
        public TypeScript example that follows the active COG or GeoZarr viewport. Kentucky opens at a more useful overview, while a
        public-domain USGS 3DEP Grand Canyon elevation COG provides a real Hillshade example. The
        GeoTIFF reader now derives overview transforms when an IFD repeats CRS keys without a model
        transform. Hillshade admits its required one-pixel source border without weakening the
        196,608-pixel output limit, with deterministic GeoTIFF and browser regressions. Elevation
        previews now exclude numeric nodata sentinels from auto contrast and show the active display
        range and hidden nodata count, preventing valid DEMs from appearing as a blank white canvas.
        Zoom-in anchors follow the visible data footprint across overviews, while empty pans report a
        clear no-data state.
  - Review hardening validation: clean-source browser builds resolve the worker's public package
        imports through repository-only aliases. Integer reprojection requires explicit
        representable output nodata, nearest-neighbor reads preserve exact signed and unsigned
        64-bit samples, and bilinear 64-bit input is rejected. CRS definition state is independent
        from inferred coordinate-system type, provider-created transforms are disposed on failed
        resolution, and GeoZarr level downsample uses declared scale or comparable affine bases.
        Generic Zarr telemetry now measures logical chunks, outer shard accesses, unique shard
        objects, index reads, and payload ranges. The 69 focused tests pass with one intentional
        skip. Eighteen required Geo showcase tests pass in Chromium, Firefox, and WebKit with six
        opt-in public cases skipped. The packed consumer contains 636 files, the clean-source browser
        graph passes, and the complete `npm run check` gate passes 171 files and 2,035 tests with 3
        intentional skips.
- [x] Harden the installed-package Geo consumer with deterministic range-backed GeoTIFF and
      multidimensional GeoZarr workflows. Prove public scientific identity, numeric tile runtime,
      target-grid canonicalization, identity and caller-provider reprojection, request cancellation,
      exact cleanup, and a browser module Worker bundle without private source imports or Node
      built-ins.
  - Result: the clean consumer installs the exact packed tarball and imports `purejsimage/geo`,
        `/geo/browser`, `/geo/readers/geotiff`, and `/geo/readers/geozarr`. Its deterministic COG and
        GeoZarr proof covers structural inspection, overview and band selection, time and band axis
        selection, bounded reads, stable and invalidated resource identity, the numeric tile runtime,
        target-grid canonicalization, both reprojection paths, cancellation recovery, and exact
        release and close counts. The 636-file package consumer builds a 1,246,800-byte browser
        module Worker without Node built-ins or private source imports. The complete repository gate
        passes 172 test files and 2,039 tests with 1 file and 6 cases intentionally skipped.
- [x] Split the public API into `purejsimage/analysis`, `/results`, `/roi`, `/runtime`, and `/project`
      with checked-in export manifests and independent browser/size gates.
- [x] Implement the [whole-slide scientific bridge](./whole-slide-scientific-bridge.md) with
      explicit resolution-level operation semantics so graphs, provenance, cache identity, and
      calibrated ROIs agree on the analyzed pyramid level.

This is the authoritative progress log for the application-platform program. Update it in the same
change as the work it tracks. A checked item means its implementation and stated verification are
complete; merging, committing, publishing, or releasing still requires the authorization applicable
to that action.

The detailed PR 1 prompts were supplied after the architecture approval. They originally assumed a
permanent fixed-axis/scientific compatibility period. The later approved alpha policy supersedes that assumption:
the unreleased fixed-axis API may be replaced when that produces cleaner code. Temporary adapters
remain an implementation option, not a compatibility requirement. Preserve the prompts' substantive
parity, metadata, laziness, release, cancellation, and bounded-memory acceptance criteria whichever
migration path is chosen.

### Completed design work

- [x] Prompt 0: inspect the current architecture and write this application-platform checkpoint.
- [x] Record the ten maintainer decisions, including the revised alpha release and incremental export
      policy.
- [x] Add this checklist and the repository-level pointer in `AGENTS.md`.

### PR 1: labeled-axis scientific dataset

- [x] Prompt 1.1: add the ScientificDataset contracts and validation.
  - [x] Re-read `AGENTS.md`, record HEAD/status, and inspect the current dataset, raster, scientific
        algorithm, test, and export surfaces without disturbing user changes.
  - [x] Define `ScientificAxisDescriptor` with stable IDs; names; semantic kinds; positive lengths;
        units; and explicit index, linear, finite numeric lookup, or string-label coordinates.
  - [x] Define `ScientificComponentDescriptor` for samples stored together at one selected
        coordinate, keeping independently selectable spectral bands as axes.
  - [x] Define `ScientificResolutionLevel` without assuming that only X and Y change in a pyramid.
  - [x] Define the JSON-safe `ScientificDatasetDescriptor`, including sample type, components,
        optional levels/no-data, typed metadata, and explicit read capabilities.
  - [x] Define `ScientificPlaneReadRequest` with ordered horizontal/vertical axis IDs, explicit fixed
        selections, optional region/level, and `AbortOptions`-style cancellation.
  - [x] Define lazy `ScientificDataset` reads that return `AsyncIterable<RasterBlock>` and keep graph
        and operation types out of the data-plane PR.
  - [x] Add bounded validators/normalizers for duplicate or empty IDs, hostile lengths, calibration,
        coordinate lengths, levels, components, axes, fixed indices, singleton normalization, and
        selected-level regions.
  - [x] Validate JSON-safe metadata, rejecting unsupported values, cycles, and non-finite numbers
        without repeatedly copying large coordinate storage or overstating nested immutability.
  - [x] Add synthetic X/Y, X/Y/Z, X/Y/channel/time, X/Y/energy, 4D-STEM, nonlinear-coordinate, and
        malformed/request-validation tests.
  - [x] Export only stable scientific types/utilities; add no dependency, codec, Node-only path, global
        registry, or full-frame buffering.
  - [x] Run focused Vitest tests, `npm run typecheck`, `npm run lint`, and `npm run format:check`;
        review `git diff --stat`.
  - Result: 28 ScientificDataset contract tests and 92 affected scientific tests pass; browser and packed-declaration
    checks also pass. The fixed-axis API remains untouched pending Prompt 1.2. The full repository
    check reaches Vitest with 970 passing tests and the same three unrelated AVIF Sharp-oracle hash
    failures recorded before Prompt 1.1; the hostile-source phase is not reached after that failure.

- [x] Prompt 1.2: resolve the old/new dataset migration boundary.
  - [x] Re-read repository instructions and inspect all Prompt 1.1 changes and current status.
  - [x] Choose and document the cleaner migration: temporary lossless adapters or direct replacement
        of the unreleased fixed-axis contract. Do not add a permanent 0.9.x compatibility layer by
        default.
  - [x] If a fixed-axis-to-scientific bridge is useful, preserve X/Y/Z/C/T mapping, calibration, channel and
        spectral metadata, sample/no-data/source metadata, resolution selection, lazy blocks, exact
        coordinates/values, release callbacks, and abort propagation.
  - [x] If a scientific-to-fixed-axis bridge is useful, allow only truthful X/Y plus optional Z/C/T mappings and
        reject arbitrary axes such as scanX/scanY/kx/ky rather than flattening or relabeling them.
  - [x] Provide one internal normalization path only if it removes real duplication; keep conversion
        work outside per-sample hot loops.
  - [x] Add parity tests for uint8, uint16, float32, planar/interleaved layouts, calibration/channel
        metadata, releases, aborts, and unsafe 4D-STEM reverse mapping where an adapter exists.
  - [x] Run focused migration and affected scientific tests, `npm run typecheck`, `npm run lint`, and
        `npm run format:check`; review `git diff --stat` and record any intentional API break.
  - Result: the temporary bridge uses explicit `toScientificDataset()` and
    `toMultidimensionalRasterDataset()` adapters plus one internal dataset-form guard shared by
    algorithm boundaries. fixed-axis-to-scientific keeps the original `RasterBlock` object, data, coordinates,
    layout, and release callback; maps logical channels to typed axis entries; and forwards
    cancellation through the now abort-aware V1 request. Known pyramid geometry must be supplied
    explicitly because V1 does not describe level dimensions. scientific-to-fixed-axis accepts only literal spatial
    `x`/`y`, optional spatial `z`, channel or spectral `channel`, optional `time`, one stored
    component, and metadata representable as a flat string record; richer axes, components, or
    metadata are rejected rather than discarded. The fixed-axis interface is deprecated as a
    temporary alpha bridge, not promised through a permanent 0.9.x window. The 40 focused scientific/adapter
    tests and 176 affected scientific/reader tests pass, as do typecheck, lint, and formatting.

- [x] Prompt 1.3: make existing scientific algorithms labeled-axis aware and close PR 1 scope.
  - [x] Re-read repository instructions and inspect every accumulated PR 1 change before editing.
  - [x] Use thin normalization at algorithm boundaries; do not fork fixed-axis/scientific implementations or make
        hot sample loops polymorphic.
  - [x] Resolve stable axis IDs once for rendering, measurement, statistics, histograms, spectral
        selection/composites/ratios, volume slicing/projection, and classification where applicable.
  - [x] Require explicit semantic axes and precise errors for operations such as reductions; never
        guess an arbitrary dimension's meaning.
  - [x] Preserve physical coordinates and units on derived datasets and preserve bounded streaming
        behavior without new full-frame materialization.
  - [x] Prove shared generic measurement/rendering for X/Y, X/Y/Z with an explicit reduction axis,
        X/Y/energy, and scanX/scanY/kx/ky selections. Prove legacy behavior only if the migration
        decision retains that API.
  - [x] Update this architecture document with the implemented boundary and public documentation
        with a synthetic labeled-axis construction/render example.
  - [x] Run the full scientific test subset, `npm run browser:check`, `npm run package:types`, and
        `npm run check`; fix only failures caused by PR 1 and record unrelated failures separately.
  - [x] Review final `git diff --stat`; document the public scientific API, deferred assumptions, and ordinary
        image-pipeline regression result.
  - Result: render and measurement resolve one scalar plane before entering the existing row scans,
    so legacy and labeled callers share statistics, histograms, range measurement, relief, and pixel
    mapping without polymorphism in sample loops. Labeled spectral selection, rendering, composites,
    integration, and ratios require an explicit spectral-axis ID. Labeled slices preserve the two
    selected axes; projections require an explicit reduction-axis ID and retain only bounded output
    rows and one contributing plane region at a time. ENVI classification stays format-specific
    until `ScientificDataset` has a generic categorical metadata contract. The 180-test scientific/reader subset and
    a 78-test ordinary pipeline/JPEG/PNG subset pass; browser and packed-declaration checks pass. The
    repository-wide check has 984 passing tests and stops on the same three unrelated 12-bit AVIF
    Sharp-oracle hash mismatches from the earlier baseline, so the hostile-source phase is not
    reached.

### PR 2: scientific reader and document registry

- [x] Prompt 2.1: add portable resource, reader, document, probe-budget, and local registry
      contracts.
  - [x] Re-read repository instructions, record HEAD/status, and inspect `ImageSource`, source
        sessions, HTTP range behavior, scientific Node adapters, OME-TIFF, ScientificDatasets, existing
        format opens, exports, and representative tests.
  - [x] Define runtime-neutral `ScientificResource`, normalized companion requests/resolvers, and
        `ScientificOpenContext` for single- and multi-resource formats without filesystem or path
        traversal assumptions in portable code.
  - [x] Define JSON-safe `ScientificReaderDescriptor` data separately from executable
        `ScientificReader` implementations, including bounded probes and explicit open calls.
  - [x] Define `ScientificDocument` with cheap metadata, stable dataset summaries containing
        labeled-axis descriptors, lazy `openDataset(id)`, and an optional explicit close hook.
  - [x] Implement a caller-owned `ScientificReaderRegistry` with immutable enumeration, duplicate
        ID/version rejection, deterministic confidence ordering, explicit-reader selection, and
        clear no-match/ambiguity errors.
  - [x] Implement a session-correct, abort-aware probe-limited `ImageSource` wrapper enforcing total
        bytes and read-count budgets without allowing a probe to consume the full source.
  - [x] Add mock-reader tests for ordering/confidence, ambiguity, duplicates, explicit selection,
        byte/read budgets, cancellation, multi-resource contexts, and summary enumeration without
        pixel reads.
  - [x] Export only stable portable contracts; add no globals, side-effect registration, Node
        built-ins, codecs, plugin/graph APIs, runtime dependencies, or full-frame reads.
  - [x] Run focused tests, typecheck, lint, and formatting; record `git diff --stat` and exact probe
        budget semantics.
  - Result: detection probes readers sequentially in registration order against one shared default
    budget of 32 readers, 32 non-empty reads, 32 companion resolutions, 65,536 logical bytes, and
    16,384 logical bytes per read. Reservations occur before underlying I/O; sources must return the
    exact admitted length; overlapping and repeated reads count again; primary and companion
    resources share the ledger; and zero-length or wholly out-of-range reads do not consume it.
    Explicit reader selection bypasses probing. The 38 focused registry and dataset tests pass with
    typecheck, lint, and formatting.

- [x] Prompt 2.2: adapt GSF, MRC/CCP4, and CBF/imgCIF.
  - [x] Re-read instructions/status and inspect accumulated Prompt 2.1 changes plus each existing
        parser, dataset, fixture, metadata model, and error contract.
  - [x] Add explicitly registered, stable/versioned first-party readers reusing existing parsers and
        dataset implementations without duplicate decoding paths.
  - [x] Use small byte-based probes; treat extensions/media types only as confidence hints that
        cannot override contradictory bytes.
  - [x] Expose one stable lazy ScientificDataset summary per document, preserving calibration, units,
        component/channel/no-data, detector, and typed format metadata.
  - [x] Preserve existing `openGsf`, `openMrc`, and `openCbf` exports and behavior; avoid payload
        decoding during probe and summary listing; propagate release and cancellation.
  - [x] Test extension-free detection, misleading extensions, metadata-only summaries, value parity,
        lazy region reads, malformed/truncated error categories, and one registry containing all
        three readers.
  - [x] Run focused format/registry tests, typecheck, lint, and formatting; record each reader's
        exact maximum probe reads and `git diff --stat`.
  - Result: `purejsimage/gsf`, `purejsimage/mrc`, and `purejsimage/cbf` reuse the existing open
    functions and lazy datasets, enrich their scientific descriptors with typed format metadata, and expose
    one stable dataset each. Extensions and media types only raise an already byte-confirmed match
    from 0.99 to 1. Each probe performs exactly one logical read: GSF reads 26 bytes, MRC reads 8
    bytes at offset 208, and CBF reads at most 64 bytes. The 37 focused adapter, registry, and format
    tests pass with typecheck, lint, and formatting.

- [x] Prompt 2.3: adapt FITS, OME-TIFF, and ENVI without losing rank or companions.
  - [x] Re-read instructions/status and inspect accumulated reader/document contracts and the three
        existing format implementations.
  - [x] Expose every supported FITS image HDU with a stable dataset ID and labeled axes that preserve
        source rank, axis metadata, units, and deterministic fallback IDs without payload decoding.
  - [x] Expose every OME image/series with stable IDs while preserving XYZCT labels, channels,
        calibration, pyramids, and TIFF profile behavior without parsing/decoding every plane.
  - [x] Pair ENVI headers/data through `ScientificCompanionResolver` for header-primary and
        data-primary contexts, with explicit missing/ambiguous errors and no portable filesystem
        assumptions.
  - [x] Preserve ENVI wavelength/FWHM/names/interleave/classification/map metadata as typed values
        and keep existing portable and Node conveniences unchanged.
  - [x] Add browser-neutral in-memory companion tests, Node path tests, multi-HDU/multi-series
        enumeration, arbitrary-rank FITS, stable-ID, lazy-summary, cancellation, and probe-limit
        coverage.
  - [x] Run affected format/registry tests, browser check, typecheck, lint, and formatting; record
        unmappable metadata rather than guessing and review `git diff --stat`.
  - Result: FITS exposes stable `hdu-N` datasets and uses a slice primitive to preserve arbitrary
    NAXIS rank without changing the legacy `openImage()` limit; CTYPE/CUNIT and complete linear WCS
    triples become labeled coordinates, while all original cards remain typed metadata. OME-TIFF
    exposes stable `image-N` datasets and carries common declared SubIFD pyramid geometry into `ScientificDataset`.
    ENVI supports header-primary and named data-primary contexts through role-based companion
    resolution and retains spectral, classification, interleave, and tokenized map-info values.
    No coordinate transform is inferred from incomplete FITS WCS cards, and free-form ENVI map-info
    tail fields remain strings when they are not numeric. The 144 affected tests, typecheck, lint,
    formatting, and browser check pass.

- [x] Prompt 2.4: add the explicit scientific library facade, capability enumeration, adapters,
      docs, and final gate.
  - [x] Re-read instructions/status and inspect every accumulated PR 2 change before editing.
  - [x] Implement `createScientificLibrary({ readers })` with explicit registration, normal or
        explicitly selected opening, frozen JSON-safe capabilities, and iterable composition for
        future trusted bundles.
  - [x] Keep any optional first-party bundle explicit and tree-shakeable; include no experimental
        reader silently and perform no network work or hidden registration on import.
  - [x] Add a Node path-to-context helper and a browser `File` companion resolver behind their
        respective platform boundaries.
  - [x] Update scientific exports, package/type/browser checks, API docs, a concise registry guide,
        and this architecture document.
  - [x] Add an external-style package type test registering a reader subset, opening in-memory
        bytes, enumerating summaries, and lazily opening a ScientificDataset without `src/` imports.
  - [x] Run package types, browser check, the full scientific subset, and `npm run check`; record
        unrelated failures separately.
  - [x] Review final `git diff --stat`, public exports, bundle/tree-shaking implications, and prove
        root/browser imports do not register scientific readers.
  - Result: `createScientificLibrary({ readers })` owns one isolated registry and returns frozen
    JSON-safe reader and resource-pattern capabilities. `createScientificPathContext()` remains in
    `purejsimage/scientific/node`; `createScientificFileContext()` and the File resolver remain in
    `purejsimage/scientific/browser`. Consumers import individual reader entries so bundlers can
    eliminate unselected formats under `sideEffects: false`; an explicit `readers/all` entry exists
    only for applications that deliberately choose the complete reader set.
    Root and browser imports neither reach scientific modules nor register readers. The 229-test
    scientific/format subset, packed external declaration consumer, browser check, typecheck, lint,
    and formatting pass. The normal suite has 1,007 passing tests and only the same three unrelated
    12-bit AVIF Sharp-oracle hash failures. A separate hostile-source invocation reached the same
    unrelated failures; `npm run check` itself stops on them before its hostile-source phase.

### PR 3: native numeric tile layer

- [x] Prompt 3.1: implement `NumericTile` and one-time canonical-byte conversion.
  - [x] Re-read repository instructions, record HEAD/status, and inspect raster validation,
        scientific sample loops, buffer ownership patterns, representative tests, and benchmark
        conventions without disturbing user changes.
  - [x] Define native numeric arrays and tiles with coordinates, dimensions, sample type,
        components, layout, element strides, data, and exactly-once release semantics.
  - [x] Preserve exact `uint64` values, promote `float16` to `Float32Array` by default, and support
        preserve-type or checked explicit target conversion without silent precision loss.
  - [x] Convert canonical big-endian `RasterBlock`s once, with safe byte-sized zero-copy views,
        host endianness detected once, one selected monomorphic kernel per block, correct padding and
        subarray offsets, cancellation, and optional caller-owned reusable storage/allocation.
  - [x] Add exhaustive sample-type, endian, layout, padding, offset, hostile block, precision,
        float16, cancellation, allocation, and release tests.
  - [x] Run focused tests, typecheck, lint, and formatting; record `git diff --stat` and exactly which
        conversions are zero-copy.
  - Result: `NumericTile` uses the native typed-array class for every current sample type, with
    canonical `float16` promoted to `Float32Array` and `uint64` retained in `BigUint64Array`.
    Preserved `uint8` and `int8` are zero-copy when no destination/allocator is requested. Wider
    preserved types are zero-copy only on an aligned big-endian host; the normal little-endian path
    performs one canonical-to-native conversion. Explicit target conversion is checked for range
    and precision. Row/plane padding, unaligned subarrays, hostile lengths, cancellation, reusable
    storage, allocator ownership, and exactly-once releases are covered by the focused suite.

- [x] Prompt 3.2: add `NumericTileSource` and the direct-provider escape hatch.
  - [x] Define a labeled-plane-aligned tile request/source contract and exact declared native tile
        semantics without format checks or global registration.
  - [x] Add a permanent lazy, region-bounded `ScientificDataset` conversion adapter and resolver
        that prefers a semantically exact direct source and otherwise falls back cleanly.
  - [x] Propagate abort signals, source sessions, and releases; convert each block at most once per
        consumer pass; expose only stable low-level contracts and cache-lifetime hooks.
  - [x] Prove direct/fallback metadata and value parity, provider decline/fallback, laziness, and
        identical browser/Node behavior with synthetic tests.
  - [x] Run focused tests, typecheck, browser check, lint, and formatting; document how a future WASM
        reader opts in without application changes.
  - Result: `scientificDatasetToNumericTileSource()` is the permanent conversion path and
    `resolveNumericTileSource()` selects a dataset's local direct source only when its declared
    source/native types, component count, layout, and requested target support match. Unsupported
    target requests fall back before invoking the direct provider. No format checks, registry, or
    cache were added. A future WASM reader attaches the same explicit capability to its dataset;
    application code and selection requests do not change.

- [x] Prompt 3.3: move scientific hot paths to native tiles and benchmark the result.
  - [x] Migrate rendering, spectral, volume, classification, and shared sample hot paths to consume
        native tiles while resolving sample/layout/component/strides once per tile.
  - [x] Preserve public outputs, no-data/non-finite behavior, legacy behavior, bounded cancellation,
        and release ownership; retain Float64 only for numerically sensitive accumulation.
  - [x] Add differential statistics, percentile, histogram, rendering, spectral, ratio, slice,
        projection, tile-shape, and padding tests against canonical behavior.
  - [x] Add and run a correctness-gated focused benchmark reporting conversion, post-conversion
        computation, throughput, and honest retained tile storage without claiming unsupported
        speedups.
  - [x] Document the byte/tile boundary and direct-provider option, run the scientific suite,
        relevant benchmark, browser check, package types, and full repository check, and record any
        justified remaining per-sample `DataView` path.
  - Result: labeled rendering and reductions consume `NumericTileSource`; fixed-axis compatibility
    paths convert their selected `RasterBlock` stream once because the old interleaved-component
    selection cannot be represented as one scientific axis index. Hot loops resolve layout/component
    strides once per tile and retain Float64 only for statistics, reductions, derived output, or the
    three-row relief window. Remaining per-sample `DataView` writes serialize derived datasets back
    to the canonical `RasterBlock` API; `src/raster.ts` retains its ordinary-image portable display
    conversion to avoid a dependency from the byte layer up into scientific tiles. The 229-test
    scientific/format suite and 118-test hostile focused suite pass, as do browser, package-type,
    typecheck, lint, and formatting gates. The correctness-gated 1024x256 uint16 benchmark (30
    measured iterations) recorded 11.633 ms conversion, 16.932 ms post-conversion computation,
    28.565 ms total, 275.315 million samples/second, a 524,288-byte peak live tile, and zero
    allocator-accounted bytes after release; no comparative speedup is claimed. The full suite has
    1,033 passing tests and only the same three unrelated 12-bit AVIF Sharp-oracle hash failures, so
    `npm run check` stops before its repository-wide hostile-source phase.

- [x] December 14, 2026. [Node 26 sample conversion](../node-26-improvements.md).
  - Retain float32 storage for half samples. Native and portable reads agree on all 65,536
    binary16 inputs. Reuse eligible buffers only after release within one read. Held and late
    blocks, caller allocation and evidence accounting keep their existing contracts.
  - Keep XISF registration explicit. Test hex and base64 independently with and without native
    methods. Focused checks passed on Node 22, 24 and 26, in restricted local processes, and
    in Chromium, Firefox and WebKit including workers. The full repository check passed.
    Managed Lambda and arm64 measurements remain open. No release or public API change.

- [x] December 14, 2026. [Second Node 26 pass](../node-26-improvements.md#second-round-december-14-2026).
  - Compute dataset range and basic statistics in one bounded scan. The 1 MP NPY case
    needed 34 reads, down from 66. Histogram and percentile behavior stayed the same.
  - Expand DICOM entries on first use and merge overlapping HTTP byte ranges as reads
    finish. Keep the XISF reader opt-in and limit native base64 decoding to 1 MiB when
    the existing fallback is available.
  - Focused checks passed on Node 22, 24 and 26, in restricted local processes and in
    Chromium, Firefox and WebKit. Both benchmark lanes typechecked and the full repository
    check passed. Managed Lambda benchmarks are deferred. No release or public API change.

### PR 4: operation descriptors, providers, and trusted extension bundles

The supplied PR 4 runbook pulls the provider contract forward from the original PR 5 boundary and
trusted bundle composition forward from PR 10. This does not pull actual scientific operation
implementations or release hardening forward: PR 5 still owns the permanent strict TypeScript
reference implementations, and PR 10 still owns final compatibility/security wording and release
gates.

- [x] Prompt 4.1: define JSON-safe value types, ports, parameter schemas, operation descriptors, and
      bounded validation.
  - [x] Re-read instructions, record HEAD/status, and inspect pipeline validation, fluent APIs,
        executor planning, codec/accelerator boundaries, scientific APIs, errors, exports, and tests.
  - [x] Define extensible namespaced/versioned value types and ordered operation ports without a
        closed extension-hostile TypeScript union.
  - [x] Define compact number, integer, boolean, string, enum, object, and bounded-array schemas with
        defaults, required/closed objects, finite/range/length limits, and JSON-safe UI metadata.
  - [x] Define plain-data operation descriptors with stable ID/version, category/tags, ports,
        parameters, execution characteristics, reproducibility class, defaults, and deprecation.
  - [x] Return all safely discoverable structured issues under strict nesting/key/array/value limits;
        reject unknown fields, invalid defaults, duplicate ports, non-JSON values, unsafe versions,
        and non-namespaced extension IDs.
  - [x] Add hostile/schema/extension tests, representative resize and histogram JSON, and run focused
        tests, typecheck, lint, and formatting.

- [x] Prompt 4.2: add immutable caller-owned operation and value-type registries.
  - [x] Keep descriptors plain while definitions own semantic normalization, shape inference, and
        lowering hooks; add no executable pixel/tile work to descriptors.
  - [x] Support exact ID/version lookup, multiple versions, deterministic enumeration, duplicate and
        built-in collision rejection, frozen snapshots, and independent registries.
  - [x] Make bundle composition atomic and bounded by caller-supplied operation/version/schema/byte
        limits; expose JSON-safe descriptor-only capabilities.
  - [x] Test duplicates, versions, ordering, atomic failure, normalization, serialization, limits,
        and registry isolation; run focused/type/lint/format gates.

- [x] Prompt 4.3: add the executable provider contract and conservative runtime selector.
  - [x] Separate provider identity/preparation, exact implementation support, cost estimation,
        execution, output ownership, and provenance fingerprint from descriptors and definitions.
  - [x] Implement explicit async preparation and reference-only, conservative automatic,
        allow-list, and exact-pin policies with deterministic ties and clean unavailable/decline
        fallback.
  - [x] Compare setup, transfer, compute, readback, retained-memory, and confidence rather than
        ranking provider kinds; enforce bit-exact conformance, tolerance recording, and pinned
        failure semantics.
  - [x] Test preparation, decline/fallback, pins, costs, ties, cancellation, failure releases, and
        isolated runtimes; run focused, browser, type, lint, and format gates.

- [x] Prompt 4.4: describe and lower existing fluent operations without rewriting execution.
  - [x] Define built-in descriptors/definitions for orientation/metadata, crop, resize, window, LUT,
        rotate, flip/flop, and every currently supported fluent encoder.
  - [x] Reuse existing validated constructors as the single validation truth and lower definitions to
        the current efficient `PipelineOperation` IR outside hot loops.
  - [x] Preserve every fluent method/overload, error contract, immutable chain, crop/scaled-decode
        pushdown, codec registration, and encoder behavior without requiring a registry.
  - [x] Add machine-readable built-in capabilities plus valid/invalid IR parity, output parity, and a
        no-per-pixel-registry guard; run pipeline/executor tests, relevant benchmark/guard, browser,
        type, lint, and format gates.

- [x] Extend the ordinary resize and PNG descriptors with the delivery options.
      The JSON schema uses separate `position` and `focalPoint` fields for
      gravity and coordinates. Both lower to the fluent resize position.
      PNG exposes `optimize` and `quantize`. The attention preview stays
      outside graph execution in the optional smart crop entry.

- [x] Prompt 4.5: add explicit trusted extension bundles, manifests, public entries, and final gate.
  - [x] Define versioned explicit bundles containing readers, value types/definitions, operation
        definitions, providers, and future migration metadata with atomic cross-registry validation.
  - [x] Reject collisions and API-version mismatch; produce deterministic plain-data manifests for
        extensions, readers, value types, operations, and prepared providers.
  - [x] Require every contribution to remain under its extension ID: dotted IDs use the extension
        ID plus `.`, reader IDs use the extension ID plus `/`, and operation migrations may only
        target operations in that same namespace.
  - [x] Add no discovery, dynamic import, scanning, eval, `Function`, or auto-install behavior;
        document trusted in-process execution and future permissioned Worker/iframe RPC honestly.
  - [x] Add portable `purejsimage/operations` and `purejsimage/extensions` entries, package/browser/
        size/docs/architecture guards, and an external strict consumer composing a representative
        reader, custom value type, operation definition, and reference provider.
  - [x] Run package types, browser check, operation/extension suites, and `npm run check`; report
        public exports, trust boundary, bundle impact, diff stat, and proof default imports install
        nothing.
  - Result: focused operation, extension, pipeline, transform, metadata, and package-contract suites
        pass. Strict packed-package compilation and browser graph checks pass; the default root graph
        contains no operation or extension module. Standalone measured entries are 40.0 KiB minified
        (10.7 KiB gzip) for operations and 40.1 KiB (11.0 KiB gzip) for extensions. The full suite
        has 1,047 passing tests; `npm run check` is blocked only by the same three unrelated expanded
        12-bit AVIF Sharp-oracle hash mismatches recorded by PR 3. A root-owned local npm cache also
        requires the documented isolated-cache environment when running the package-type step on
        this workstation.

### Remaining implementation PRs

### PR 5: generic quantitative result types

The supplied PR 5 replaces the earlier placeholder that assigned this number to strict TypeScript
operation implementations. Defining provider-neutral semantic outputs first is the cleaner
dependency order. The permanent reference implementations remain required, but move to a later
operation PR after their input and result contracts exist.

- [x] Prompt 5.1: define bounded, columnar, provider-neutral result models.
  - [x] Inspect current plane measurements, histograms, percentiles/statistics, spectral and
        classification outputs, operation value types, package boundaries, and representative tests.
  - [x] Define scalar, explicit-edge histogram, multi-series profile, columnar table, and small named
        collection payloads with stable namespaced value type IDs and no provider fields.
  - [x] Separate JSON-safe descriptors/summaries from typed in-memory payloads; support practical
        numeric arrays, bit-packed booleans/validity, bounded UTF-8 strings, and categories.
  - [x] Add strict limits and validation for lengths, rows, monotonic edges, finite/NaN policy,
        units, metadata, category/string sizes, collection breadth/depth, and total retained bytes.
  - [x] Add bounded JSON-safe summaries with schema, units, dimensions, finite ranges, capped
        columnar previews, and explicit memory accounting without base64 or typed-array JSON.
  - [x] Add hostile synthetic and million-row tests proving columnar validation does not allocate
        row objects; run focused type/lint/format gates and document memory formulas.

- [x] Prompt 5.2: adapt existing scientific measurements without breaking callers.
  - [x] Keep `measureScientificPlane()` and `ScientificPlaneMeasurement` source-compatible while
        adding a generic result path and a combined legacy-plus-generic result.
  - [x] Reuse one underlying measurement execution for both wrappers; preserve bounded percentile
        sampling, Welford population deviation, no-data/invalid counts, explicit ranges, and units.
  - [x] Represent histogram edges explicitly and reuse count storage without an unnecessary copy;
        retain the NumericTile scan path, cancellation, and release propagation.
  - [x] Add legacy/generic differential coverage for all statistics, percentiles, histograms,
        no-data, explicit ranges, tiled reads, cancellation/releases, and bounded retained memory.
  - [x] Run affected scientific, browser, type, lint, and format gates; record any previously
        ambiguous legacy field semantics.

- [x] Prompt 5.3: register result value types and finish the public analysis boundary.
  - [x] Add explicit built-in result value-type definitions/registry construction and ensure
        capability manifests contain result schemas but never payloads.
  - [x] Export only results, validators, summaries, memory accounting, and scientific adapters from
        `purejsimage/analysis`; keep graphs, ROIs, tile runtime, and persistence formats out.
  - [x] Add a custom namespaced result extension example that cannot replace built-ins, plus docs
        explaining provider neutrality and why large results are not silently JSON encoded.
  - [x] Update exports, external package compilation, browser graph checks, size reporting, docs,
        and the architecture status/table/checklist.
  - [x] Run package types, browser check, result/scientific suites, and `npm run check`; report public
        exports, measured size, example bounded summary, diff stat, and unrelated failures.

  - Result: `purejsimage/analysis` now exposes five provider-neutral result kinds, strict bounded
        validators, aggregate retained-buffer accounting, capped JSON-safe summaries, explicit local
        value-type registration, and one-execution adapters for legacy and scientific plane
        measurements. Statistics and histograms share a NumericTile pass; direct-tile regression
        coverage confirms the dataset-range/statistics/render workflow now performs three reads and
        releases all nine emitted tiles instead of four reads and twelve releases. The packed strict
        consumer, browser graph, lint, formatting, 111-test scientific/result subset, and 85-test
        hostile-source subset pass. The analysis entry measures 52.8 KiB minified (14.4 KiB gzip,
        13.0 KiB Brotli). The full suite has 1,056 passing tests; `npm run check` remains blocked only
        by the same three unrelated expanded 12-bit AVIF Sharp-oracle hash mismatches recorded by
        PRs 3 and 4.

### PR 6: analysis graph, source identity, provenance, and command API

- [x] Prompt 6.1: add the versioned semantic graph contract.
  - [x] Define graph inputs, exact operation references, named edges/outputs, normalized parameters,
        labels outside semantic hashing, structured issues, and bounded `AnalysisLimits`.
  - [x] Validate exact operation versions, named ports, value-type compatibility, parameters,
        cycles, limits, and stable topological order against an explicit registry.
  - [x] Add canonical JSON and browser-compatible domain-separated SHA-256 hashing; document every
        hashed and excluded field.
  - [x] Test ordering, key-order equivalence, cycles, hostile graph bounds, ports, parameters,
        versions, hashes, types, browser graph, lint, and formatting.

- [x] Prompt 6.2: add a non-blocking source identity ladder.
  - [x] Define strong content, versioned remote, weak local-file, and per-instance session identities
        with explicit strength/stability semantics.
  - [x] Propagate identities through source wrappers; expose immutable HTTP validators; recognize
        browser `File` metadata safely; reuse file stat metadata and accept explicit memory identity.
  - [x] Add opt-in bounded, cancellable, progress-reporting SHA-256 source hashing without full-file
        buffering or a runtime dependency.
  - [x] Test propagation, validators/change detection, File/Blob/Memory/FileSource behavior,
        cancellation, bounded reads, source/browser checks, types, lint, and formatting.

- [x] Prompt 6.3: add explicit migrations and non-executing planning/dry-run APIs.
  - [x] Register exact operation and graph-schema migration steps locally; inspect deterministic
        plans and apply them explicitly with revalidation and rehashing.
  - [x] Reject missing, ambiguous, cyclic, and downgrade paths; compose trusted extension migration
        contributions atomically without silent validation/hash migration.
  - [x] Validate bound inputs, resolve definitions, infer metadata-only shapes, prepare only allowed
        providers, and return deterministic JSON-safe plan costs, identities, warnings, and unknowns.
  - [x] Keep `validateGraph`, `planGraph`, and `dryRun` separate; test provider policies,
        determinism, unresolved estimates, no pixel reads, migration chains, and rehashing.

- [x] Prompt 6.4: add generic orchestration, provenance, immutable commands, and the facade.
  - [x] Execute planned DAGs with bounded concurrency, deterministic dependencies, cancellation,
        contextual failures, no hidden retry, and last-consumer intermediate release.
  - [x] Record graph/input/operation/parameter/provider/library/reproducibility provenance while
        keeping timing and warnings outside semantic graph hashing.
  - [x] Add immutable revisioned workspaces and JSON-safe versioned commands with stale-revision
        checks; command validation/application remains pure and never executes providers.
  - [x] Expose capabilities, operation description, commands, validation, planning, dry-run,
        execution, and cancellation through one runtime-neutral controller; document trusted
        in-process authority and no AI-only privilege.
  - [x] Update analysis/extension/package/browser/docs contracts and run focused suites plus
        `npm run package:types`, `npm run browser:check`, and `npm run check`.

  - Result: `purejsimage/analysis` now exposes bounded canonical graph validation and hashing,
        source identity and opt-in streaming SHA-256, explicit migration plans, metadata-only
        planning/dry runs, generic cancellable DAG execution with provenance, immutable revisioned
        commands, and one controller facade. The unreleased scientific `identityHint` duplicate was
        removed in favor of the source-owned protocol. A lightweight internal identity contract
        keeps ordinary root behavior under its unchanged 60 KiB budget (59.9 KiB measured), while
        normalization, hashing, and the 105.4 KiB analysis graph runtime remain in the explicit
        analysis entry. Strict package types, browser checks, formatting, lint, 90 focused tests,
        and 923 hostile-source tests excluding AVIF pass. The full suite has 1,082 passing tests;
        `npm run check` remains blocked only by the same three unrelated expanded 12-bit AVIF
        Sharp-oracle hash mismatches recorded by PRs 3 through 5.

### PR 7: ROI geometry and sampling

- [x] Prompt 7.1: define versioned ROI geometry and calibrated coordinate conversion.
  - [x] Define JSON-safe point, line segment, polyline, rectangle, ellipse, polygon, and `RoiSet`
        contracts with stable IDs, axis IDs, fixed non-plane indices, coordinate space, and optional
        non-semantic style/label metadata.
  - [x] Normalize and validate geometry against labeled scientific axes with explicit limits for
        ROI count, points, magnitude, nesting, metadata bytes, duplicate IDs, and fixed indices.
  - [x] Implement pixel-center/boundary semantics, exact linear calibration, monotonic ascending or
        descending lookup inversion, unit checks, bounding boxes, plane clipping, and canonical ROI
        JSON.
  - [x] Test every geometry, 4D fixed indices, calibration and unit errors, hostile limits,
        canonical serialization, and pixel-center semantics.

- [x] Prompt 7.2: add tile-local masks and deterministic line sampling plans.
  - [x] Generate bounded tile-local rectangle, ellipse, and even-odd polygon masks with explicit
        origin, dimensions, stride, ownership, clipping, and partition-invariant pixel-center rules.
  - [x] Reject holes and area-mask requests for point/line/polyline geometry; precompute polygon
        scanline state per tile with no per-pixel object allocation.
  - [x] Generate bounded nearest and bilinear line/polyline plans with pixel- or calibrated
        physical-distance spacing, coordinates and units separate from future sampled values, and
        no dataset reads.
  - [x] Test edges on centers, concavity, ellipse boundaries, clipping/off-image cases, tile-size
        invariance, ascending/descending physical axes, interpolation weights, limits, and aborts.

- [x] Prompt 7.3: integrate ROI value types and immutable workspace commands.
  - [x] Register stable built-in ROI and ROI-set value-type descriptors through explicit local
        registry construction and protect core semantics from extension replacement.
  - [x] Extend immutable workspaces and the controller with versioned add/update/remove/replace ROI
        commands, expected-revision checks, structured paths, and JSON-only capability schemas.
  - [x] Test command-only creation/editing, mock operation binding, graph/workspace canonicalization,
        stale and invalid edits, registry isolation, and the absence of implicit execution.
  - [x] Update analysis exports, strict package types, browser checks, documentation, examples, and
        this checklist; explicitly defer brushes, 3D geometry, boolean algebra, collaboration, and
        visual styling systems.

  - Result: `purejsimage/analysis` now exports immutable ROI/ROI-set contracts, calibrated
        coordinate conversion, canonical storage and quantitative JSON, tile-local area masks, and
        deterministic line sampling plans. ROI state is edited through the same revisioned command
        API as graphs; planning validates bound ROI values through explicitly constructed local
        value-type registries, while execution remains a separate call. The 69-test focused
        analysis/operation suite, strict package types, browser checks (1,782,761-byte bundle),
        documentation build, formatting, and lint pass. The root entry remains 59.9 KiB minified;
        the explicit analysis entry is 132.1 KiB. The hostile-source suite excluding AVIF has 949
        passing tests. The full suite has 1,108 passing tests; `npm run check` remains blocked only
        by the same three unrelated expanded 12-bit AVIF Sharp-oracle hash mismatches recorded by
        earlier PRs.

### PR 8: lazy tile runtime, scheduler, and cache

The detailed PR 8 runbook keeps scheduler mechanics behind the public `TileRuntime` and `TileSource`
boundary. Applications need explicit request policy, invalidation, metrics, and ownership—not queue
node manipulation—so lower-level scheduling remains private unless implementation experience proves
an external contract necessary.

- [x] Prompt 8.1: add tile addressing, bounded cache ownership, and shared-request scheduling.
  - [x] Define canonical bounded tile addresses/requests with source identity, axis/fixed-index
        selection, level, region, priority, namespace, and optional target native semantics.
  - [x] Implement a local byte- and entry-bounded true LRU with exact typed-array plus auxiliary
        accounting, source/derived namespaces, explicit invalidation, and exactly-once release.
  - [x] Implement bounded deterministic priority scheduling with FIFO ties, starvation prevention,
        cancellation before/during execution, shared in-flight computation, and per-consumer
        ownership without double release.
  - [x] Stress LRU order/accounting/replacement, isolated runtimes, duplicate requests, partial/all
        cancellation, priorities, starvation, failures, and release behavior.

- [x] Prompt 8.2: add immutable derived tile sources, semantic keys, halos, and generations.
  - [x] Key derived tiles by source runtime identity, node semantic hash, normalized parameters,
        plane/level/region, execution fingerprint, and provider identity where numerics can differ;
        exclude labels and timestamps.
  - [x] Add a lazy `DerivedTileSource` over selected operation implementations that requests only
        bounded source regions, keeps source/derived caches distinct, propagates aborts, and releases
        every input/intermediate/output correctly.
  - [x] Declare parameter-dependent directional halos and boundary mode, clip expanded reads, retain
        only requested output pixels, and prove output is invariant across tile partitions.
  - [x] Add explicit namespace/generation/predicate invalidation for future mutable data without a
        resident dirty buffer, global observer, or hidden event bus.
  - [x] Test provider fingerprints, semantic keys, allowed fallback versus pin behavior, halo
        clipping/seams, cancellation, releases, and generation invalidation.

- [x] Prompt 8.3: add honest runtime metrics, hostile coverage, public APIs, and benchmark evidence.
  - [x] Expose resettable/optional JSON-safe per-runtime metrics for cache, source/derived bytes,
        queue/task states, in-flight requests, requested/produced bytes, provider-reported timing,
        and time to first completed tile, labeling estimates versus measured values.
  - [x] Reject hostile coordinate/dimension/key/queue inputs and test cancellation races, throwing
        providers/releases, source identity changes, and invalidation of queued work.
  - [x] Add a correctness-gated benchmark for uncached first, cached repeat, neighboring, and
        halo-derived tiles; report timings without claiming process peak memory.
  - [x] Export only the stable runtime/source/request/metrics/invalidation contracts from
        `purejsimage/analysis`; update packed types, browser checks, docs, examples, and this log.
  - [x] Run benchmark, focused graph/provider/tile tests, package/browser gates, and `npm run check`;
        record default byte/concurrency limits and prove import creates no cache or worker.

  - Result: `purejsimage/analysis` now exports canonical bounded tile requests, an explicit local
        `TileRuntime`, `TileSource`, a `NumericTileSource` adapter, and immutable halo-aware
        `DerivedTileSource`s over already planned providers. The 32 MiB/1,024-entry cache and
        four-task/4,096-queue scheduler create no global state or import-time work; dependency permit
        suspension prevents nested-source deadlock even at concurrency one. Eighteen focused tile
        tests cover true LRU ownership, a 1,500-task queue, cancellation races, hostile keys and
        accounting, semantic/provider/generation keys, fallback/pin behavior, clipped halo
        partition invariance, provider failures, and invalidation. The focused
        analysis/operation/source-identity suite, strict packed types, browser checks (1,782,761-byte
        bundle), docs, formatting, and lint pass. The correctness-gated 1,024 x 1,024 float32 fixture
        measured 2.023 ms uncached, 0.152 ms cached, 0.333 ms neighboring, and 8.428 ms halo-derived
        on this run; these are local wall-clock measurements, not process peak memory. The hostile
        suite excluding AVIF has 967 passing tests. The full suite has 1,126 passing tests;
        `npm run check` remains blocked only by the same three unrelated expanded 12-bit AVIF
        Sharp-oracle hash mismatches recorded by earlier PRs.

### PR 9: initial built-in analysis operations

The detailed PR 9 runbook replaces the earlier persistence/audit placeholder. Scientific built-ins
belong in the analysis entry because their implementations depend on `ScientificDataset`,
`NumericTile`, ROI, result, graph, and tile-runtime contracts. The lower `operations` entry continues
to own only generic descriptors, definitions, providers, and registries.

- [x] Prompt 9.1: crop, resample, arbitrary-axis slice, and projection.
  - [x] Add stable versioned descriptors, schemas, metadata-only descriptor inference, and strict
        reference implementations through explicit registries and providers.
  - [x] Preserve arbitrary labeled axes, components, sample/no-data semantics, units, calibration,
        non-selected axes, cropped linear origins, and lookup-coordinate subsets.
  - [x] Push crop/slice regions into lazy source reads; keep arbitrary-axis and projection work
        bounded without materializing an N-dimensional dataset.
  - [x] Define nearest/bilinear and min/max/mean output sample-type rules explicitly; use safe
        accumulators and deterministic no-data/non-finite behavior.
  - [x] Prove arbitrary axes, pushdown, calibration, tile partition invariance, integer precision,
        cancellation/release, graph execution, and inference without pixel reads.

- [x] Prompt 9.2: ROI-aware statistics, histogram, and calibrated line profile.
  - [x] Add stable descriptors, schemas, value-type ports, inference, and reference provider
        implementations returning provider-neutral result values.
  - [x] Stream deterministic tile-local ROI reductions with Welford statistics, explicit empty and
        invalid/no-data behavior, bounded percentiles, and no full-plane mask.
  - [x] Produce explicit-edge bounded histograms with underflow/overflow and explicit or validated
        automatic range; make any required second pass visible and cache-aware.
  - [x] Use bounded ROI line/polyline plans for nearest/bilinear component profiles in pixel or
        calibrated physical distance.
  - [x] Prove brute-force parity, concave and partitioned ROIs, fixed indices, physical coordinates,
        cancellation/release, summaries, provenance, and future-provider conformance.

- [x] Prompt 9.3: threshold and Gaussian blur as the halo proof.
  - [x] Add bit-exact uint8 threshold semantics with explicit comparison and no-data/non-finite
        policies, and a tolerance-declared Float32 Gaussian blur.
  - [x] Precompute `ceil(3 * sigma)` separable kernels and mappings; support clamp, mirror, and
        validated constant boundaries without per-pixel allocation or full-frame intermediates.
  - [x] Integrate halo and scratch-memory estimates with tile execution and retain only requested
        output pixels.
  - [x] Prove threshold exactness, blur tile invariance/seams, boundaries, impulse/constant images,
        sigma limits, cancellation/releases, graph execution, and provider decline/fallback.
  - [x] Add and run a correctness-gated representative multi-tile blur benchmark, recording honest
        timing, tile/cache dimensions, retained bytes, and the declared comparison tolerance.

- [x] Prompt 9.4: capabilities, commands, extension example, documentation, and final gate.
  - [x] Expose an explicit built-in operation/value-type bundle and reference provider with no
        package-global registration or import-time work.
  - [x] Exercise public capabilities, schema normalization, immutable commands, validation, dry-run,
        explicit execution/cancellation, bounded summaries, reference-provider pinning, and
        provenance without private operation calls or DOM state.
  - [x] Add a trusted custom pointwise extension example using the same descriptor/provider
        contract, with no acceleration claim or hidden registration.
  - [x] Update package types, browser/size guards, API/architecture docs, generated references if
        appropriate, ordinary image examples, and the deferred list including FFT and
        materials-specific algorithms.
  - [x] Run package/browser gates, all affected operation/graph/ROI/tile and ordinary-pipeline tests,
        relevant benchmarks, and `npm run check`; record diff stat, public versions, command/dry-run/
        provenance evidence, bundle impact, sample-type rules, reduction order, percentile policy,
        blur tolerance, and unrelated failures.

  - Result: `purejsimage/analysis` now exposes nine version-1 scientific operations through one
        explicit built-in registry/value-type/provider bundle: crop, resample, arbitrary-axis slice,
        projection, threshold, Gaussian blur, ROI statistics, histogram, and calibrated line
        profile. Descriptor inference is metadata-only; execution stays lazy over NumericTiles and
        bounded runtime reads. ROI reductions are global-row-major, statistics use Welford
        accumulation, large percentile requests use a bounded deterministic row-major reservoir,
        and automatic histograms declare their cache-aware second pass. Gaussian blur uses
        `ceil(3 * sigma)`, bounded separable Float64 scratch, Float32 output, and absolute/relative
        tolerances of `1e-5`/`1e-6`. The correctness-gated 1,024 x 1,024 sigma-3 benchmark measured
        292.581 ms per run locally, zero constant-field error, a 1,494,048-byte planner estimate,
        and 9,296,672 retained cache bytes; these are tile/cache and wall-clock measurements, not
        process peak memory. Strict packed types, browser checks, docs, format, lint, 102 focused
        analysis/operation/extension tests, and 25 ordinary pipeline/browser-runtime tests pass.
        The root entry remains 59.9 KiB minified; the explicit analysis entry is 229.1 KiB (61.9 KiB
        gzip, 52.1 KiB Brotli). The full and hostile-source runs each have 1,144 passing tests and
        remain blocked only by the same three unrelated expanded 12-bit AVIF Sharp-oracle hash
        mismatches documented by earlier PRs. The first unscoped `npm run check` attempt also
        encountered the machine's root-owned npm cache; the isolated-cache rerun passed that step
        and reached only those known AVIF failures.

### PR 10: external materials spike, package hardening, and release candidate

- [x] Prompt 10.1: make an installed npm tarball the only supported external-integration boundary.
  - [x] Extend the automated package consumer to run `npm pack --ignore-scripts`, install that exact
        tarball in a clean temporary project, and clean up on success or failure without invoking
        recursive `prepack` checks.
  - [x] Compile strict TypeScript against the documented root, browser, scientific,
        scientific/node, operations, analysis, extensions, pathology, and HTTP-range subpaths.
  - [x] Bundle a browser entry and Worker entry from installed package exports and reject every Node
        built-in in either portable graph.
  - [x] Execute an in-memory scientific-reader, dataset, graph, ROI, tile, operation, result, and
        provenance workflow entirely from the installed tarball.
  - [x] Add negative checks proving private/unexported imports fail and Node-only scientific helpers
        cannot enter the browser bundle.
  - [x] Integrate the fixture into `npm run check`; run the fixture, package types, browser check,
        and full check; record package contents and any unrelated failures.

  - Result: `package:types` is now the single packed-consumer gate. It packs with lifecycle scripts
    disabled into an isolated temporary npm cache, verifies the 376-file manifest contains every
    documented application entry and no `src/` files, installs the exact tarball with no package
    lock, and removes the consumer on every exit. Strict declarations and a live installed-package
    GSF to NumericTile to ROI-statistics workflow pass, including reference-provider and source
    identity provenance. Browser and Worker bundles are 361,576 and 277,727 bytes locally and
    contain no Node built-ins. Negative bundles reject `purejsimage/src/...` and the Node path helper
    under a browser target. Standalone package, browser, type, lint, and format gates pass. The full
    check reaches 1,150 passing tests and stops on the same three unrelated expanded 12-bit AVIF
    Sharp-oracle hash mismatches recorded before PR 10, so its hostile-source phase is not reached.

- [x] Prompt 10.2: add correctness-gated application-level benchmarks.
  - [x] Measure document detection, summary enumeration, first numeric tile, first display tile,
        HTTP-range requests/bytes, source and derived cache behavior, ROI statistics, line profile,
        threshold, Gaussian blur, and validation/planning/provider preparation.
  - [x] Cover a large scalar plane, arbitrary-axis 4D-STEM data, a range-backed TIFF/WSI workflow,
        and representative MRC, CBF, and GSF documents without silently downloading whole sources.
  - [x] Separate cold and warm/setup and compute measurements; record environment, provider,
        correctness, bytes, cache metrics, wall time, and bounded working-set evidence without
        labeling retained-cache counters as process peak memory.
  - [x] Emit reproducible JSON and Markdown, use deterministic inputs and only generous catastrophic
        regression gates, document invocation and interpretation, and run the narrow benchmark gate.

  - Result: `bench:application-platform` now correctness-gates a deterministic 1,024 x 1,024 scalar
    analysis fixture, scanX/scanY/kx/ky 4D-STEM selection, generated GSF/MRC/CBF documents, and the
    committed 1,938,955-byte Aperio fixture through `HttpRangeSource`. The recorded local WSI run
    fetched 300,556 bytes in six range requests, not the whole source. The cache probe retains
    65,536 bytes in each source and derived class and observes one cold miss plus one warm hit per
    class. The local reference provider measured ROI statistics at 276.918 ms cold/41.343 ms warm,
    line profile at 27.934/11.643 ms, threshold tile at 19.747/1.038 ms, and a 256-square sigma-3
    blur tile at 31.311/15.602 ms; these are environment-labeled wall-clock samples, not release
    budgets. Exact constant-field blur, bounded result kinds, nondegenerate threshold output,
    document/tile checksums, provider provenance, and no-whole-download assertions gate every
    report. JSON and Markdown artifacts, invocation guidance, three-decimal application timings,
    provider/setup/planning fields, and explicit cache-not-peak-memory wording are checked in. The
    narrow benchmark and typecheck pass.

- [x] Prompt 10.3: create the separate installed-tarball materials application spike.
  - [x] Create a separate repository outside this workspace, record its initial cwd/status and tool
        versions, and install only the exact packed PureJsImage tarball with no workspace link,
        source import, GitHub dependency, or alias.
  - [x] Use strict vanilla TypeScript and Vite unless the public contracts demonstrate a concrete
        reason for another stack; keep Canvas/UI work on the main thread and readers, controller,
        graph, tile runtime, operations, and results in a Worker.
  - [x] Define a versioned JSON-safe Worker protocol with transferable buffers, task IDs,
        cancellation, structured errors, capability snapshots, and immutable command traffic.
  - [x] Add file selection, remote HTTP-range input, capability/dataset/canvas placeholders, an
        event log, and a deterministic synthetic Worker workflow test.

  - Result: `/Users/ard/projects/PureJsImage-materials-spike` is an independent Git repository
    created from a strict vanilla TypeScript/Vite 8.2.1 template under Node 24.16.0/npm 11.13.0.
    Its lockfile resolves `purejsimage` only from the copied
    `.packages/purejsimage-0.9.0.tgz`; there is no workspace, GitHub, alias, source, or private dist
    import. The main thread owns controls, event log, and Canvas. A module Worker owns six explicitly
    registered readers, documents/datasets, source identities, the analysis controller/workspace,
    operation bundle, tile runtime, results, and provenance. Protocol v1 uses discriminated JSON
    envelopes, task IDs, cancellation, structured errors, capability snapshots, immutable
    `AnalysisCommand` payloads, and transferred RGBA buffers. Local companion sets, remote
    `HttpRangeSource`, synthetic GSF, capabilities, datasets, rendering, and synthetic analysis are
    wired through public exports. The deterministic controller test and production build pass; the
    Worker bundle is 538.92 kB and main-thread JavaScript is 5.83 kB before gzip. No commit was made.

- [x] Prompt 10.4: implement the materials viewer workflow through public APIs only.
  - [x] Open local companion resources and remote range sources through the explicit reader
        registry; enumerate datasets, labeled axes, calibration, components, and resolution levels.
  - [x] Support arbitrary display-axis pairs and fixed indices, pan/zoom, visible-before-near tile
        priorities, cancellation of stale work, explicit display mapping, incremental painting, and
        visible cache/network/runtime metrics.
  - [x] Do not add a second tile cache or private-package workaround; test axis switching, stale
        cancellation, local/HTTP equivalence, and no whole-source remote download.
  - [x] Record missing generic APIs as gaps rather than importing package internals.

  - Result: the spike viewer opens browser `File` companion sets and remote `HttpRangeSource`
    documents through explicitly registered readers, enumerates document datasets and full scientific
    descriptor metadata, and exposes arbitrary axis pairs, every fixed index, level selection,
    pan/zoom, explicit range/scale/palette mapping, and incremental Canvas painting. One Worker-owned
    `TileRuntime` handles bounded retention, deduplication, four-way concurrency, visible versus
    near-visible priority, and abort propagation; view changes cancel outstanding task IDs and the
    main thread ignores stale view IDs. Network request/byte/cache statistics and tile runtime
    source/derived metrics remain visible. A trusted spike-only synthetic 4D-STEM reader exercises
    scanX/scanY/kx/ky switching through the same public registry and tile contracts without entering
    the package. Two controller tests and two real Chromium E2E tests pass, covering arbitrary-axis
    switching, stale cancellation, byte-identical local/HTTP rendering, and a range byte count below
    the 4,194,356-byte GSF source size. `API-GAPS.md` records the default-dataset, display-recommendation,
    built-in cache-class, and viewport-policy gaps; no private import or second cache was added.

- [x] Prompt 10.5: implement analysis, commands, persistence, and provenance in the spike.
  - [x] Create and edit ROI geometry through immutable workspace commands; expose statistics,
        histograms, line profiles, threshold, and blur graph construction.
  - [x] Show DAG/provider planning; support validate, dry-run, explicit execute, and cancellation;
        render bounded summaries/charts with provider and reproducibility provenance.
  - [x] Save versioned `analysis.json` containing workspace/graph/ROIs/source identity/operation
        versions/display state but neither source bytes nor live result payloads; reload, rebind,
        verify identity, migrate explicitly, and replay.
  - [x] Add a developer surface for capability inspection and pasted `AnalysisCommand` JSON using
        the same validation/preview/application path as the UI, with no `eval` or AI-only backdoor.
  - [x] Add end-to-end coverage for commands, cancellation, save/reload/rebind, provenance warnings,
        and replay.

  - Result: the spike creates rectangle, ellipse, polygon, and line ROIs and builds five public DAG
    workflows: statistics, histogram, calibrated line profile, threshold into statistics, and
    Gaussian blur into statistics. Each run records the graph, validation/dry-run plan, bounded
    result summary, provider/implementation choice, reproducibility contract, and execution
    provenance; execution is explicit and task-ID cancellation yields before planning so queued
    aborts are observable. The workspace is refreshed from the executed graph and ROI set. The same
    controller `validateCommand`/`applyCommand` path drives pasted developer JSON and UI state, with
    immutable revision checking and no eval. `analysis.json` schema v1 stores the workspace,
    graph/ROIs, source identity, operation versions, and display state, but no source bytes or result
    payloads. Reload rejects unsupported versions, validates the graph and ROI set, rebinds the
    current source, and reports identity mismatch/absence without silent migration. Two controller
    tests cover all five operations, command preview/application, save/reload, provenance, and local/
    remote behavior; three real Chromium E2E tests cover viewer cancellation, stale commands,
    reference-provider pinning, analysis cancellation, provenance, result parity after replay,
    source-identity mismatch, and download/reload/rebind. Unit, strict build, and E2E gates pass.

- [x] Prompt 10.6: audit both repositories and prepare release-candidate evidence without release
      side effects.
  - [x] Classify every spike workaround or API gap; close only generic PureJsImage gaps and remove
        spike workarounds once a public API exists.
  - [x] Re-run the tarball consumer, browser/package/full gates, benchmarks, and spike tests; update
        public docs, XYZCT migration guidance, examples, ROADMAP deferrals, and the architecture log.
  - [x] Follow the repository release process to prepare 0.10 prerelease notes and audit evidence,
        but do not change a version, tag, push, publish, or create a GitHub release without separate
        authorization.
  - [x] End with both repositories' status/diff summaries, remaining API gaps, benchmark evidence,
        release gates, deferred scope, and a candid release-readiness assessment.

  - Release-candidate audit result: the external spike found no generic missing API that justified
    new production runtime code. The unsafe pasted-command assertion was removed in the app so both
    preview and apply pass `unknown` through the public validator; the app also renders a bounded
    chart from `AnalysisResultSummary.preview`. `API-GAPS.md` classifies the remaining issues as
    deliberate app policy, documentation, non-blocking cache-class semantics, or deferred work.
    The refreshed exact tarball and lockfile pass two unit tests, a strict production build, and
    three real Chromium E2E workflows in the separate repository.

    The earlier AVIF oracle failures were reconciled before the authorized 0.10.0 release candidate.
    On 2026-08-13, PureJsImage passed the complete standard and hostile-source `npm run check` gate
    with 1,253 tests in each phase, all 79 real Chromium tests, the correctness-gated application and
    connected-components benchmarks, and release fuzz with seed `1592598566` and 512 mutations per
    registered codec with no crash artifacts. The candidate package contains 398 files and is
    835,451 bytes compressed (`sha512-61kekgp4...SSOv+Rg==`). Exact tarball and tag evidence is
    recorded in the 0.10.0 release notes and release handoff.

### Post-PR 10 review follow-up

- [x] Make nested `TileRuntime.request()` calls dependency-safe by default. An active scheduled tile
      now yields its permit while awaiting an uncached or in-flight upstream tile and reacquires a
      permit before resuming computation; the explicit `requestDependency()` name remains as a
      compatibility alias that is also safe outside scheduled work.
- [x] Make default built-in analysis cache identities unique within a shared runtime. Every
      `AnalysisDatasetOperationContext` without an explicit session ID now receives a bounded
      runtime-scoped identity rather than the shared `reference-analysis` literal. Explicit session
      IDs remain available when the caller intentionally owns stable identity semantics.
- [ ] Converge built-in dataset operations and generic `DerivedTileSource` on one accelerated tile
      path before freezing the analysis API. Define a narrow tile-kernel contract separately from
      graph-level dataset-to-dataset implementations, then route threshold and Gaussian blur through
      it first to prove pointwise and halo semantics. This is a distinct architecture slice rather
      than part of the scheduler correctness fix.
- [x] Bound total runtime-managed memory separately from cache residency. Tile runtimes now enforce
      `maxTileBytes`, `maxInFlightBytes`, `maxLeasedBytes`, `maxOperationWorkingBytes`, and
      `maxTotalManagedBytes`, expose current/high-water memory metrics, and reserve declared derived
      provider scratch. Cache bytes remain a subset rather than a proxy for the total budget.
- [x] Make semantic graph hashes independent of ID-addressed collection insertion order. Canonical
      hash domain v2 sorts graph inputs by name, nodes by ID, node input groups by port, and outputs
      by name while preserving order among variadic values on the same port and preserving all
      parameter arrays.
- [x] Add canonical per-level axis/descriptor resolution and a bit-exact lazy
      `select-resolution-level` operation. Selected levels become calibrated single-level datasets,
      and later operation schemas do not duplicate a resolution parameter.
- [x] Distinguish lazy graph invocation from pixel materialization in execution provenance. Dataset
      outputs are marked `materialization: lazy`, completed reductions are marked `complete`, and the
      timing scope states that later tile work belongs to the tile runtime. Per-tile materialization
      provenance will converge with the common derived-tile path above.
- [x] Add optional idempotent async provider disposal. `OperationRuntime`, prepared extension hosts,
      and prepared analysis plans expose disposal; partial preparation failures clean up providers in
      reverse order. GPU-resident multi-operation storage remains future work and is not claimed by
      the CPU `NumericTile` contract.
- [x] Group line-profile sample contributions by normal source tile. Nearest and bilinear plans now
      request each intersected tile once, including cross-tile bilinear neighborhoods, rather than
      creating one tiny source key per sample.
- [x] Publish JSON-safe command descriptors from controller capabilities. Each available command now
      describes its title, purpose, closed shape, mutation status, and mandatory revision
      requirement; `commandKinds` is derived from that descriptor list.
- [x] Replace the exposed mutable execution-output `Map` with a frozen lookup/iteration view and
      reject detectable output/output and input/output resource aliases. Providers must supply a
      shared `ownershipIdentity` for opaque aliases the runtime cannot inspect.
- [x] State the quantitative `uint64` boundary explicitly. Native tiles remain exact, while current
      number-backed analysis rejects samples above `Number.MAX_SAFE_INTEGER`; bigint/decimal result,
      parameter, and no-data contracts remain future work.
- [x] Make namespaced operation and extension ID validation linear-time. A single segmented-ID
      validator now preserves well-formed dotted and hyphenated IDs without overlapping separator
      consumption. The alpha grammar uses dot-separated segments that begin with lowercase ASCII;
      later segment characters may be lowercase ASCII, digits, or hyphens. A hard length bound and
      focused adversarial tests prevent regular-expression backtracking and unbounded scanning.

### Contract-level review blockers

- [x] Publish one scientific dataset model. `ScientificDataset` is now the only dataset contract in
      `purejsimage/scientific`; fixed-axis parser objects and adapters are internal migration code,
      first-party formats open through explicit readers/documents, and the website/package fixtures
      use labeled-axis requests. The ordinary image pipeline is unchanged.
- [x] Give every first-party reader-opened dataset a structured identity containing the exact
      reader ID/version, stable dataset ID, and every source identity. ENVI includes header and data;
      FITS and OME-TIFF include stable HDU/image IDs. Planning recognizes attached identities while
      synthetic datasets still require an explicit identity.
- [x] Implement the normative `AnalysisProjectV1` envelope with discriminated source/ROI/ROI-set/
      inline bindings and exported validation, normalization, and hash helpers. Validation resolves
      logical source and ROI references, checks registered value types and semantic identities,
      rejects stale graph/binding/invocation hashes, enforces document/presentation limits, and does
      not open sources or prepare providers.

- [x] Separate reusable recipe identity from complete invocation identity with binding and
      invocation hashes, canonical ROI/scalar semantics, explicit opaque identities, and no
      execute-time identity replacement.
- [x] Lease prepared plans through execution-result release, including lazy output reads, and make
      plan, operation-runtime, and tile-runtime disposal closing, observable, waiting, and
      idempotent.
- [x] Split JSON-only provider planning requests from value-bearing execution requests and keep one
      exact selected provider for every tile produced by a node.
- [x] Make resample and Gaussian blur honest selected-plane transforms whose output descriptors are
      two-dimensional and whose source reads use explicit fixed indices.
- [x] Require tile sources to estimate output, peak working, and retained auxiliary bytes before
      allocation; validate returned descriptor semantics and estimates; account decoded input bytes;
      and transfer a single exact source tile without a merge copy.
- [x] Replace the CodeQL-flagged namespaced-ID regular expression with one bounded linear parser and
      reuse it for operation and extension identifiers.

### Additional application review blockers

- [x] Charge the complete backing allocation retained by every `NumericTile`, not only its visible
      typed-array view. Hard tile memory maxima are separate from timing confidence; undeclared
      pooled/padded direct tiles compact before caching, while declared allocations can transfer
      zero-copy and remain fully charged.
- [x] Permanently close every tile-runtime acquisition and mutation path during disposal, return one
      stable disposal promise, and include lexical operation-working scopes in idle cleanup.
- [x] Run derived provider outputs through the shared ownership validator before tile-specific shape
      validation so claimed input/pool aliases cannot enter the cache.
- [x] Expose the extension host's frozen provider list and prove an installed custom operation can be
      planned and executed through `AnalysisController` with provider provenance and cleanup.
- [x] Require every controller/planner graph input value type to be registered, including unused and
      directly published inputs, while retaining registry-independent structural graph validation.
- [x] Require `expectedRevision` on every standalone mutation and add atomic `applyCommands()` that
      either applies a complete batch with one revision increment or returns the original snapshot.
- [x] Require exact probe read lengths and bound companion resolver calls in the shared scientific
      detection ledger.

  - Additional-review validation: 98 focused tile/runtime/extension/controller/project/reader tests
    pass. The standard and hostile-source suites each pass all 95 non-AVIF files and 1,175 tests;
    package consumer types, browser dependency checks, documentation build, lint, formatting, and
    the correctness-gated tile-runtime benchmark pass. The complete standard suite reaches 1,197 of
    1,200 tests and is blocked only by the same three environment-specific expanded 12-bit AVIF
    Sharp-oracle hashes.

  - Contract-blocker validation: 142 focused scientific/application tests pass. Package consumer
    types, browser dependency checks, documentation build, lint, formatting, and three
    correctness-gated scientific/application benchmarks pass. Standard and hostile-source suites
    each pass all 95 files and 1,167 tests when the AVIF oracle file is excluded. The complete
    `npm run check` remains blocked only by the same three environment-specific expanded 12-bit AVIF
    Sharp-oracle hash mismatches (1,189 of 1,192 tests pass); no scientific/application test fails.

  - Small-feedback validation: 64 focused operation/controller/result/tile/extension tests pass;
    dense nearest sampling uses three normal tiles for 17 samples and the cross-boundary bilinear
    fixture uses two. Package types, browser graph, docs build, lint, formatting, and the
    correctness-gated application benchmark pass. The full suite reaches 93 passing files and 1,174
    passing tests before the same three environment-specific expanded 12-bit AVIF oracle hashes;
    the hostile-source phase therefore does not run.

  - Review validation: 92 test files and 1,170 tests passed in the complete standard suite. The gate
    remains blocked by two environment-specific expanded 12-bit AVIF Sharp-oracle hashes, one AVIF
    timeout under full-suite load, and one WebP timeout that passes when rerun alone. The hostile-source
    suite reached 91 passing files and 1,169 passing tests before the same AVIF failures and load-only
    timeouts. The 92 scientific/application-platform focused tests, package types, browser graph,
    lint, formatting, and correctness-gated application benchmark pass.

  - Review result: focused regression coverage now exercises one derived tile at concurrency one,
    four concurrent visible tiles at concurrency four, a crop-to-Gaussian chain, cancellation while
    blocked upstream, shared in-flight upstream work with one consumer cancelling, and two default
    bundles sharing one runtime without cache cross-contamination.

  - CodeQL validation: the two unresolved PR 20 regular-expression findings share one linear-time
    validator. The 22 focused operation/extension tests, correctness-gated tile-runtime benchmark,
    package types, browser graph, lint, and formatting pass. Both standard and hostile-source suites
    reach 93 passing files and 1,176 passing tests before the same three environment-specific
    expanded 12-bit AVIF Sharp-oracle hash mismatches.

### Website, bundle, and extension-ecosystem review follow-up

- [x] Record exact minified baselines for `scientific`, `operations`, `analysis`, and `extensions`
      and enforce hard ceilings with approximately 30% growth headroom in the normal size gate.
- [x] Make the extension descriptor ID its owned namespace: readers use `<extension-id>/...`, all
      dotted contributions use `<extension-id>....`, and operation migrations stay within it.
- [x] Add `/scientific/platform/` without changing the codec-first homepage or the existing local
      Scientific Raster Explorer; document labeled axes, range sources, NumericTiles, bounded
      runtime, ROIs/results, graphs, identity/provenance, trusted extensions, future accelerators,
      alpha status, and limitations.
- [x] Add a public-import-only compiled application lifecycle example and import that exact source
      into the website rather than maintaining an independent HTML-only snippet.
- [x] Give every application entry its own API-reference section and label the application platform
      alpha, provider/extension APIs experimental, and the ordinary codec pipeline the existing
      stable path, including lifecycle warnings.
- [x] Update `llms.txt` for readers, labeled datasets, identities, NumericTile ownership, operations,
      graphs, ROIs/results, planning/execution, persistence, extensions, and WASM/WebGPU status;
      distinguish initial bounded analysis from still-deferred mature scientific ecosystems.
- [x] Use materials and instrument-imagery language on the secondary platform page while explicitly
      avoiding mature SEM/TEM, DM3/DM4, EDS, FFT, particle, or grain-analysis claims.
- [x] Run formatting, package/browser/documentation gates, focused tests, `npm run check`, and
      record the final validation result and diff summary.

  - Follow-up validation: the four minified entry baselines are 438,229 bytes for scientific,
    44,252 for operations, 272,246 for analysis, and 46,564 for extensions; their enforced ceilings
    are 570,000, 58,000, 354,000, and 61,000 bytes. The public-only platform example compiles and
    executes, package types pass, the browser graph passes, all 19 documentation pages build, and
    lint and formatting pass. The complete standard suite passes 95 files and 1,198 tests before the
    same three environment-specific expanded 12-bit AVIF Sharp-oracle hash mismatches; the hostile
    suite with only that known oracle file excluded passes 95 files and 1,176 tests.

### Pre-release scientific API cleanup

- [x] Publish the sole `ScientificDatasetDescriptor` schema as version 1 and remove migration-history
      terms such as `V2` and `Labeled` from the public scientific API.
- [x] Rename the current arbitrary-axis implementation files to `dataset.ts` and `public.ts`, while
      keeping the unreleased fixed-axis implementation isolated as an internal legacy adapter.
- [x] Give GSF, ENVI, FITS, MRC, CBF, and OME-TIFF individual reader entries plus an explicit
      `scientific/readers/all` convenience entry.
- [x] Remove concrete readers and format-specific helpers from the base `scientific` entry so the
      registry and portable dataset contracts remain lightweight.
- [x] Add hard bundle-size ceilings for the base scientific platform, every individual reader, and
      the opt-in all-readers entry.
- [x] Run package, browser, documentation, focused scientific, benchmark, and full repository gates;
      record the final result before handoff.

  - Cleanup validation: the base scientific bundle is 138,147 bytes minified, down from 438,229
    bytes before readers were split. Individual minified reader entries range from 37,864 bytes for
    GSF to 267,489 bytes for OME-TIFF; the all-readers entry is 337,265 bytes. All have ceilings with
    roughly 30% headroom. The 121 focused scientific/contract tests, package consumer, browser graph,
    19-page documentation build, compiled external application example, correctness-gated platform
    benchmark, and real Chromium scientific workflow pass. Standard and hostile-source suites each
    pass 95 files and 1,204 tests; both report only the same three environment-specific expanded
    12-bit AVIF Sharp-oracle hash mismatches.

### Final merge-hardening pass

- [x] Centralize exact ordered scientific plane-read capability checks, reuse them in request
      normalization and the website Worker, and reject unsupported built-in plane requests during
      metadata inference before provider preparation or source reads.
- [x] Make NumericTile assembly cleanup attempt every tile release and iterator close while
      preserving operational errors, and forward MRC YZ cross-section block ownership.
- [x] Label the application platform as an unreleased main-branch alpha preview across the website,
      API, guide, `llms.txt`, README, application guide, and draft release notes while preserving
      the established npm codec workflow.
- [x] Run focused lifecycle/planning tests, package and browser gates, documentation checks, the
      relevant application-platform benchmark, a real Chromium scientific workflow, and the full
      repository gate; record the result before handoff.
- [x] Replace the ambiguous native-source retained-byte estimate with request-specific
      `single-exact`/`streamed` read plans. Streamed adapter admission now includes compact output,
      one-byte coverage storage, and one complete emitted backing allocation simultaneously;
      zero-copy requires the explicit exact-delivery contract and performs no iterator lookahead.

  - Final hardening validation: 120 focused scientific/planning/lifecycle/project-contract tests,
    package-consumer types, the compiled external lifecycle, browser dependency checks, the 19-page
    documentation build, the correctness-gated application benchmark, and the real Chromium
    scientific workflow pass. On macOS, the three platform-variable expanded 12-bit AVIF
    Sharp/libvips oracle cases are explicitly skipped while remaining mandatory elsewhere; the
    standard and hostile-source suites otherwise pass 98 files and 1,211 tests. No scientific
    application-platform test fails.

### Whole-slide and global connected-components milestone

- [x] Extend resolution levels with validated per-axis coordinate overrides and canonical axis and
      descriptor resolution helpers used by scientific and analysis consumers.
- [x] Add bit-exact `purejsimage.analysis.select-resolution-level@1` as a zero-copy lazy forwarding
      transform whose normal derived identity records the selected level.
- [x] Add the explicitly registered `purejsimage/scientific/readers/aperio-svs` entry and a private
      generic whole-slide-to-scientific bridge shared with the existing Aperio/TIFF parser.
- [x] Keep the primary calibrated RGB pyramid and label, macro, thumbnail, or other associated
      images as distinct identified datasets with bounded local or HTTP Range reads.
- [x] Add one truthful `global-transform` execution characteristic and managed transfer of surviving
      operation-working state into retained output accounting.
- [x] Add deterministic tiled `purejsimage.analysis.connected-components@1` with 4/8 connectivity,
      lazy uint32 labels, bounded object tables, calibrated measurements, cancellation, and explicit
      limit failures without a full source, mask, or label plane.
- [x] Add a public-package-only SVS -> select level -> threshold -> connected components -> bounded
      summary example and a correctness-first sparse/dense/boundary/checkerboard benchmark.
- [x] Add focused multiresolution, WSI range/identity/ownership, MRC calibration, deterministic
      labeling, measurement, missing-calibration, cancellation, limit, summary, and workflow tests.
- [x] Regenerate API and TIFF capability manifests, record bundle baselines, and pass the complete
      package, browser, documentation, lint, formatting, benchmark, and `npm run check` gates.

  - Milestone validation: generated API and TIFF capability surfaces are current. Exact minified
    baselines are 143,546 bytes for the base scientific entry, 259,477 for the explicit Aperio SVS
    reader, 350,082 for all scientific readers, and 270,789 for analysis, each with approximately
    30% ceiling headroom. The packed-package consumer (398 files), browser dependency graph, all 19
    documentation pages, public-only application example, lint, and formatting pass. Both the
    standard and hostile-source suites pass 103 files and 1,238 tests with 3 documented skips. The
    connected-components benchmark validates sparse, dense, boundary-spanning, and adversarial
    checkerboard object counts before reporting time and a 13,756,484-byte managed-memory high-water
    mark.

### Large-WSI and connected-components merge hardening

- [x] Give the Aperio scientific reader explicit bounded WSI limits, preserve large lazy source and
      dimension support, propagate probe failures/cancellation, and keep ordinary TIFF limits
      unchanged.
- [x] Retain consumed intermediate scientific datasets as private execution-result dependencies
      when downstream lazy datasets may capture them; release them exactly once on result release,
      cancellation, or failure.
- [x] Replace connected-components heuristic memory accounting with checked scan and finalization
      phase bounds, including exact per-tile sentinels, all typed state, complete table columns, and
      retained backing allocations.
- [x] Use the shared ROI pixel-center conversion for calibrated centroids and declare the complete
      operation tolerance-based while preserving exact deterministic label semantics.
- [x] Replace eager base64 ICC payloads with lightweight IFD tag metadata and reject mixed decoded
      formats before publishing a scientific pyramid descriptor.
- [x] Add focused large virtual source, automatic detection, probe abort, region admission, ICC
      enumeration, format compatibility, lazy ownership, exact memory boundary, calibration, and
      reproducibility regressions.
- [x] Update normative contracts, guides, website/API/agent text, changelog, and the generated TIFF
      capability surfaces.
- [x] Run clean-install, focused, package, browser, documentation, benchmark, and complete repository
      gates; record the final validation result before handoff.

  - Hardening validation: `npm ci` completed with an isolated writable cache after the existing
    user npm cache rejected writes; 178 focused analysis/lifecycle/WSI/TIFF/range/identity/contract
    tests pass. Package types validate 398 packed files, browser and Worker bundles; the compiled
    public application lifecycle and WSI connected-components path execute; all 19 documentation
    pages, browser dependency checks, lint, formatting, generated capability/API checks, and every
    bundle ceiling pass. Connected-components and application-platform benchmarks validate
    correctness before timing; the adversarial 256x256 checkerboard reports 32,768 exact objects
    and a 13,184,190-byte managed-memory high-water mark. `npm run check` passes both standard and
    hostile-source suites at 103 files and 1,247 tests, with the same three macOS-only AVIF skips.

### Final bounded-memory follow-up

- [x] Admit and release the complete local-label and union-find scratch used by every lazy
      connected-component label reconstruction through its last mapping access.
- [x] Stream tiled Aperio regions through sequential native-tile intersections and preflight direct
      TIFF display/raster aggregate decoded-segment peaks before payload reads.
- [x] Add exact scratch-boundary, mapping-failure, repeated-read, wide-stripe, coordinate-rebasing,
      preflight, normal-region, and cancellation regressions.
- [x] Regenerate TIFF capability surfaces and pass focused, browser, and complete repository gates.

  - Follow-up validation: 93 focused connected-components, TIFF, Aperio-reader, and whole-slide
    bridge tests pass. The TIFF capability outputs, TypeScript and browser dependency graphs, packed
    package, compiled application example, documentation, size ceilings, lint, and formatting are
    current. The focused scientific TIFF workflow passes in real Chromium. Both correctness-first
    application-platform and connected-components benchmarks pass, and `npm run check` passes the
    standard and hostile-source suites at 103 files and 1,249 tests with three documented skips.

### TIFF segment-admission closeout

- [x] Add public TIFF document limits for physical segment count, raw-plus-converted segment-table
      construction peak, and individual encoded segment bytes.
- [x] Check planar segment-count multiplication and table memory before either segment-table payload
      read, then reject oversized encoded declarations before any segment payload read.
- [x] Include the largest intersecting encoded segment with retained decoded segments, the largest
      output block, and predictor scratch in display and raster request admission.
- [x] Add sparse hostile-input regressions for segment-count, segment-table, and encoded-payload
      limits, and make the wide TIFF/Aperio regression isolate the encoded-buffer contribution.
- [x] Regenerate TIFF capability surfaces and pass focused, browser, and complete repository gates.

  - Closeout validation: 83 focused TIFF, Aperio-reader, and whole-slide bridge tests pass. The
    scientific TIFF workflow passes in real Chromium, and generated capability surfaces, the
    19-page documentation build, packed-package types, browser dependency checks, bundle ceilings,
    lint, and formatting are current. `npm run check` passes both standard and hostile-source suites
    at 103 files and 1,250 tests, with the same three documented macOS-only AVIF skips.

### Core format roadmap follow-up

- [x] Add optional structured calibration evidence to `ScientificAxisDescriptor`; validate,
      normalize, freeze, and serialize it without changing uncalibrated datasets.
- [x] Populate exact embedded or derived evidence for GSF, FITS, MRC/CCP4, OME-TIFF, and Aperio SVS
      physical axes, and prove a synthetic sidecar source through the fixed-axis migration adapter.
- [x] Document the application-facing source, derived, and uncalibrated states and pass focused,
      browser, package, formatting, and complete repository gates.
- [x] Add a public codec-to-scientific adapter with one dataset per selectable frame, codec-declared
      levels within each dataset, canonical uint8 component semantics, and zero-copy block wrapping.
- [x] Add individually importable low-confidence PNG, JPEG, WebP, BMP, and JP2 scientific readers
      while keeping the base scientific entry codec-free and experimental HEIC out of the
      all-readers bundle.
- [x] Pass exact-pixel, identity, cancellation, release, package, browser, size, documentation, and
      complete repository gates for the A2 adapter.
- [x] Add the explicit `purejsimage/scientific/readers/tiff` entry on the native raster decoder,
      preserving signed, floating-point, planar, interleaved, RGB, and arbitrary N-channel samples.
- [x] Group only contiguous top-level pages with identical native format and pyramid geometry,
      label those coordinates as pages, keep incompatible series separate, and expose SubIFDs as
      resolution levels without inferring Z/time or arbitrary-band RGB semantics.
- [x] Normalize selected standard, DigitalMicrograph, FEI, and Zeiss metadata under aggregate and
      per-tag byte ceilings while keeping malformed or oversized optional metadata non-fatal.
- [x] Add native precision, multipage, tiled-region, SubIFD, metadata-limit, identity, specialized
      OME precedence, package, generated capability, and real-browser coverage for the A3 reader.
- [x] Add public first-party standard TIFF, ImageJ, and DigitalMicrograph calibration profiles
      selected through `TiffProfileRegistry`, with bounded namespaced raw metadata and acquisition
      fields only when present.
- [x] Apply exact calibrated X/Y/Z coordinates and evidence in the ordinary TIFF scientific reader,
      including simple ImageJ Z stacks, DigitalMicrograph intensity metadata, and calibration-aware
      compatible-page grouping.
- [x] Pin TIFF 6.0, ImageJ/tifffile, and RosettaSciIO oracle expectations; reject the ASCII-only
      EPICS private-tag collision and keep malformed private calibration non-fatal to pixel reads.
- [x] Regenerate TIFF capability surfaces and pass focused, browser, package, formatting, and
      complete repository gates for A4.
- [x] Make GeoTIFF georeferencing a typed scientific dataset and resolution-level contract with
      CRS identity/citation, affine and invertible inverse, model bounds, raster interpretation,
      scalar or component nodata, and JSON-safe evidence. Keep raster reads in pixel coordinates,
      parse GeoTIFF independently from microscopy calibration profiles, and prove Classic TIFF,
      BigTIFF, both byte orders, transformed/SubIFD geometry, malformed metadata, and non-GeoTIFF
      compatibility.

  - GeoTIFF scientific-contract validation: 156 focused dataset/TIFF tests pass across north-up,
    rotated/sheared, singular and malformed transforms, projected/geographic/unknown CRS,
    pixel-is-area/point, scalar/component nodata, Classic TIFF, BigTIFF, both byte orders, SubIFD
    derivation, pixel-coordinate region reads, and a non-GeoTIFF regression. The focused public
    scientific TIFF workflow passes in real Chromium with GeoTIFF and FEI calibration present
    independently. Generated capability/documentation/package metrics, packed-package types,
    browser graph, docs, lint, formatting, and the complete 144-file / 1,758-test repository gate
    pass. The TIFF reader is 309.0 KiB minified under its 333.8 KiB ceiling; the shared descriptor
    validator required a narrow NCEM reader ceiling adjustment from 180,000 to 185,000 bytes, with
    the measured entry at 182,605 bytes.
- [x] Establish the tested Cloud Optimized GeoTIFF boundary with deterministic tiled Classic TIFF,
      BigTIFF, SubIFD, Deflate, LZW, PackBits, JPEG, nodata, RGB/RGBA, and rotated-affine fixtures;
      a generated compression matrix; explicit named unsupported errors; a bounded structural
      inspector; and a simulated-range viewport benchmark that asserts overview selection without
      fetching the complete source.

  - COG compatibility validation: five checksum-pinned generated fixtures prove tiled Classic TIFF,
    tiled BigTIFF, internal SubIFD overviews, Deflate, LZW, PackBits, JPEG display decoding,
    native RGB/RGBA raster layouts, scalar/component nodata, pixel-is-area/point, and rotated affine
    propagation. The checked matrix covers every accepted decoder compression plus named
    ThunderScan, general TIFF JPEG 2000, JPEG XL, and unknown-ID rejection; display-only and native
    raster surfaces remain distinct. Self-review additionally bounds large tile-table inspection
    without argument spreading and charges GeoTIFF tags against both aggregate and per-tag reader
    metadata limits. The default simulated-range benchmark asserts SubIFD level 1, fetches 4,097 of
    4,836 source bytes across 17 requests with 11 cache hits, and decodes 256 overview pixels twice.
    The focused 129-test TIFF/scientific/source subset, packed 548-file
    consumer, generated capability/documentation surfaces, bundle, browser graph, focused real
    Chromium, Firefox, and WebKit workflows, lint, formatting, and complete 146-file / 1,769-test
    repository gate pass. The TIFF reader is 312.2 KiB minified under its 333.8 KiB ceiling.
- [x] Add bounded FEI SFEG 34680 and Helios 34682 INI profiles that prefer exact
      `Scan.PixelWidth`/`Scan.PixelHeight` meter values and do not infer field-of-view calibration.
- [x] Add a bounded Zeiss `CZ_SEM` 34118 profile that parses unnamed and named `AP_*`, `DP_*`, and
      `SV_*` values, preferring the fixture-proven unnamed calibration formula when present.
- [x] Normalize FEI and Zeiss manufacturer, model, software, acquisition date, accelerating
      voltage, working distance, dwell time, and detector fields only when unambiguous.
- [x] Pin two independently produced FEI and two independently produced Zeiss metadata families,
      regenerate TIFF capability surfaces, and pass focused, browser, package, formatting, and
      complete repository gates for A5.
- [x] Add a package-private DM3/DM4 random-access tag-tree indexer with separate structural and
      payload byte order, checked 32-bit and 64-bit lengths, deterministic duplicate-name paths,
      and bounded group, tag, name, descriptor, and metadata limits.
- [x] Index scalar, string, array, struct, and array-of-struct payload spans without reading image
      sample arrays, and keep dataset discovery, pixel reads, calibration mapping, and public
      scientific-reader capability claims in B2.
- [x] Cover DM3 big- and little-endian payloads, DM4 64-bit structure and metadata, hostile source
      buffer lifetimes, cancellation, truncation, malformed descriptors, unsafe extents, and every
      declared B1 limit with generated structural fixtures.
- [x] Add the generated `scientificReaders` capability collection and keep every public descriptor,
      package export, input hint, resource model, dataset kind, direct-range boundary, evidence, and
      fixture source synchronized with runtime readers.
- [x] Add the public DigitalMicrograph reader with separate supported ImageList datasets, exact
      rank-2 through rank-4 ordering, every B2 scalar sample type, fixture-proven packed BGRA,
      calibrated dimensions and intensity units, neutral higher axes, and bounded Gatan metadata.
- [x] Read selected X/Y rows directly from indexed image spans and reject rank-1, complex,
      undocumented packed, encrypted, external, malformed, and unsupported-rank image entries with
      explicit diagnostics while retaining supported entries in mixed documents.
- [x] Pin a license-aware 13-file RosettaSciIO DM3/DM4 corpus by revision and SHA-256, verify exact
      oracle sample windows and calibration, and cover the public package, browser graph, bundle
      ceiling, and real-Chromium selected-region workflow.
- [x] Map ordinary DM images and volumes to X/Y and X/Y/Z, map EELS to X/Y/energy only from exact
      signal, format, and calibrated-unit evidence, and keep incomplete spectrum-image evidence
      neutral.
- [x] Map verified C-ordered 4D-STEM storage to logical scanX/scanY/kx/ky only when diffraction
      format, data-order, application-mode, and scan-shape tags agree; preserve dimension-0 names
      for every ambiguous rank-4 array.
- [x] Pin a small Gatan-produced DM4 volume and the CC-BY-4.0 Zenodo 4D-STEM dataset used by
      LiberTEM, verify the latter through bounded HTTP ranges, and pass B3 focused, browser,
      package, capability, size, formatting, and complete repository gates.
- [x] Allow one-axis scientific descriptors only with explicit no-plane and native-series
      capabilities, and validate their axes, fixed indices, ranges, levels, cancellation, and
      region boundaries before I/O.
- [x] Add bounded canonical `ScientificSeriesBlock` reads plus a row/column adapter over existing
      plane readers without synthetic dimensions, complete-series materialization, or lost source
      release ownership.
- [x] Prove the public series contract through focused, packed-package, browser dependency, real
      Chromium, documentation, size, formatting, and complete repository gates before C1.
- [x] Add the public bounded TIA SER reader for versions 0x0210 and 0x0220 with byte-signature
      probing, lazy 32-bit or 64-bit element offsets, calibrated scalar spectra and images, native
      series reads, compatible collections, canonical sample bytes, and explicit unsupported or
      invalid element metadata without invented EMI facts.
- [x] Cover generated v528/v544 spectra, spectrum images, and image series plus cancellation,
      weakest-lifetime sources, hostile counts and truncation, read budgets, partial valid series,
      row orientation, package exports, generated capabilities, and a real Chromium workflow.
- [x] Pin five real RosettaSciIO TIA SER fixtures by revision and SHA-256 without committing their
      GPL binaries, and verify exact descriptors, calibration, sample windows, and direct payload
      read shapes across both versions before marking C1 complete.
- [x] Add the public bounded TIA EMI reader with byte-signature probing, portable embedded
      `ObjectInfo` XML parsing, consecutive numbered SER companion resolution, multi-dataset
      composition, complete resource identity, and direct SER compatibility.
- [x] Merge EMI acquisition metadata and strongly corroborated reciprocal-space interpretation
      without replacing contradictory SER coordinates or units, and report preserved conflicts as
      explicit dataset metadata.
- [x] Pin four real RosettaSciIO EMI groups plus seven SER companions by revision and SHA-256, cover
      old and new output, fewer and extra XML records, exact UUIDs and sample windows, and pass the
      package, browser graph, real Chromium, documentation, capability, size, formatting, and full
      repository gates before marking C2 complete.
- [x] Add the package-private HDF5 D1 file/address layer with legal user-block discovery, superblock
      versions 0 through 3, 2/4/8/16-byte integers, relocation-aware bigint addresses, lookup3
      checksums, bounded source-identity-aware metadata pages, and explicit legacy family/multi and
      modern extension rejection before starting the object graph.
- [x] Pin exact independently generated h5py 3.14.0 / HDF5 1.14.6 byte fixtures for clean
      superblock versions 2 and 3 plus a 512-byte user block, with SHA-256 verification.
- [x] Add the first package-private HDF5 D2 slice for object header versions 1 and 2, checksummed
      continuation chunks, compact hard and soft links, link-info storage descriptors, mandatory
      unknown-message rejection, and bounded hostile metadata without exposing an HDF5 reader or
      claiming the then-pending indexed group graph.
- [x] Continue HDF5 D2 with bounded old-style symbol-table groups: local heap and free-list
      validation, group B-tree v1 traversal, `SNOD` hard and soft links, cached subgroup metadata,
      inherited K values, cycle detection, and aggregate heap/tree/link limits.
- [x] Pin and verify the HDF Group's real `tgroup.h5` legacy-group fixture by immutable source
      revision and SHA-256 while leaving the licensed binary out of the repository and package.
- [x] Continue HDF5 D2 with bounded modern dense groups: checksummed fractal heaps, root direct and
      recursive indirect managed blocks, managed heap IDs, type-5 B-tree v2 leaf and internal
      traversal, record ordering and name-hash validation, cycles, and aggregate admission limits.
- [x] Pin and verify the HDF Group's real `h5repack_objs.h5` dense-group fixture by immutable source
      revision and SHA-256, validate its declared 40-record index through the explicit external-link
      boundary, and leave the licensed binary out of the repository and package.
- [x] Continue HDF5 D2 with a package-private bounded object graph that resolves absolute paths
      across compact, legacy, and dense groups; follows absolute and containing-group-relative soft
      links; preserves dangling links as unresolved; detects soft-link cycles; and enforces
      aggregate object, link, metadata, path-byte, hard-link-depth, and soft-link-traversal limits.
- [x] Start HDF5 D3 with package-private bounded dataspace versions 1 and 2 plus datatype versions 1
      through 3 for fixed integers, exact IEEE binary16/32/64 floats, and fixed strings; preserve
      finite extents, unlimited maxima, byte order, precision, offset, and padding while rejecting
      malformed, shared, null, permuted, VAX, and unsupported datatype forms explicitly.
- [x] Continue HDF5 D3 with bounded compact, contiguous, and chunked layout versions 1 through 4,
      preserve all classic and modern chunk-index descriptors for D4, parse old and version 1
      through 3 fill semantics, reject external raw storage, and pin the HDF Group's real version 3
      `h5repack_layout.h5` and version 4 `bounds_latest_latest.h5` fixtures by immutable revision and
      SHA-256 without shipping their binaries.
- [x] Finish HDF5 D3 for the initial corpus with bounded integer-backed enums, flat scalar
      compounds, committed shared-message locator versions 1 through 3, and element-aligned compact
      or contiguous raw reads; pin the HDF Group's real `tenum.h5` and `tcompound.h5` fixtures with
      exact datatype and raw-sample verification while preserving D4 chunk traversal and explicit
      unsupported shared-message-heap, nested-compound, and compound-array boundaries.
- [x] Complete HDF5 D4 with bounded hyperslab planning, targeted classic and modern chunk-index
      lookup, exact partial-edge geometry, per-chunk filter masks, one-encoded-chunk-at-a-time reads,
      cancellation, hostile index coverage, and pinned independent classic and modern fixtures.
- [x] Complete the required HDF5 D5 filter subset with bounded version 1 and 2 pipeline metadata,
      raw, Deflate, Shuffle, verified Fletcher32, reverse-order decoding, per-chunk masks, explicit
      unsupported-filter errors, a pinned HDF Group composition fixture, and a real Chromium path,
      while keeping optional filters and all public HDF5 capability claims deferred.
- [x] Complete HDF5 D6 with a package-private file facade for graph lookup, link listing, and exact
      rectangular compact, contiguous, fill-backed, and filtered chunked dataset blocks; enforce
      cancellation and independent read/output/chunk/filter limits, verify exact local and
      HTTP-range budgets plus real Chromium execution, and defer a public container export until
      two independent Milestone E dialect readers prove the substrate.
- [x] Harden the shared HDF5 substrate for public dialect use: gate dialect probes behind exact
      eight-byte signature reads, make pending page/dataset/header/link loads cancellation-neutral
      with per-caller abortable waits, pass verified signature offsets into dialect openers, preserve
      late-waiter page coalescing, prevent post-close cache admission, count concurrent graph loads
      once, and batch rank-2 strided reads under an independent input-span limit.
- [x] Start NCEM EMD E1 with bounded compact HDF5 attribute messages and a package-private 0.2
      structural inspector that discovers consistent numeric `data`/`dimN` groups without reading
      image samples; decode openNCEM fixed strings, preserve labels and units, retain exact linear or
      lookup calibration under per-axis and total coordinate budgets, and verify an independently
      generated h5py file in Node.js plus the generated path in Chromium.
- [x] Continue NCEM EMD E1 with bounded scalar variable-length strings backed by HDF5 global heaps
      and finite scalar acquisition metadata from `/microscope`, `/sample`, `/user`, and `/comments`;
      enforce heap collection/object/value/read-operation plus projected entry/byte limits, verify a
      second SHA-256-pinned h5py 3.12.1 file, and run the metadata path in Chromium. Keep non-scalar
      metadata, public scientific dataset exposure, application NCEM files, and every public
      capability claim pending.
- [x] Add the package-private NCEM EMD scientific dataset adapter with labeled axes, exact numeric
      sample types, units, coordinate evidence, stable identities, finite acquisition metadata,
      canonical plane and series blocks, either plane-axis order, and an independent output-byte
      limit. Verify an exact four-byte contiguous region read, a chunk-bounded filtered h5py region,
      and the full adapter path in Chromium. Keep public exports, registration, and capability claims
      pending until application NCEM files and remaining metadata shapes complete E1.
- [x] Complete and publish NCEM EMD E1 for the fixture-proven openNCEM 0.2 subset: accept integer or
      decimal-string versions and `/data` or `/signals`, preserve bounded scalar and array
      acquisition metadata, pin three real RosettaSciIO application files, and align package,
      capability, browser, documentation, size, and full repository gates. Keep `.de5` deferred.
- [x] Complete and publish Velox EMD E2 as a separate reader ID with path-based probing, bounded
      JSON metadata, separate detector datasets and frame axes, exact scalar/DPC/FFT samples,
      preserved positive-half uncentered FFT evidence, specific pruned-file errors, generated
      hostile coverage, and three pinned real application fixtures.
- [x] Make the Velox E2 metadata contract explicitly per-frame: read and retain every JSON column
      under per-column and total budgets, require calibration-critical fields to remain invariant
      before publishing global physical axes, and report conflicts with index axes and warnings.
- [ ] Add Velox EMD E3 sparse spectra only after Lab Viewer has a scientific spectrum surface and
      the event binning, detector/frame selection, summing, overflow, and point/ROI memory contracts
      are approved. The adjacent app currently exposes analysis-series export, not this surface.
- [x] Fix the E3 sparse-stream contract from pinned producer files: native `uint16` channel events
      and `65535` pixel gates, separate detector datasets, explicit frames bounded by the monotonic
      frame table, cropped scan geometry, no implicit rebinning or summing, checked uint32 counts,
      and point `readSeries()` using one native-bin accumulator without a spectrum-image cube.
- [x] Add bounded package-private scalar HDF5 string-dataset reads for fixed strings and
      global-heap variable strings, with hostile padding, missing-object, string-byte, heap-byte,
      and cancellation boundaries; verify Velox `AcquisitionSettings` from the pinned v11 stream.
- [x] Complete the dormant E3 core substrate without publishing the gated capability: index dense
      spectra and separate sparse detector streams without touching event payloads, validate cropped
      geometry and frame tables, decode one point in bounded event blocks with checked `uint32`
      counts, cover hostile limits and missing gates, and pin version-11, EELS/EDS, and empty-selection
      producer archives with exact point-spectrum hashes.
- [ ] Publish Bruker NanoScope SPM only after three acquisition/software families independently
      reproduce dimensions, scan direction, physical X/Y coordinates, and the complete Z scaling
      chain. Keep the existing capability planned while only one full image family is available.
- [x] Publish Nanonis SXM v2 images with bounded headers, all channel/direction datasets, exact
      X/Y calibration, scan metadata, explicit top-to-bottom file-row Y semantics, and selected-row
      reads verified against independent AFM and STM files.
- [x] Publish numeric Igor Binary Wave v5 two- through four-dimensional waves with endian,
      checksum, type, dimension, unit, note, label, calibration, selected-region, and complex-wave
      rejection coverage against an independent Asylum AFM file.
- [x] Publish bounded Digital Surf SUR/PRO surface, multilayer, and profile records with stored and
      compressed payloads, exact integer scaling, special-point masks, physical units, object
      enumeration, metadata bounds, and spectral-map rejection.
- [x] Add one browser-portable range-aware ZIP/ZIP64 container with safe normalized paths, stored
      member views, Deflate decoding, CRC verification for decoded members, archive/member/ratio
      limits, duplicate and local-name checks, and explicit encryption/unsupported-method rejection.
- [x] Publish one-layer ISO 5436-2 X3P surfaces on that ZIP layer with incremental calibrated X/Y,
      numeric Z scaling, validity masks, selected-region reads, official fixtures, package exports,
      generated capabilities, bundle ceilings, and a real-Chromium workflow.
- [x] Record JPK force/curve archives and the unreleased OZX profile as explicit F5 deferrals rather
      than claiming image-container compatibility from ZIP structure alone.
- [x] Add an authoritative machine-readable provenance record for every committed surface binary,
      including exact revision/path/URL, SPDX license and link, attribution, redistribution status,
      SHA-256, and per-file expected oracle.
- [x] Correct NIfTI zero-slope scaling and affine geometry, and enforce the incomplete-calibration
      invariant across DM, TIA SER, Velox, and NIfTI by preserving raw values while omitting
      physical units/evidence and recording structured warnings for index-coordinate fallbacks. Use
      per-column relative affine tolerances so tiny physical steps and anisotropic volumes remain
      representable; reject non-finite NIfTI header values explicitly.

  - A2 validation: direct codec parity, grayscale/RGB/RGBA semantics, selectable frame/level shape,
    low-confidence precedence, lazy open, zero-copy data ownership, source identity, cancellation,
    and release tests pass for the adapter and PNG/JPEG readers. The base scientific entry is
    151,216 minified bytes without concrete codecs; the individually importable PNG and JPEG
    readers are 67,385 and 104,815 bytes, and the explicit all-readers entry is 391,662 bytes with
    experimental HEIC excluded. Capability, package (404 files), browser, documentation, type,
    lint, formatting, and size gates pass. The complete suite passes 104 files and 1,269 tests; one
    WebP ICC test transiently exceeded its five-second timeout in the first combined run, then
    passed alone in 1.6 seconds and again in the complete rerun.

  - A3 validation: 114 focused ordinary TIFF, core TIFF, Aperio, and package-contract tests pass,
    including native uint16/int16/float32, RGB versus arbitrary-band semantics, compatible page
    axes, incompatible series, tiled regions, SubIFD levels, metadata limits, cancellation,
    identity, and OME/Aperio precedence. The native reader is 262,942 minified bytes and the
    all-readers entry is 402,802 bytes, each with 30% ceiling headroom. Generated TIFF capability
    surfaces, the 406-file packed consumer, browser graph, 19-page documentation build, lint,
    formatting, and the focused real-Chromium TIFF workflow pass. The final `npm run check` passes
    all 105 files and 1,274 tests. Earlier combined attempts hit only existing five-second
    AVIF/JPEG/WebP load timeouts; each case passed in isolation before the complete rerun passed.

  - A4 validation: 120 focused TIFF reader, core TIFF, capability-manifest, and package-contract
    tests pass, including exact standard TIFF, ImageJ, and DigitalMicrograph calibration,
    calibration-aware grouping, private-tag collision rejection, and non-fatal malformed metadata.
    The focused public scientific TIFF workflow passes in real Chromium. All 23 generated
    capability outputs, the 408-file packed consumer, 19-page documentation build, browser graph,
    type, lint, formatting, and size gates pass; the TIFF reader is 272.2 KiB minified and the
    all-readers entry is 408.8 KiB, both below their recorded ceilings. The final `npm run check`
    passes all 105 files and 1,277 tests.

  - A5 validation: 122 focused TIFF reader, core TIFF, capability-manifest, and package-contract
    tests pass, including two independently produced FEI and two independently produced Zeiss
    metadata families, exact and named-fallback calibration, normalized acquisition fields, and
    explicit deferral of unproven FEI field-of-view inference. The focused public scientific TIFF
    workflow passes in real Chromium. All 23 generated capability outputs, the 408-file packed
    consumer, 19-page documentation build, browser graph, type, lint, formatting, and size gates
    pass; the TIFF reader is 278.8 KiB minified and the all-readers entry is 415.3 KiB, both below
    their recorded ceilings. The final `npm run check` passes all 105 files and 1,279 tests. Earlier
    combined attempts hit only existing five-second AVIF/JPEG/WebP load-sensitive timeouts; all
    three passed together in isolation before the complete rerun passed.

  - B1 validation: 9 focused DM3/DM4 indexer tests pass, including payload-span-only image indexing,
    bounded metadata projection, duplicate tag names, recursive descriptors, weakest-lifetime
    sources, and hostile count, length, depth, type, and truncation cases. The internal-only module
    intentionally adds no package export or generated capability claim; real independently
    produced files and oracle-backed dataset/pixel validation remain the B2 gate. Generated
    capability outputs, the 410-file packed consumer, 19-page documentation build, browser graph,
    type, lint, formatting, and size gates pass. Public entry sizes are unchanged because the B1
    module is not reachable from a package export. The final `npm run check` passes all 106 files
    and 1,288 tests.

  - B2 validation: 57 focused DigitalMicrograph, capability-manifest, and package-contract tests
    pass, including every scalar type, both fixture-proven packed color codes, exact 3D and neutral
    4D ordering, calibration and bounded metadata, weakest-lifetime and HTTP-range sources,
    cancellation, configurable admission limits, direct selected-row reads, and explicit
    unsupported boundaries. The pinned 13-file RosettaSciIO corpus passes exact hashes, descriptor,
    calibration, oracle sample-window, and range-read checks without committing its GPL binaries.
    Generated reader and codec capability outputs, the 412-file packed consumer, 19-page docs build,
    browser dependency graph, lint, formatting, and every size ceiling pass; the DigitalMicrograph
    entry is 45.1 KiB minified and all readers are 437.1 KiB under a 511.4 KiB ceiling. The public
    selected-region workflow passes in real Chromium, and `npm run check` passes all 106 files and
    1,302 tests.

  - B3 validation: 59 focused DigitalMicrograph, capability-manifest, and project-contract tests
    pass, including exact X/Y/Z volume mapping, evidence-gated EELS energy and 4D-STEM roles,
    logical-versus-storage axis order, direct diffraction-plane reads, and neutral partial-evidence
    fallbacks. The local 14-file RosettaSciIO corpus verifies the added Gatan-produced DM4 volume;
    the separate CC-BY-4.0 Zenodo 4D-STEM verifier confirms scanX:342, scanY:213, kx:128, ky:128
    and a pinned raw sample window while fetching 188,459 bytes of the 1.19 GB source. The focused
    public workflow passes in real Chromium. Generated capability surfaces, the 412-file packed
    consumer, browser graph, docs, lint, formatting, and size checks pass; DigitalMicrograph is
    48.1 KiB minified and all readers are 440.1 KiB under the 511.4 KiB ceiling. The final
    `npm run check` passes all 106 files and 1,304 tests.

  - Milestone C prerequisite validation: 96 focused scientific-dataset, scientific-format-reader,
    reader-registry, and project-contract tests pass, including exact rank-1 capabilities,
    normalization, cancellation, release ownership, and padded interleaved and planar row/column
    adaptation. The public workflow passes in real Chromium. The 412-file packed consumer, browser
    graph, 19-page docs build, lint, formatting, and size checks pass; the scientific platform is
    154.0 KiB and all readers are 441.5 KiB under their 182.6 KiB and 511.4 KiB ceilings. The final
    `npm run check` passes all 106 files and 1,314 tests.

  - C1 validation: 54 focused TIA SER, shared scientific-reader, capability-manifest, and
    project-contract tests pass, including 32-bit and 64-bit offsets, native rank-1 series, spectrum
    images, image collections, direct canonical reads, bottom-up image storage, partial and invalid
    elements, cancellation, weak source buffers, and configurable byte and read budgets. The pinned
    five-file RosettaSciIO corpus passes hashes, exact descriptors and calibration, independent raw
    sample windows, and direct-read shape checks without committing its GPL binaries. The focused
    public workflow passes in real Chromium. Generated capability surfaces, the 416-file packed
    consumer, browser graph, docs, lint, formatting, and size checks pass; the TIA SER reader is
    46.6 KiB minified and all readers are 463.3 KiB under the existing 511.4 KiB ceiling. The final
    `npm run check` passes all 107 files and 1,323 tests.

  - C2 validation: 51 focused TIA EMI, TIA SER, capability-manifest, and project-contract tests pass,
    including bounded embedded XML, multiple numbered companions, full two-resource identities,
    acquisition metadata, reciprocal-space corroboration, preserved conflicts, missing metadata,
    cancellation, and every configurable admission limit. Four pinned real RosettaSciIO EMI groups
    with seven SER companions pass exact hashes, UUID mapping, dataset composition, calibration
    interpretation, and selected sample windows without committing their GPL binaries. The focused
    public `File` companion workflow passes in real Chromium. Generated capability surfaces, the
    420-file packed consumer, browser graph, 19-page docs build, lint, formatting, and size checks
    pass; the TIA EMI reader is 60.2 KiB minified and all readers are 473.6 KiB under the existing
    511.4 KiB ceiling. The final `npm run check` passes all 108 files and 1,330 tests.

  - HDF5 D1 validation: focused file/address tests cover generated and independently produced
    superblock versions 0 through 3, 2/4/8/16-byte fields, user blocks, relocation, the lookup3 reference vector and checksum
    corruption, hostile bigint and EOF declarations, legacy family/multi/custom drivers, modern
    extensions, true-LRU byte bounds, weakest-lifetime and changing-identity sources, cancellation,
    and read limits. Generated capabilities, the 422-file packed consumer, 19-page documentation
    build, browser dependency graph, lint, formatting, and every size ceiling pass; public entry
    sizes are unchanged because the module is unreachable from package exports. The final
    `npm run check` passes all 109 files and 1,345 tests. No HDF5 or EMD reader capability is
    published while D2-D6 are incomplete.

  - HDF5 D2 validation: 43 focused D1/D2 tests cover aligned v1 and packed v2 object headers,
    optional prefix fields, compact hard and soft links, nested continuations, old symbol-table
    groups, local heaps, B-tree v1, fractal-heap root direct and indirect managed blocks, type-5
    B-tree v2 leaf and internal nodes, checksums, record ordering, name hashes, bounded geometry,
    hostile limits and cycles, unsupported heap and link classes, duplicate names, weakest-lifetime
    sources, cancellation, mixed-storage path traversal, bounded hard and soft links, dangling
    links, and graph-wide admission limits. Two separately prepared, SHA-256-pinned HDF Group
    fixtures verify the legacy root links `g1`, `g2`, and `g3` through the graph API, plus a real
    declared 40-record dense index through the explicit `ext_link` rejection. HDF5 remains
    package-private; huge and tiny heap objects, filtered heaps, the creation-order index,
    attributes, datasets, filters, and dialect readers remain pending. Capability generation, the
    436-file packed consumer,
    19-page documentation build, browser graph, every size ceiling, lint, and formatting pass. The
    final `npm run check` passes all 113 files and 1,383 tests.

  - HDF5 D3 initial validation: 8 focused dataset-metadata tests cover scalar and simple v1/v2
    dataspaces, zero current extents, finite and unlimited maxima, rank/dimension/element limits,
    fixed signed and unsigned integers, exact little- and big-endian IEEE binary16/32/64 floats,
    fixed ASCII and UTF-8 strings, malformed versus unsupported layouts, bounded object-message
    reads, shared-message rejection, duplicates, and cancellation. Layout, fill-value,
    enum/compound, shared-message resolution, raw-data, and independent-corpus coverage remain
    pending before D3 can be complete. All 51 HDF5 tests pass with the earlier D1/D2 coverage. The
    438-file packed consumer, 19-page documentation build, browser dependency graph, size ceilings,
    lint, formatting, and the complete 114-file / 1,391-test repository gate pass; no HDF5 module
    is reachable from a package export.

  - HDF5 D3 layout/fill validation: 8 focused storage tests cover compact, contiguous, and chunked
    layouts across versions 1 through 4; classic B-tree v1 plus single, implicit, fixed-array,
    extensible-array, and B-tree v2 descriptors; owned compact and fill bytes; default, undefined,
    and defined fill semantics; external storage; cancellation; contradictory messages; geometry;
    address; and byte limits. All 59 HDF5 tests pass. The pinned `h5repack_layout.h5` fixture verifies
    real version 3 compact, contiguous, and chunked 40 by 20 signed-int datasets with exact logical
    size and chunk geometry. The pinned `bounds_latest_latest.h5` fixture independently verifies a modern
    superblock-v3/object-header-v2 float32 dataset with a version 4 fixed-array chunk descriptor.
    Enums/compounds, shared-message resolution, raw reads, index traversal, and filters remain
    pending. The 440-file packed consumer, 19-page documentation build, browser dependency graph,
    every size ceiling, typecheck, lint, and formatting pass; the complete repository gate passes all
    115 files and 1,399 tests. The package size surfaces are unaffected because HDF5 remains
    unreachable from public exports.

  - HDF5 D3 completion validation: 64 focused HDF5 tests cover bounded enum and flat compound
    datatypes, signed and unsigned exact enum values, committed shared-message locator versions 1
    through 3, shared-reference depth and cycle rejection, legacy contiguous element-size geometry,
    owned compact and contiguous element ranges, unallocated fill materialization, raw-read limits,
    and the explicit D4 chunk-index boundary. The revision- and SHA-256-pinned HDF Group
    `tenum.h5` fixture verifies a committed enum datatype with five exact members, legacy contiguous
    storage, and raw samples; `tcompound.h5` independently verifies a version 1 compound with
    big-endian integer, binary32, and binary64 members plus raw samples. All six pinned corpus files
    pass without shipping their licensed binaries. The 440-file packed consumer, 19-page
    documentation build, browser dependency graph, every size ceiling, typecheck, lint, and
    formatting pass; the complete repository gate passes all 115 files and 1,404 tests. D3 is
    complete for the initial corpus. Chunk-index traversal and filter execution remain D4 and D5,
    and no HDF5 module is reachable from a public package export.

  - HDF5 D4 validation: the package-private chunk layer now plans bounded rectangular hyperslabs and
    targets classic B-tree v1, single, implicit, fixed-array, extensible-array, and B-tree v2 indexes
    without enumerating unrelated chunk records. It preserves dimension and partial-edge geometry,
    bounds selected chunks, index metadata, traversal nodes/depth, encoded bytes, decoded bytes,
    filter scratch, and output blocks, and exposes a cancellable one-encoded-chunk-at-a-time stream
    for D5. Generated hostile coverage exercises checksums, limits, internal B-tree branch isolation,
    extensible-array super/data blocks, and cancellation. A committed SHA-256-pinned h5py 3.14.0 /
    HDF5 1.14.6 fixture verifies all modern index families; the revision-pinned HDF Group corpus
    independently verifies classic B-tree v1 and fixed-array raw chunk prefixes. D4 is complete for
    the initial corpus. All 73 focused HDF5 tests and all six pinned corpus files pass. The 442-file
    packed consumer, 19-page documentation build, browser graph, typecheck, lint, formatting, and
    every size ceiling pass; a complete repository test run passes all 116 files and 1,413 tests.
    Filter decoding, decoded block assembly, and dialect readers remain D5/D6; HDF5 remains
    unreachable from public exports.

  - HDF5 D5 validation: the package-private filter layer parses both filter-pipeline message
    versions and decodes raw, Deflate, Shuffle, and Fletcher32 chunks in reverse pipeline order with
    exact output, scratch, mask, and cancellation checks. Active N-bit, Scale-Offset, SZIP, and
    unknown filters reject explicitly. The revision-pinned HDF Group `h5repack_filters.h5` corpus
    file verifies all four required paths, the real three-filter composition, and N-bit rejection;
    the existing h5py fixture independently verifies version 2 Shuffle metadata and chunk output.
    All 82 focused HDF5 tests, all seven pinned corpus files, and the focused real-Chromium workflow
    pass. The 446-file packed consumer, 19-page documentation build, browser graph, typecheck, lint,
    formatting, and every size ceiling pass without exposing an HDF5 entry point or capability
    claim. The final permission-correct single-worker rerun passes all 117 files and 1,422 tests;
    parallel full-suite attempts hit only existing timeout pressure across unrelated codecs, whose
    focused cases passed alone. Optional filters and D6 selection-aware scientific block assembly
    remain deferred.

  - HDF5 D6 validation: the package-private file facade classifies graph objects, lists links, and
    streams exact row-major selection blocks across compact, contiguous, unallocated, raw chunked,
    and filtered chunked storage. Focused tests cover multi-block linear reads, multi-chunk filtered
    intersections against the independent h5py 3.14.0 / HDF5 1.14.6 fixture, fill materialization,
    missing and non-dataset paths, close behavior, cancellation, and pre-read operation and output
    limits. A pinned h5py 3.12.1 / HDF5 1.14.4 filtered fixture supplies the second independent
    library-version oracle alongside the existing h5py 3.14.0 / HDF5 1.14.6 files. A one-element
    selection in a generated dataset declaring one trillion elements uses exactly two local source
    reads and 5,120 bytes; an HTTP-range source returns identical bytes
    within its exact three-request cache budget. The internal facade also passes in real Chromium.
    The 448-file packed consumer, 19-page documentation build, browser graph, typecheck, lint,
    formatting, and every size ceiling pass; the full repository gate passes all 118 files and
    1,429 tests. HDF5 remains unreachable from package exports, and a public container API remains
    deferred until two independent Milestone E dialect readers use this substrate successfully.
  - NCEM EMD E1 initial validation: compact attribute messages version 1 through 3 pass exact signed
    scalar and fixed ASCII/UTF-8 string decoding, name selection, padding, duplicate,
    dense/shared-storage, count, metadata, value, operation, and cancellation cases. The generated
    0.2 hierarchy verifies bounded root-version recognition, numeric-group and dimension-shape
    discovery, exact regular and lookup coordinates, unsupported-version and invalid-group
    separation, traversal and per-axis/total coordinate limits, and no read at the separately
    located image payload. A SHA-256-pinned h5py 3.12.1 / HDF5 1.14.4 fixture independently verifies
    fixed labels and units, full dimension vectors, a chunked Shuffle/Deflate image, and selected
    samples. The enriched generated path passes in real Chromium. No scientific reader export,
    manifest entry, or compatibility claim is added by this prerequisite slice.
  - NCEM EMD E1 metadata validation: datatype class 9 scalar strings resolve exact ASCII or UTF-8
    bytes through bounded version 1 global-heap collections while preserving the on-disk descriptor.
    A SHA-256-pinned h5py 3.12.1 / HDF5 1.14.4 file verifies one shared heap containing microscope,
    sample, and comments strings plus a finite float attribute; inspection requires at most four
    source reads including both coordinate vectors. Focused hostile cases reject corrupt heap
    signatures and collection, object, aggregate metadata, projected entry/byte, and logical
    operation limit overruns. The generated equivalent preserves all four standard metadata groups
    in real Chromium. The package-private boundary and lack of public HDF5/EMD capability claims are
    unchanged.
  - NCEM EMD E1 scientific-adapter validation: a package-private reader probes the 0.2 root plus
    `/data`, exposes one identified dataset per numeric group, maps stored integer/IEEE types to
    canonical scientific sample types, and preserves dimension labels, units, exact coordinates,
    and acquisition metadata. Focused tests cover both display-axis orders, canonical big-endian
    conversion, series reads, output limits, unknown formats, an exact four-byte contiguous source
    read, and a filtered h5py selection whose payload reads remain below one metadata page. The same
    dataset open and selected-plane path passes in real Chromium. No entry point, default reader,
    manifest record, or compatibility claim is added.
  - Milestone E1/E2 public validation: the NCEM EMD reader accepts integer and decimal-string 0.2
    versions plus `/data` and `/signals`, preserves bounded scalar and array acquisition metadata,
    and passes three pinned real RosettaSciIO files. The separate Velox EMD reader passes pinned TEM
    stack, DPC complex, and positive-half FFT files plus generated frame, JSON-limit, output-limit,
    malformed-metadata, and pruned-variant coverage. Both public workflows pass in real Chromium.
    The 462-file packed consumer, browser graph, 19-page docs build, capability generation,
    typecheck, lint, formatting, and size gates pass; NCEM is 172.3 KiB, Velox is 164.7 KiB, and all
    readers are 719.8 KiB below the 731.6 KiB ceiling. The full repository gate passes all 124 files
    and 1,461 tests. E3 remains unclaimed because the adjacent Lab Viewer lacks the roadmap-required
    scientific spectrum surface.
  - Milestone E3 dormant-core validation: generated Velox dense and sparse hierarchies prove
    pretty-printed JSON, global-heap acquisition settings, detector calibration, cropped scan shape,
    frame-table bounds, payload-free indexing, native-channel point binning, canonical `uint32`
    output, bounded event reads, overflow, cancellation, corrupt channels, and the last-pixel-only
    missing-gate exception. Three pinned RosettaSciIO ZIP archives reproduce a two-frame version-11
    spectrum image, combined EELS/EDS data, and an empty selection; exact topology, calibration,
    frame offsets, and point-spectrum hashes pass. The generated bounded point workflow also passes
    in real Chromium. Public reader, package, manifest, and browser claims remain intentionally
    absent until the required Lab Viewer spectrum surface is available.
  - Milestone F validation: 62 focused surface-reader, capability, and project-contract tests pass,
    including two real Nanonis acquisition families, a real 512 by 512 by 8 Asylum IBW, a compressed
    Digital Surf surface, two official ISO 5436 X3P archives, generated big-endian 4D IBW and
    multilayer/profile/mask SUR cases, and bounded stored, Deflate, and ZIP64 archive paths. The
    public selected-region workflow passes for SXM, IBW, SUR, and X3P in real Chromium. Generated
    capabilities, the 472-file packed consumer, 19-page docs build, browser graph, typecheck, lint,
    formatting, and size gates pass; the four readers are 32.1, 33.3, 37.8, and 42.9 KiB minified,
    and all readers are 758.5 KiB below the evidence-reset 984.4 KiB ceiling. The full repository
    gate passes all 125 files and 1,487 tests. NanoScope remains planned at its three-family gate;
    JPK force archives and the unreleased OZX profile remain explicitly unclaimed.
  - Milestone H validation: nine explicit portable readers cover RPL/RAW, EMSA/MAS, NRRD,
    MetaImage MHD/MHA, NIfTI-1/2, NPY, NanoMegas BLO, processed Merlin MIB, and rectangular
    ANG/CTF. Twelve focused format and hostile-source tests pass alongside pinned real RosettaSciIO
    RPL/RAW, ISO EMSA, BLO, and processed Merlin MIB oracles. The public workflows pass in real
    Chromium; generated capabilities, the 492-file packed consumer, 19-page docs build, browser
    graph, typecheck, lint, formatting, and size gates pass. Individual readers are 31.8 to 42.9
    KiB minified and all readers are 825.6 KiB below the 984.4 KiB ceiling. The full repository gate
    passes all 126 files and 1,499 tests. EDAX SPC/SPD/IPR and Bruker BCF remain the roadmap's
    intentional later work, while registration and a representative Lab Viewer scenario remain a
    separate integration-repository task.
  - Scientific-format review hardening: HDF5 dialect probes now stop after exact signature reads on
    unrelated sparse sources; shared metadata work is cancellation-neutral, close-safe, and counted
    once; rank-two strided reads batch under a separate input-span budget. Velox retains every frame
    metadata column, assembles both row- and column-chunked real files, and only publishes global
    calibration when critical values agree under a document-wide JSON budget. NIfTI zero-slope
    scaling, scale-relative sform/qform affine mapping, explicit non-finite-header rejection,
    incomplete DM/TIA/Velox/NIfTI calibration, and exact surface-corpus provenance all have focused
    regressions. All six pinned Velox corpus files pass, the complete Chromium compatibility file
    passes 76 tests, and `npm run check` passes all 127 files and 1,523 tests. The 1,848,317-byte
    browser bundle, 44.1 KiB NIfTI reader, 170.3 KiB Velox reader, 175.8 KiB NCEM reader, and 835.0
    KiB aggregate scientific-reader entry remain within their recorded ceilings. Lab Viewer
    registration, public Velox sparse spectra, NanoScope, JPK/OZX, EDAX, and BCF remain explicit
    follow-up work rather than claims of this branch.

### Phase 2: execution evidence

- [x] Add the low-level caller-owned `purejsimage/evidence` contract without reversing source,
      scientific, analysis, or application dependencies.
- [x] Add bounded summary and trace reports, monotonic relative timing, explicit child scopes,
      privacy defaults, overflow warnings, and exactly-once managed leases.
- [x] Instrument logical source reads, physical `HttpRangeSource` transfers, cache behavior,
      analysis provider selection, graph operations, tile-runtime cache ownership, and block or tile
      dependency IDs.
- [x] Expose ordinary pipeline explanation from the executor's existing crop, scaled-decode, and
      native-precision planning functions. Decoder opening is codec-dependent: JPEG XL VarDCT
      can decode pixels during open. The M5 JPEG XL plan reports this through `io.pixelDecode`,
      along with native sample precision, encoder negotiation and full-frame memory reasons.
      This supersedes the earlier universal no-pixel-decode claim; see
      `docs/architecture/jpegxl-production-program.md` and `tests/jpegxl-m5-pipeline.test.ts`.
- [x] Add an explicit bounded adaptive range policy while preserving fixed blocks as the default;
      retain deterministic crossover evidence instead of making a universal performance claim.
- [x] Add the client-side Raster X-Ray worker and page with local and remote inputs, source coverage,
      plan, timeline, managed bytes, and redacted JSON export.
- [x] Extend common reader, document, dataset, plane, series, source-block, conversion, and
      dependency events through shared scientific, OME-Zarr, WSI, and Geo paths. Their existing
      format-specific object, shard, chunk, and viewport counters remain supported and are not
      flattened into misleading byte units.
- [x] Validate the Raster X-Ray and OME-Zarr worker request protocols at runtime. Give every
      OME-Zarr request and response a measurement epoch, quiesce older work before reset
      acknowledgement, and ignore stale responses in the viewer.

### Phase 3: flagship scientific explorer

- [x] Reconcile the flagship with the released application-platform and execution-evidence
      boundaries, choose a focused `/4d-stem/` docs application, and record the accepted design in
      `docs/architecture/flagship-scientific-explorer.md`.
- [x] Add and validate the explicit first-party 4D-STEM analysis bundle.
- [x] Add the deterministic fixture, worker-owned linked application, evidence UI, focused browser
      coverage, bounded-I/O benchmark, real-data provenance, and public documentation.
- [x] Pass the Phase 3 acceptance gates recorded in the flagship architecture document.

### Astronomy readers and browser examples

These additions use the existing scientific dataset and block contracts. They keep the
application APIs in alpha. No new imports are required on the ordinary image path.

- [x] Validate the FITS reader against independently produced image, cube, tile, gzip and
      table fixtures. Keep tables separate from raster datasets. Test exact 64-bit samples
      and budget the total number of retained header blocks across all HDUs.
- [x] Expose an opt-in FITS image writer and a separate undistorted RA/Dec TAN transform.
      Verify a numeric cutout after reopening it and compare projection results with Astropy.
- [x] Connect ASDF internal arrays, monolithic XISF images and explicitly selected astronomy
      Zarr variables to the shared scientific API. Exercise imports, metadata, samples and
      cancellation in focused tests. Check the scientific benchmark inventory and smoke cases.
- [x] Exercise the Hubble worker, local uploads, TESS light curve, FITS and PNG exports,
      homepage links and guide layouts in Chromium, Firefox and WebKit. Record the observation
      provenance in [the samples directory](../../benchmark/astronomy/samples/SOURCES.md)
      and [the TESS notes](../../benchmark/astronomy/TESS.md).

Tile-compressed FITS output, table writing, generalized WCS, external ASDF data, distributed
XISF and complex radio visibilities remain outside this increment. No release is implied.

### Astronomical image processing follow-up

This work extends the earlier astronomy increment. Keep the application graph and
ordinary image roots independent of the opt-in astronomy code.

- [x] Reuse scientific plane requests, numeric tile ownership and masks for selected
      observations. Reject implicit 64-bit integer narrowing.
- [x] Read and write the tested compressed FITS subsets. Verify mixed HDUs,
      checksums, cutout geometry and unquantized scientific samples independently.
- [x] Add celestial projection, WCS-free registration, calibration and stacking.
      Restrict area integration to undistorted TAN and expose valid coverage.
- [x] Compare photometry, channel integration, HEALPix and radio masks to
      [reference data](../../benchmark/astronomy/README.md).
- [x] Keep SER video separate from microscopy SER and extend XISF and ASDF without
      asserting instrument calibration or full Roman compatibility.
- [x] Reopen a single-channel FITS cutout with its frequency, rest frequency and
      intensity unit. Check the [public example](../../examples/recipes/fits-channel.ts)
      and verify compressed local uploads in the astronomy viewer and stacker in
      Chromium, Firefox and WebKit.
- [x] Check automatic alignment with and without the [TESS sky coordinates](../../benchmark/astronomy/TESS.md#seven-exposures-of-the-same-field).
      Keep the reference WCS in stacked measurements, count maps and cropped viewer exports.
      Verify FITS checksums, positions and a real seven-exposure stack.
- [x] Open local 3D and 4D FITS cubes in the browser. Select an image, linear spectral
      axis, extra index and units. Verify missing channels, integrated maps, descending
      coordinates and exports in Chromium, Firefox and WebKit. Omit sky cards when
      the retained spatial grid is unavailable or unsupported.
- [ ] Verify an actual Roman simulation end to end with GWCS and instrument metadata.
- [ ] Generate HiPS surveys with bounded memory.

No release or version change is included.

### Verified scientific measurements at bounded cost

Use the [engineering checklist and evidence](../verified-scientific-measurements.md)
for individual acceptance criteria. These opt-in additions use the existing
scientific readers, graph controller, Analysis Project v1 and execution evidence.
Reader code stays independent of analysis. The ordinary image entries stay
independent of this work. New APIs are provisional.

- [x] M1. Verify bounded WDF reductions in both scan orders and on a real map.
      [WDF results](../verified-scientific-measurements.md#wdf-results)
      show 31.77 and 31.53 MiB for 64 channels. Two instrument maps matched
      independent sums in cold and warm file and HTTP trials (M1.01–06).
- [x] M2. Resolve named physical windows once and measure them together on WDF
      and ENVI. Compare raw and corrected results with independent calculations.
      [Named windows and layout trials](../verified-scientific-measurements.md#named-window-calculation)
      passed generated controls in all five layouts (M2.01–05).
      [Four Raman map comparisons](../verified-scientific-measurements.md#independent-raman-measurements)
      passed, including the blind map2 check (C.04). The
      [offline ENVI controls](../verified-scientific-measurements.md#offline-envi-controls)
      matched all masks and preserved raw reads without units (C.02, C.05).
      [Single-band crops](../verified-scientific-measurements.md#single-band-envi-crops)
      retain the three source calls in both geographic workloads.
- [x] M3. Verify compressed HDF5 chunk reuse, eviction, cleanup and measured costs.
      [Delmic and independent HSpy controls](../verified-scientific-measurements.md#independent-hdf5-checks)
      matched nine new selections, including a wavelength seam and an
      unallocated chunk (M3.01, C.06).
      [File and HTTP trials](../verified-scientific-measurements.md#hdf5-reuse-measurements)
      needed only two Delmic inflations and eleven HSpy inflations with
      enough space. Repeats needed none (M3.02–04).
- [x] M4. Inspect real inputs and plan measurements without reading during a dry run.
      [WDF dry runs](../verified-scientific-measurements.md#wdf-acquisition-and-dry-runs)
      issue zero reads after bounded acquisition (M4.03).
      The [portable example and local CLI](../measurement-jobs.md) passed
      browser and packed consumer checks (M4.01, M4.05).
      [BCF acquisition](../verified-scientific-measurements.md#bcf-acquisition-and-refusals)
      reports a sparse map, a missing calibration and full member scans.
      [SAFE dry runs](../verified-scientific-measurements.md#sentinel-2-acquisition-and-planning)
      report missing bands and JP2 scan bounds. All three readers
      passed inspection and refusal tests (M4.02, M4.04).
- [x] M5. Execute the plan, save a project and independently verify results and masks.
      [WDF graph execution](../verified-scientific-measurements.md#wdf-execution)
      matched the StreamLine reference. Original, subset and integrity
      checks passed, including independent NumPy replay and a browser job
      rerun in Node (M5.02–05).
      [BCF replay](../verified-scientific-measurements.md#bcf-execution-and-memory)
      matched three original maps.
      [Sentinel-2 verification](../verified-scientific-measurements.md#sentinel-2-execution-and-verification)
      reproduced all 135 NDVI values and masks from three crops (M5.01).
- [x] M6. Write, resume and independently reopen a calibrated multichannel OME-Zarr stack.
      The [selected profile](../verified-scientific-measurements.md#selected-ome-zarr-profile)
      is one calibrated CZYX image in NGFF 0.4 on Zarr v2 (M6.01).
      [Preflight](../verified-scientific-measurements.md#czyx-preflight)
      reports field losses, bounded storage and calibration refusals (M6.02).
      [Chunk writes and recovery](../verified-scientific-measurements.md#chunk-writes-and-recovery)
      passed on Node and three browsers. Two interrupted Leica exports
      resumed with byte-identical results. The packed example also resumed
      after moving the source directory (M6.03–04).
      [Independent stack verification](../verified-scientific-measurements.md#independent-stack-verification)
      checked all 7,340,761 native samples in three exports.
      [Virtual and persisted reads](../verified-scientific-measurements.md#virtual-and-persisted-access)
      matched for 57,600 crops at 1, 10 and 100 sets (M6.05).
- [x] C. Check the companion corpus, new measurements, rights and coverage deltas.
      [Base inventory](../verified-scientific-measurements.md#baseline-evidence)
      verified 989 distinct input blobs and 700 passes in 701 cases (C.01).
      [Three instrument acquisitions](../verified-scientific-measurements.md#new-instrument-acquisitions)
      add five exact checks with zero added vendored bytes (C.10).
      [Bruker count comparisons](../verified-scientific-measurements.md#bruker-count-comparisons)
      cover four stored spectra, three mapped acquisitions and a sparse
      file. Index reads remain available without energy calibration (C.07).
      [Sentinel-2 offsets and masks](../verified-scientific-measurements.md#sentinel-2-offsets-and-masks)
      cover calibrated scene edges and offline STAC replay (C.08).
      The [CZYX control](../verified-scientific-measurements.md#calibrated-ome-zarr-control)
      adds six checks (C.09). The [selection count](../verified-scientific-measurements.md#independent-selection-count)
      reaches 46 distinct regions and five windows on 18 logical datasets (C.03).
      The [source and evidence audit](../verified-scientific-measurements.md#source-and-evidence-audit)
      checks all 99 materialized paths and 98 unique inputs (C.11).
      [After the additional checks](../verified-scientific-measurements.md#corpus-after-the-additional-checks)
      corpus `d175ac8` covers 57 distinct new regions and five optical
      windows over 21 logical datasets. The 29 focused cases use 104
      different inputs in 105 paths.
- [x] [Additional checks](../verified-scientific-measurements.md#additional-checks)
      cover real acquisitions, another HDF5 layout, differential tests,
      remote access, independent scoring and a second signal domain.
      Two [ENVI acquisitions](../verified-scientific-measurements.md#envi-acquisitions)
      add a natural unit refusal and a calibrated dark line (EX.01).
      [EIGER](../verified-scientific-measurements.md#eiger-frame-reuse)
      shares one opt-in budget across numbered files. All 108 passes
      matched the reference. With both frames cached, repeats needed
      no LZ4 decoding or source reads (EX.02).
      [Seeded comparisons](../verified-scientific-measurements.md#seeded-layout-comparisons)
      matched an independent scalar calculation over 1,024 generated
      cubes in five layouts and three fallback executions (EX.03).
      [Remote measurements](../verified-scientific-measurements.md#repeated-remote-measurements)
      matched independent values and masks on 600 queries. Client and
      server agreed on every request count and byte total (EX.04).
      [Offline evaluation tasks](../verified-scientific-measurements.md#offline-evaluation-tasks)
      include two required refusals. The independent scorer rejected
      six damaged answers and accepted six corrected answers. Only
      scripted practice trials ran (EX.05).
      [Bruker controls](../verified-scientific-measurements.md#packed-spectra-on-bruker-maps)
      matched all 756 executions on three real maps. The packed path
      decodes each selected pixel once. Sparse channels can use the
      earlier plane path. All four saved plane jobs replayed exactly (EX.06).
- [x] QA. Verify the packed package, browsers, benchmarks and offline comparisons.
      The [final checks and examples](../verified-scientific-measurements.md#final-integration-checks)
      cover a saved Raman job, an independent comparison and a Leica
      export. All 146 smoke and 116 range workloads passed (QA.01, QA.04).
      The [package checks](../verified-scientific-measurements.md#package-boundaries)
      cover the explicit imports and both dedicated budgets.
      The [first full comparison](../verified-scientific-measurements.md#first-full-comparison)
      preserved all earlier verdicts and added ten passes (QA.02).
      [Storage and bundle review](../verified-scientific-measurements.md#storage-and-bundle-review)
      reconciled CLI reads with a file trace, checked an uncalibrated
      refusal and covered caller buffer reuse and incomplete original
      replay. All 18 browser runs matched every file (QA.03).
      [Job budget review](../verified-scientific-measurements.md#job-budgets-and-receipts)
      corrected fractional-sample estimates and alignment accounting.
      All 1,892 executions matched the estimated WDF reads. The verifier
      also rejects impossible cost receipts (QA.03).
      [Source binding checks](../verified-scientific-measurements.md#reusing-input-objects)
      confirmed that changing a caller's input object while opening
      cannot mix the source digest and the measured values. The run
      captures the identity requirement and subset choice at entry (QA.03).
      SIGINT and SIGTERM cleaned up a partial CLI write. A directory
      left by SIGKILL failed verification and stayed untouched on retry.
      A [full-height Sentinel-2 measurement](../verified-scientific-measurements.md#checking-all-sentinel-2-inputs)
      exposed a JPEG 2000 packet header ending in FF. The saved plan now
      succeeds. All 323 native input tiles match Rasterio and six
      additional jobs match NumPy exactly (QA.03, corpus `eb20ab0`).
      [Diagnostic checks](../verified-scientific-measurements.md#private-input-in-diagnostics)
      cover private field names, units and ROI references in CLI errors
      and altered bundles. The original unit and field requirements
      still apply (QA.03).
      [Stack write checks](../verified-scientific-measurements.md#keeping-the-stack-bound-to-its-source)
      pin the reader during preflight and detect a sink that changes
      metadata. Late browser cleanup preserves newer output. Paired
      Leica conversions produced identical bytes (QA.03).
      [Native sample checks](../verified-scientific-measurements.md#native-words-and-calibrated-positions)
      cover all four output types with Python. Preflight now checks
      positions inside the grid, reversal rounding and the 24-bit RGB
      range. The two generated controls match all 144 sample words,
      including signed zero and NaN payloads (QA.03, corpus `7716d17`).
      [Resume checks](../verified-scientific-measurements.md#checking-a-checkpoint-before-repairs)
      cover conflicts before the first repair and replacement files with
      matching prefixes. Both an interrupted Leica export and a torn
      chunk resumed with 117 identical files and independent readback
      of every native sample (QA.03).
      [Spectral precision](../verified-scientific-measurements.md#preserving-spectral-precision)
      now covers negative zero in a one-channel integral and validates
      the declared plane format before conversion. Prepared operations
      keep their original reader methods. All 1,024 layout seeds and
      15 browser cases passed (QA.03).
      [Disjoint selections](../verified-scientific-measurements.md#disjoint-channels-in-one-window)
      now read just the chosen intervals at a point. A two-channel
      window on a permuted axis went from 262,144 to 8 bytes. The
      eight dense WDF checks retained their original results (QA.03).
      [Contiguous ENVI bands](../verified-scientific-measurements.md#contiguous-envi-bands)
      share a bounded read. All 1,600 Headwall column sums agreed
      with NumPy. The full line took three reads instead of 978.
      Native readers release their file session before returning a
      tile. File replacement, cancellation and byte limits have
      focused coverage (QA.03).
      [HDF5 file replacement](../verified-scientific-measurements.md#replacing-an-open-hdf5-file)
      now invalidates decoded reads even on a cache hit. File and
      HTTP checks on four workloads retained the same sample bytes
      and decode counts. A filesystem check adds time on local
      cache hits (QA.03).
      [Whole spatial chunks](../verified-scientific-measurements.md#fitting-spatial-chunks-into-a-result-tile)
      now fit within a 24-byte plane limit for the HSpy control.
      The two-chunk cache needed 11 inflations instead of 28.
      File and HTTP runs matched 245 values and validity flags.
      Tests cover disjoint channels and transposed selections
      (QA.03).
      [Evaluation receipts](../verified-scientific-measurements.md#checking-evaluation-receipts)
      now require agreement on arithmetic, project hashes and costs.
      Corpus `e5e7dd7` rejected 39 inconsistent submissions and
      accepted the valid numeric jobs with two sets of limits
      (QA.03, EX.05).
      Corpus `d175ac8` also checks
      [replay selections](../verified-scientific-measurements.md#replaying-the-recorded-selection)
      separately from output pixels. The 29 focused cases and five
      exports passed. All 66 altered stack receipts failed (QA.03).
      [Packed examples](../verified-scientific-measurements.md#packed-jobs-across-runtimes)
      reproduced the same jobs on Node 22, 24 and 26. The browser
      example uses the project serializer so a saved plan also
      matches CLI output byte for byte (M4.05, M5.05, QA.03).
- [x] [Fit WDF execution to tighter byte limits](../verified-scientific-measurements.md#fitting-wdf-reads-to-a-byte-limit)
      while retaining the read count and kernel limits. Five full-map
      plans reproduced all 15,435 values and masks independently with
      and without the original source. Across 6,048 test budgets, all
      1,222 previously accepted jobs kept the same plans and 598 more
      fit (M4.03, M5.01, QA.03).
- [x] Typecheck the [portable examples](../verified-scientific-measurements.md#packed-jobs-across-runtimes)
      in a packed install with browser, worker and Node declarations
      separately. The same package reproduced 89 files across three
      Node versions and 53 files in each browser worker (M4.05, M5.05,
      M6.03, QA.01).
- [x] [Compare both builds on both corpus revisions](../verified-scientific-measurements.md#comparing-both-corpus-revisions).
      The original 701 case records matched except for time and peak
      RSS. On corpus `d175ac8`, 15 named-window cases moved from
      unsupported to passing. The pre-existing GSC case remains
      unsupported (QA.02, QA.03).
- [x] [Reopen jobs with their recorded limits](../verified-scientific-measurements.md#reopening-a-job-with-its-limits).
      Both TypeScript openers and the CLI check the complete saved
      profile. Planning and replay preserve cancellation. All 350 files
      from held and reopened sessions matched after six cancellations
      (M4.05, M5.01, M5.04, QA.03).

### Scientific measurement workbench

Use the [follow-up checklist](../scientific-measurement-site.md) for
the acceptance tests, revision pairs and evidence. The web tools
use the same public scientific APIs as the local examples.

- [x] R1–R3. Preserve the reviewed heads, contracts and earlier results.
- [x] W1–W6. Link the unreleased guides and include rights-cleared examples in the site build.
- [x] A, B, D and V. Verify the three tools in Chromium, Firefox and WebKit.
- [x] P and T. Read earlier results and run the installed CLI independently.
- [x] C, L and E. Check companion data, resource costs and fresh evaluations.
- [x] R4, R5 and Q. Verify the cumulative changes and both review branches.
  The [tested revisions](../scientific-measurement-site.md#tested-revisions) passed
  both repository workflows. GitHub could not compare the older CodeQL configuration
  on main. The analysis job passed and the separate result had zero annotations.

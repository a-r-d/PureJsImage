# PureJsImage roadmap

PureJsImage is building a broad suite of first-party image codecs around one
portable image and raster-processing model. The implementation has three
complementary layers:

1. a permanent, first-party reference engine written in strict TypeScript;
2. optional per-codec accelerators written in Rust and compiled to WebAssembly;
   and
3. an optional future WebGPU compute backend for sufficiently large, parallel
   pixel workloads.

The TypeScript reference comes first and remains supported permanently. It
defines format behavior, safety limits, capability boundaries, conformance
fixtures, memory expectations, and the fallback available in every supported
runtime. Rust/WASM and future compute implementations accelerate that contract;
they do not become separate products or requirements for basic functionality.

Every codec follows the same durable lifecycle: implement a coherent first-party
subset, publish its checked capability contract, validate it against permanent
conformance and hostile-input corpora, make execution bounded where the format
permits it, add practical encode or broader decode depth, and introduce optional
acceleration only when measurements justify the added implementation.

## North star

For common image workflows, PureJsImage should be:

- fast enough for production JavaScript services;
- low-memory enough to reduce practical AWS Lambda memory tiers and OOM risk;
- portable across Node.js, modern browsers, and other capable JavaScript
  runtimes without native addons or external binaries;
- explicit about unsupported input instead of returning plausible corruption;
- broad enough to cover many real image codecs and basic transformations; and
- able to opt into substantially faster WASM or WebGPU execution without
  changing the application-facing pipeline; and
- able to select acceleration per operation and workload from measured total
  cost, rather than assuming that the most specialized available backend is
  always fastest.

## Ordinary image priorities

Start with **one upload, multiple outputs**. A service should be able to turn a
phone photo into thumbnails, responsive images and a fallback JPEG without
paying for an independent decode for every file. Then give the service control
over output size and working memory.

The IDs below stay with the proposals if priorities change. The order is a
recommendation. Effort estimates are relative. The first six priorities are implemented.
The [developer adoption phase](#developer-adoption) is underway alongside
codec work.
See the [delivery plans](#ordinary-image-delivery-plans) for the scope and
tests for each item. The [codec manifest](capabilities/manifest.json) records
current support.

| Order | ID | Work | Effort | First result to measure |
| ---: | ---: | --- | --- | --- |
| 1 | 1 | [Shared decoding](#1-multiple-outputs-from-one-upload) | High | [Six files from one photo](README.md#make-several-sizes-from-one-upload) |
| 2 | 2 | [File-size targeting](#2-file-size-targets) | Medium | [A photo under 500,000 bytes](README.md#fit-a-file-under-a-byte-limit) |
| 3 | 3 | [Working memory limits](#3-working-memory-limits) | High | [JPEG thumbnails under a 64 MiB buffer limit](README.md#limit-jpeg-working-memory) |
| 4 | 4 | [Smart cropping](#4-smart-cropping-and-focal-points) | Medium | Keep the subject in square and wide crops |
| 5 | 5 | [PNG optimization](#5-png-quantization-and-compression) | Medium to high | Smaller screenshots and graphics with alpha |
| 6 | 9 | [Raw pixels and Canvas](#9-raw-pixels-and-canvas) | Medium | Pass pixels between tools without an encode step |
| 7 | 6 | [AVIF decoding](#6-faster-avif-decoding) | High | Faster photo conversion and thumbnails |
| 8 | 8 | [Browser workers](#8-browser-workers) | Medium to high | Responsive editing during large conversions |
| 9 | 7 | [WebP speed and quality](#7-webp-speed-and-compression-quality) | Medium to high | Faster reads and smaller files at matched quality |
| 10 | 15 | [Comparative benchmarks](#15-comparative-benchmarks) | Medium | Reproducible results across libraries and runtimes |
| Later | 10 | [Image similarity](#10-image-similarity-and-statistics) | Medium | Find near-duplicates in a photo collection |
| Later | 11 | [Static SVG](#11-static-svg-rasterization) | Very high | Render icons and logos to raster formats |
| Later | 12 | [Animation editing](#12-animation-editing) | Medium to high | Edit a clip while preserving timing and transparency |
| Later | 13 | [Stream adapters](#13-streaming-input-and-output) | High | Start processing before the upload finishes |
| Later | 14 | [Bundle size and startup](#14-bundle-size-and-cold-starts) | Medium | Load only the code a small application needs |

Use the existing [benchmark suite](benchmark/README.md) from the first change.
Item 15 expands the public comparison. It can draw on results collected while
the other items are in progress.

## Developer adoption

Follow the [adoption plan and experiment log](https://github.com/PureJsImage/PureJsImage/blob/main/docs/developer-adoption.md).
The [EXIF orientation kit](https://purejsimage.com/exif-orientation-test/),
[React upload](examples/react-upload/), [thumbnail endpoints](examples/image-endpoints/)
and [migration playground](examples/migrations/playground/) give developers
examples to run and cite. Measure independent references and downstream use.
Keep analytics exports and draft pitches private.
Start with three jobs. Resize a JPEG in Node.js, compress a photo before upload
and convert typed arrays or Canvas pixels to PNG. Keep the original examples
and their tests in the same change as each guide.

The first question is whether they can find a working example and use it
in their own app. Treat search phrases as hypotheses until we have query data.

1. **Find the gap.** Check the sitemap, indexing, canonical URLs and search
   queries in Search Console. Record 28 days of impressions, clicks and landing
   pages for branded and non-branded queries separately. Compare these with
   organic sessions and engagement on the same pages. First-user attribution
   alone cannot tell us which queries brought people back.
2. **Help a developer finish a task.** Start with the
   [raw pixels guide](docs-astro/src/pages/raw-pixels.astro). Test queries
   such as “convert RGBA Uint8Array to PNG in Node.js”, “resize ImageData”
   and “Canvas to PNG in JavaScript”. Keep related recipes together. Include
   a working demo, one copyable example per runtime and the minimum package
   version once released. Run the examples against the published package
   in clean Node and browser projects before promoting them.
3. **Reach developers where they work.** Link the most useful recipes from
   the npm README and GitHub. Use the [browser and Node upload examples](https://github.com/PureJsImage/PureJsImage/tree/main/examples/jpeg-upload). Ask early users where they got stuck. Use the answers
   to choose between a migration guide, a framework example or an API change.
4. **Measure use.** Review successful sample runs, copied examples and npm or GitHub clicks
   on the landing pages. Keep file names, images and pixel data out of
   analytics. Review opt-in feedback, new public dependents and repeat usage
   alongside package downloads. A click or a download alone cannot establish
   production use.

After 28 days, compare each landing page with the previous window. With few
impressions, check indexing and topic choice. With impressions but few clicks,
revise the title and answer. With clicks but few successful demos, test the
example and fix the first failure. Record counts, changes and the next experiment
before adding more pages. Reuse successful examples for byte-limited uploads,
smart cropping and transparent PNG compression.

## Permanent foundation: strict TypeScript reference engine

This is the project's permanent implementation layer, not a phase that ends
when accelerators arrive.

### 1. Harden the shared pipeline

- Preserve lazy execution, bounded reads, strict limits, and immutable
  pipelines.
- Keep codec registration modular so applications ship only the formats they
  accept.
- Avoid full-frame RGB/RGBA materialization whenever codec structure permits a
  bounded row, MCU, strip, tile, or superblock working set.
- Keep malformed and hostile input handling part of the normal conformance
  suite.

### 2. Build broad codec coverage

Current practical implementations cover PNG, JPEG, GIF, WebP, BMP, ICO, TIFF,
JPEG XL, JPEG 2000, AVIF, QOI, Netpbm and PFM, TGA, Radiance HDR and
HEIF/HEIC, with capability depth documented separately for each codec. CUR has
a tracked implementation plan. JPEG 2000's first decode subset is available;
bounded reduced-resolution and region decode remain roadmap work.

HEIF/HEIC must remain experimental and explicitly imported from
`purejsimage/codecs/experimental/heic`. It is intentionally excluded from the
root package, `allCodecs`, and automatic demo registration; its patent and
licensing notice is part of the permanent codec contract.

The goal is not to claim an entire specification prematurely. Each codec
should first provide a useful, coherent subset for common files, fail
explicitly outside that subset, and expand against pinned real-world fixtures.

### 3. Complete the basic transform layer

- Metadata inspection without unnecessary pixel decoding
- EXIF orientation and safe auto-orientation
- Crop and region propagation toward decoders
- Nearest, bilinear, bicubic, and Lanczos resize paths
- Alpha flattening and common color-space conversion
- Practical encoders and quality controls where the format permits them

Transforms should be fused or pushed into codecs when that reduces decoded
work, copies, or peak memory.

Native sample precision is now part of the ordinary pipeline contract. Crop,
flip, EXIF orientation, and quarter turns preserve every fixed-width
interleaved pixel format byte for byte. Resize operates directly on priority
16-bit and float32 formats, and 16-bit PNG can remain native through supported
transforms and PNG output. Precision reduction uses `convertPixelFormat()` or
an encoder-attributed terminal conversion. Next work in this area is planar
YUV transform support, high-depth arbitrary-angle rotation, and reducing the
compact retained state needed by Adam7 decode.

Execution evidence is now an explicit package entry. Summary and trace sessions distinguish
logical reads from physical range transfers, expose ordinary pipeline plans, record analysis
providers and tile-runtime cache ownership, and report only PureJsImage-managed bytes. Raster X-Ray
uses this API in a browser worker. Shared scientific reader, document, dataset, plane, series,
source-block, and conversion boundaries emit compact block dependencies for OME-Zarr, WSI, and Geo
without replacing their useful format-specific counters.

Phase 3 is in progress. The flagship now has an explicit 4D-STEM analysis bundle, a deterministic
processed MIB acquisition, a linked browser workspace, and a generated generic browser reader
catalog with bounded probing. Remaining work is limited to final validation and release-authorized
hardening. The detailed acceptance checklist lives in
`docs/architecture/flagship-scientific-explorer.md`.

The [scientific imaging roadmap](docs/purejsimage-scientific-roadmap.md) lists
60 targets across 12 disciplines. It identifies the first 12 projects and the
measurements needed to verify each reader on real data. The
[progress report](docs/scientific-roadmap-progress.md) links each target to
its tests and records browser reads on selected public files.

The [verified measurements milestone](docs/verified-scientific-measurements.md)
tracks the cost of measuring several spectral windows together, replaying a
saved region and writing a calibrated stack.

### 4. Make the reference engine fast and measurable

- Prefer TypedArrays, monomorphic kernels, reusable scratch buffers, and
  precomputed coefficients in hot loops.
- Track wall time, throughput, peak RSS, external memory, output correctness,
  and lossy quality/size where relevant.
- Pin real phone, camera, browser, editor, and adversarial fixtures.
- Treat a fast invalid output as a failed benchmark.

### 5. Keep every runtime boundary explicit

- Keep codecs, pipeline planning, limits, and hot pixel kernels independent of
  Node globals and built-in modules.
- Preserve the established Node.js path, Buffer, zlib, and temporary-file
  adapters without adding browser checks to hot loops.
- Support browser File/Blob, ArrayBuffer, Uint8Array, Blob output,
  CompressionStream, and origin-private temporary storage through an explicit
  browser entry point.
- Use a strictly bounded memory fallback when browser private storage is
  unavailable, and fail explicitly above that bound.
- Gate releases on a browser bundle with no Node built-ins plus real-browser
  decode, transform, and encode coverage.

### Reference-engine maturity signal

A reference codec is mature when its common subset has pinned conformance
coverage, useful pipeline integration, explicit unsupported boundaries, hostile-
input coverage, and a measured memory class. Reference implementations continue
to deepen after optional accelerators begin.

## Phase 2: optional Rust/WASM codec acceleration

After a codec has a stable TypeScript reference and conformance corpus, it can
gain a Rust implementation compiled to WebAssembly.

### Provider contract

Each accelerator must:

- be explicitly installed and registered by the application;
- preserve the public codec and pipeline contracts;
- use the same input limits, error categories, metadata semantics, and output
  validation as the TypeScript reference;
- pass the same permanent fixture corpus and differential tests;
- remain optional, with no implicit network fetch or runtime download; and
- fall back cleanly to the TypeScript implementation when it is not loaded.

The default `purejsimage` package retains a zero-runtime-dependency strict
TypeScript reference engine. The explicitly imported JPEG and PNG accelerators
now establish the provider boundary, lifecycle, fallback behavior, and
differential conformance pattern for later codecs.

### Ongoing delivery order

1. Keep the shipped JPEG and PNG accelerators aligned with their reference
   codecs, permanent fixtures, browser behavior, and memory contracts.
2. Extend acceleration to another mature codec only after a representative
   workload demonstrates a meaningful practical gain.
3. Apply the model to computationally heavy AVIF and HEIF/HEIC paths as their
   first-party reference subsets mature.
4. Give mature reference codecs optional Rust/WASM paths in order of measured
   workload impact rather than specification size.
5. Consider WASM SIMD and threads only after the single-threaded provider and
   memory model are stable.

## Phase 3: optional WebGPU acceleration for large jobs

WebGPU is a long-term compute backend for large, regular workloads. It is not a
replacement codec implementation and is not the next step for every operation.
Parsing, validation, codec control flow, and the portable fallback remain in the
TypeScript or optional WASM layers.

### Explicit opt-in and capability probing

The WebGPU backend will use a separate import and explicit registration. The
following is illustrative rather than a committed package or API name:

```ts
import { createImageLibrary } from 'purejsimage'
import { webGpuAccelerator } from 'purejsimage/accelerators/webgpu'

const images = createImageLibrary({ accelerators: [webGpuAccelerator] })
```

Importing `purejsimage`, `purejsimage/browser`, or a codec entry must never load,
bundle, initialize, or download WebGPU support. Applications that do not opt in
must retain exactly the reference-engine behavior and dependency graph.

In browsers, the provider can probe the standard entry point, request an
adapter, inspect its features and limits, and request a device. A missing entry
point, a `null` adapter, insufficient limits, a failed device request, or a lost
device means that the provider cannot serve that job. WebGPU is exposed only in
secure contexts, including worker contexts, so availability must be discovered
where the work will actually run.

```ts
async function requestWebGpuDevice(): Promise<GPUDevice | null> {
  if (!("gpu" in navigator)) return null

  const adapter = await navigator.gpu.requestAdapter()
  if (!adapter) return null

  // Check adapter.features and adapter.limits for the requested kernels first.
  return adapter.requestDevice()
}
```

The final provider interface will keep environment probing outside the planner
and hot loops. Conceptually, it must answer three separate questions:

1. Is this backend present and usable?
2. Can it express this exact operation with the required limits and semantics?
3. Is it expected to beat the other registered backends for this particular
   job after setup, transfer, dispatch, and readback costs?

Declining a job is normal provider behavior, not an error and not a reason to
weaken the operation.

### Selection is progressive, not a fixed ranking

The planner will choose a backend per operation or fused operation group. It
will not blindly prefer `WebGPU > WASM > JavaScript`:

```text
registered and available?
        |
        no  -> try the next equivalent backend
        |
       yes
        v
exact semantics and limits supported?
        |
        no  -> try the next equivalent backend
        |
       yes
        v
estimated total cost and memory are better?
        |
        no  -> use WASM or optimized JavaScript
        |
       yes
        v
use WebGPU for this operation group
```

A small resize will usually stay on optimized JavaScript because GPU setup and
copies can dominate its useful work. A large resize followed by color
conversion and sharpening is a stronger candidate because kernels can be fused
or chained while intermediates remain on the device. The initial selection
model will use conservative thresholds measured per operation and validated on
representative devices. It can become a calibrated cost model only after the
benchmark corpus contains enough evidence.

The intended progression is therefore workload-dependent, for example:

| Workload shape | Likely first candidate | Reason |
| --- | --- | --- |
| Tiny image or metadata-only operation | optimized JavaScript | lowest startup and transfer cost |
| Medium compute-heavy codec or transform work | WASM, when registered | predictable CPU acceleration and portable fallback |
| Large, regular, preferably fused pixel work | WebGPU, when registered and profitable | enough parallel work to amortize setup and transfers |

These are planning rules, not hardcoded size guarantees. Benchmarks will set
and revise the actual crossover points.

### Initial GPU scope

The best first candidates are regular, massively parallel kernels with stable
memory access:

- resize and resampling;
- convolution, blur, sharpen, and similar neighborhood filters;
- color conversion, including RGB/YUV transforms;
- tone mapping;
- alpha compositing, premultiplication, and flattening; and
- selected transform or in-loop filter kernels whose codec semantics are
  already stable in the reference implementation.

The initial GPU backend will not attempt to move an entire codec to the GPU.
The following work remains a poor first fit:

- metadata, TIFF directory, JPEG marker, or ISOBMFF box parsing;
- input validation and allocation policy;
- branch-heavy entropy decoding and codec control flow;
- operations whose exact semantics cannot be reproduced by the GPU kernel; and
- small images that cannot amortize initialization and transfer cost.

An eventual mixed pipeline may therefore parse and entropy-decode in
TypeScript/WASM, run a large transform/filter/color group on WebGPU, and return
to TypeScript/WASM for remaining codec work and encoding.

### Memory rules for GPU work

WebGPU must advance the low-memory north star, not merely reduce elapsed time.
The planner must account for CPU staging buffers, GPU buffers or textures,
intermediate resources, and readback buffers together.

- Never select WebGPU when it requires a source-sized RGBA materialization that
  an equivalent bounded JavaScript or WASM path avoids.
- Prefer tiled or striped uploads, bounded staging buffers, and fused kernels
  that keep intermediates on the device.
- Check adapter and device limits before allocating or dispatching.
- Reuse device resources where doing so is bounded and does not retain
  source-sized state between jobs.
- Include transfer and accelerator memory in benchmarks; a lower JavaScript
  heap measurement alone is not a memory win.
- Re-plan from the original input after device loss only when no output has
  been committed and the fallback remains within the caller's memory and work
  limits. Otherwise fail explicitly.

Correctness remains the entry gate. GPU results must pass the same structural,
pixel, alpha, orientation, color, and lossy-quality validation as the reference
path before their timing counts. Numeric tolerances must be operation-specific
and justified; a visually plausible result is not sufficient.

### Runtime policy

**Browsers.** The first WebGPU provider should target the standard browser API
and be usable from workers. It must probe features and limits, handle adapter
and device loss, and fall back without changing the requested workflow.

**Node.js.** The core provider contract must not depend on Node having a built-in
WebGPU API. Current Node.js documentation describes a partial `navigator` but
does not expose `navigator.gpu`. A future standard Node API, or a separately
reviewed explicit host adapter, can implement the same provider boundary without
changing codecs or the pipeline API. No third-party processing implementation
will be copied, vendored, or smuggled into production code through that adapter.

**AWS Lambda.** The documented standard Lambda architectures are `arm64` and
`x86_64`, so the supported Lambda plan remains optimized JavaScript with
optional WASM. If no usable GPU provider is explicitly registered, probing is
skipped or declines and the planner continues on CPU without treating that as a
failure.

### Delivery plan

1. Generalize the optional provider contract around explicit registration,
   capability discovery, operation support, memory ownership, and clean
   decline/fallback behavior. Do not expose speculative public names yet.
2. Add backend-neutral correctness and benchmark cases that compare JavaScript,
   WASM, and GPU candidates against the same pinned inputs and validation.
3. Prototype browser WebGPU with one large resize and one fused
   resize/color/alpha workflow. Measure cold initialization, warm execution,
   upload, dispatch, readback, CPU time, and total memory separately.
4. Establish conservative, operation-specific crossover thresholds. Keep CPU
   selected below the measured break-even point.
5. Add bounded tiling and resource reuse before broadening kernel coverage.
6. Expand to convolution, tone mapping, and selected codec-adjacent filters only
   where the reference semantics and conformance corpus are already stable.
7. Evaluate a Node provider only when its runtime boundary, deployment cost,
   and portability can be documented without changing the default package.

### Phase 3 exit signal

The first WebGPU phase is mature when at least one large real-world workflow is
measurably faster end to end, stays within an explicitly measured total memory
budget, passes the same permanent output validation as the reference path, and
falls back cleanly on browsers and runtimes without a usable adapter.

Platform assumptions in this section are based on the current
[WebGPU specification](https://gpuweb.github.io/gpuweb/),
[Node.js globals documentation](https://nodejs.org/api/globals.html), and
[AWS Lambda architecture documentation](https://docs.aws.amazon.com/lambda/latest/dg/foundation-arch.html).
They must be rechecked when implementation begins.

## Invariants across every backend

- The TypeScript implementation remains readable, first-party, and usable.
- Optional acceleration never weakens hostile-input validation.
- No codec or operation silently loads, bundles, downloads, or registers an
  accelerator.
- Backend selection preserves exact operation order and semantics; an
  accelerator must decline rather than approximate an unsupported workflow.
- Correctness and bounded memory come before throughput claims.
- Specialized fast paths may coexist when benchmarks justify them.
- Compatibility claims must point to pinned fixtures and reproducible tests.

## Near-term priorities

### Application-platform status

Shipped groundwork now includes labeled-axis `ScientificDataset` descriptors, portable
`RasterBlock` reads, one-time native `NumericTile` conversion, explicit scientific reader
registries, JSON-safe operation/value descriptors, separate executable providers, trusted local
extension bundles, versioned analysis graphs and migrations, source identities and provenance,
immutable workspace commands, calibrated ROI geometry/sampling, bounded result types, a lazy tile
runtime, and the initial strict TypeScript scientific operations. All application entries are
explicit subpaths; the ordinary image pipeline remains separate.

The following remain deliberately deferred:

- explicitly registered WASM operation providers and WebGPU providers, selected by measured total
  setup, transfer, compute, readback, and memory cost rather than backend rank;
- a permissioned Worker or iframe RPC host for untrusted extensions—the current registry is trusted
  in-process code and is not a sandbox;
- FFT and frequency-domain transforms, registration, segmentation, crystallographic indexing,
  phase identification, and other materials-specific algorithms;
- mutable dirty-region painting/editing and its generation/invalidation policy;
- cloud storage, authentication, collaboration, comments, and server-side workspace services; and
- a package-owned viewport policy or application persistence envelope unless multiple real clients
  demonstrate a reusable contract.

### Continuing codec and raster work

- Deepen real-world decode compatibility at every checked codec boundary,
  especially the active AVIF, JPEG 2000, TIFF, WebP, and experimental HEIF
  subsets.
- Expand first-party encoding where real files expose gaps, including AVIF.
  Track the remaining subsets in the [codec manifest](capabilities/manifest.json).
- Continue lowering peak memory in common JPEG, PNG, WebP, AVIF, and HEIF
  resize pipelines without hiding source-sized fallbacks.
- Expand TIFF, OME-TIFF, GeoTIFF/COG, whole-slide, and N-channel raster depth
  through the shared source, profile, and raster APIs.
- Keep bundle-size, correctness, independent conformance, and isolated-process
  memory measurements reproducible in the repository.
- Preserve real Chromium, Firefox, and WebKit coverage for shared browser
  behavior.
- Extend the optional accelerator suite only when a stable TypeScript
  reference and measured workload justify it.
- Preserve backend-neutral operation plans so later WASM and WebGPU providers
  can decline, accept, or fuse work without changing public pipeline semantics.

## Ordinary image delivery plans

Open items are proposals. Their API names and numerical targets are starting
points for experiments. Mark an item complete when its public behavior,
failure cases and measurements are covered by reproducible tests or reports.
Keep the default path single-threaded and portable. Measure explicitly enabled
workers and accelerators separately.

### 1. Multiple outputs from one upload

**Implemented** in [`purejsimage/variants`](README.md#make-several-sizes-from-one-upload)
for still images. Use `variants(image, requests)` to collect bytes or write to
separate sinks. The explicit import keeps the new planner out of the default
bundle. `explainVariants` reports which outputs share a pass and a resize.

**Acceptance criteria**

The [six-output benchmark](benchmark/scripts/measure-variants.ts) writes JPEG
and WebP files at widths 320, 640 and 1280 from the 4000 × 3000 tundra JPEG.
In [VAR-001](benchmark/optimization-log.md#responsive-image-variants), one
decoder replaced six. Logical reads fell from 96 to 16 and returned bytes from
24 to 4 MiB. Warm median time fell from 1,539 to 683 ms. All six files matched
standalone writes byte for byte. The report includes Sharp clones and peak RSS.

[Tests](tests/variants.test.ts) cover orientation, metadata, split passes,
slow and failing sinks and cancellation. [Browser tests](browser-tests/variants.pw.ts)
check the same outputs in Chromium, Firefox and WebKit. The grouping limit
controls which outputs run together. Item 3 adds a working memory limit for JPEG.

### 2. File-size targets

**Implemented** in [`purejsimage/encode-to-size`](README.md#fit-a-file-under-a-byte-limit)
for still JPEG and lossy WebP. The search returns the highest tested quality
that fits. It counts the entire file and reports dimensions, quality, bytes
and attempts. It can reuse up to 8 MiB of resized samples by default.
Only an explicit `fallbackWidth` allows a second, smaller size.

**Acceptance criteria**

[Tests](tests/encode-to-size.test.ts) cover metadata, alpha, sizes that plateau
or reverse, cancellation and impossible limits. A miss raises `LIMIT_EXCEEDED`
before touching the destination. [Browser tests](browser-tests/encode-to-size.pw.ts)
compare both formats with Node. The [benchmark](benchmark/scripts/measure-encode-to-size.ts)
checks a photo, an MMS-sized attachment, a screenshot and a transparent logo
against independent decodes and standalone writes. With a 500,000-byte limit,
the 1600 × 1200 tundra photo took 498,631 bytes as JPEG and 498,918 as WebP.

### 3. Working memory limits

**Implemented** for [JPEG thumbnails and multiple JPEG outputs](README.md#limit-jpeg-working-memory).
`explainImage` and `explainVariants` list the managed buffers and which outputs
share them. `encodeWithBudget` and `variants` enforce `maxWorkingBytes`.
The planner can split passes. It keeps quality and dimensions unchanged and
uses memory for orientation. Unbounded paths fail explicitly.

**Acceptance criteria**

The [local benchmark](benchmark/README.md#jpeg-working-memory) fits three
thumbnails under 64 MiB and rejects a collected 3000-pixel output. It reports
process RSS separately for cold, warm and concurrent runs. AWS Lambda
measurements are deferred by request. [Tests](tests/working-memory.test.ts)
cover exact limits, retained frames, shared buffers, failures before sink
writes and early rejection before allocating progressive coefficients.
[Browser tests](browser-tests/working-memory.pw.ts) check plan and byte parity.

### 4. Smart cropping and focal points

**Implemented** in [resize and smart crop](README.md#pick-a-crop-or-trim-transparent-borders).
Cover resizing accepts nine positions and normalized focal points. Contain
supports the same gravity choices. The separate `smartCrop` helper scores an
oriented preview, maps the rectangle to source coordinates and requests
decoder cropping. `trimTransparent` accepts an alpha threshold.

**Acceptance criteria**

[Tests](tests/smart-crop.test.ts) cover all eight EXIF orientations, off-center
subjects, edge coordinates, transparent borders and empty images.
The [crop benchmark](benchmark/README.md#smart-cropping) compares square,
portrait and banner crops with hand-labeled regions, center crops and both
Sharp strategies. Attention remains opt-in. It missed part of the geyser
and the enclosure on the wide banners and requires a second source pass.

### 5. PNG quantization and compression

**Implemented** in [PNG options](README.md#compare-png-filters-or-reduce-colors).
Lossless still output can compare filter strategies. Opt-in 8-bit indexed
PNG and APNG use a shared palette with adjustable error diffusion, partial
alpha and a 64 MiB default quantizer budget.

**Acceptance criteria**

[Tests](tests/png-quantize.test.ts) check exact lossless samples, visible
error, frame timing, shared colors, repeated frames and the memory limit.
[Browser tests](browser-tests/delivery.pw.ts) exercise both roadmap items.
The [PNG benchmark](benchmark/README.md#png-quantization-and-filtering)
compares bytes, time, peak RSS and error over black and white with pngquant
and Sharp on a logo, gradient, screenshot and photo.

### 6. Faster AVIF decoding

The first [decode pass](benchmark/optimization-log.md#avif-thumbnail-decode-december-12-2026)
reduced the paired median for raw fox decode by 2.74% and for JPEG thumbnails
by 0.94%. All 137 Imazen AVIF inputs kept the same decoded pixels or errors.
The twofold target remains open. Further gains need work on reconstruction.

The separate [encoder experiment](benchmark/optimization-log.md#avif-encoder-speed-december-12-2026)
measures JPEG to AVIF conversion. Its comparisons use exact encoded bytes
and do not count toward the decoder target.

Profile AVIF-to-PNG and AVIF-to-JPEG thumbnails separately. Measure entropy
decoding, intra prediction, inverse transforms, filtering, YUV conversion and
output encoding. Look first for reconstruction work that a crop or downscale
can safely skip. Preserve reference samples needed by neighboring blocks.

**Acceptance criteria**

Aim to halve TypeScript decode time on the pinned fox photo.
Report end-to-end time separately and confirm gains on other photos, tiled
images, alpha and high-depth inputs. Compare decoded samples with independent
AV1 decoders and check that peak memory stays within the existing bounds.

### 7. WebP speed and compression quality

The [lossy effort 6 option](README.md#control-lossy-webp-size-and-memory)
reduced estimated bytes at SSIMULACRA2 70 by 6.8% on Tundra and about 9%
on each of two other photos. The [size and speed comparisons](benchmark/ordinary/README.md#webp-quality)
include the remaining gap on the transparent logo.

The [lossless encoder experiment](benchmark/optimization-log.md#lossless-webp-compression-december-12-2026)
replaced a fixed-width fallback on skewed histograms. At efforts 4 and 6,
24 of 28 outputs shrank and four were unchanged. PureJsImage and Sharp
decoded every test output to the original RGBA bytes. The sample mix and
timing noise limit the conclusion to compression on these inputs.

Profile large VP8 thumbnails and lossless VP8L graphics separately. For lossy
encoding, test prediction modes, rate-distortion decisions, entropy modeling
and filter selection. Compare default and low-memory encoding independently.

**Acceptance criteria**

Keep speed-only changes byte-exact. For compression changes,
compare file sizes at matched SSIMULACRA2 scores against Sharp and jSquash.
Start at score 70 on the tundra photo, then check unseen photos, text, thin
lines and transparent edges. Report alpha accuracy, time and memory with
each size result. Use the [quality curves](docs-astro/src/data/quality-curves.json) as a baseline.

### 8. Browser workers

Implemented in [purejsimage/worker](docs/browser-support.md#run-a-thumbnail-in-a-web-worker).
See the [browser comparisons](benchmark/ordinary/README.md#browser-thumbnail)
and [three-engine tests](browser-tests/image-worker.pw.ts).

The development build adds [phone photo uploads](examples/worker-upload.ts).
It can apply EXIF orientation before crop and resize and search for a JPEG or
lossy WebP within an upload limit. The client now checks `maxQueuedBytes`
before accepting a transfer. The worker can set `maxCacheBytes` to trade
retained pixels for repeated decodes during a quality search.

Offer explicit worker execution for ordinary image jobs with transferable
buffers, progress updates and cancellation. Define when an input is copied
or transferred. Bound queued jobs and worker memory. Keep parallel execution
behind the existing `threads` opt-in.

**Acceptance criteria**

Compare main-thread stalls, time to first progress, total
time and peak memory with the same job on the main thread. Include startup
and transfer costs. Test cancellation, worker failure and reuse in Chromium,
Firefox and WebKit. Verify output parity and cleanup after each failure.

### 9. Raw pixels and Canvas

Implemented in the [ordinary pipeline](README.md#convert-raw-rgba-bytes-to-png).
`fromRaw()` and `toRaw()` handle 8-bit, 16-bit and float32 gray, RGB and RGBA.
The browser entry adds `fromImageData()`, `fromCanvas()` and `toImageData()`.
See the [pixel tests](tests/raw-pixels.test.ts), [browser tests](browser-tests/canvas.pw.ts)
and [live example source](docs-astro/src/scripts/raw-pixels.ts).

**Acceptance criteria**

Round-trip padded rows and views with nonzero offsets.
Reject short buffers and invalid strides before reading pixels. Verify exact
samples where no conversion was requested. Document copies, color conversion
and alpha rounding at the Canvas boundary.

### 10. Image similarity and statistics

Start with a deterministic perceptual hash (pHash) for finding likely duplicates.
Add SSIM comparison, dominant colors, channel statistics and histograms.
Specify how orientation, transparency, color space and image size affect
each result. Reuse bounded thumbnail or row processing where possible.

**Acceptance criteria**

Publish false matches and missed matches on labeled duplicates,
resized copies, recompressed photos and unrelated images. Check statistics
against small hand-computed fixtures and compare results across runtimes.

### 11. Static SVG rasterization

The development build adds [static SVG rasterization](README.md#convert-a-static-svg-icon-to-png)
as a separate import. It supports basic shapes, a subset of path commands,
transforms, solid fills, opacity and simple labels with a supplied font.
Strokes, gradients and clipping remain open. Keep scripts and external
references disabled. Bound nesting, path complexity and rendered dimensions.

**Acceptance criteria**

Compare PNG, JPEG and WebP renders with independently rendered
fixtures. Check edge coverage and alpha separately. Verify that unsupported
input produces an error without running code or fetching resources.

### 12. Animation editing

The development build adds [APNG assembly](README.md#assemble-an-apng-from-pixels)
from full RGBA8 frames with known frame counts. Continue with trimming and
per-frame text or watermarks for GIF, WebP and APNG. Add frame-rate conversion, reversal and
sprite sheets. Measure the cost of retaining encoded WebP frames. Make the
storage or reread cost of reverse playback visible before processing.

**Acceptance criteria**

Compare composited frames, transparency, total duration and
play count with independent decoders. Test repeated frames, partial updates,
disposal, fractional delays and loops at format limits. Measure output size
and peak memory as the number of frames grows.

### 13. Streaming input and output

Add Node readable and writable stream adapters, Web Streams and HTTP response
bodies. Start with sequential JPEG and PNG workflows. Propagate backpressure
and cancellation from the sink to the source. For random access, require a
seekable source or an explicit bounded buffering policy.

**Acceptance criteria**

Demonstrate output before the final input byte arrives on a
supported path. Measure time to first byte and maximum queued bytes. Test
one-byte chunks, a stalled consumer, truncated input and early cancellation.
Verify that unsupported access patterns fail without buffering an entire upload.

### 14. Bundle size and cold starts

Measure import, codec initialization and first operation separately. Compare
metadata-only, decode-only, encode-only and combined applications. Try smaller
entry points and lazy loading where they remove code from real applications.

**Acceptance criteria**

Record minified, gzip and Brotli sizes alongside cold and warm
timings for Node, Lambda, modern browsers and an edge runtime. Verify that a
JPEG-only application loads no unrelated codecs and that optional accelerators
remain absent until registered. Check the cost of the second operation too.

### 15. Comparative benchmarks

The [local comparisons](benchmark/ordinary/README.md) cover all four jobs
below. Lambda measurements still need a separate authorized run.

Expand the [public reports](benchmark/results/public/) around tasks a developer
can reproduce. Start with the six-output upload, a byte-limited attachment,
a large transparent screenshot and a browser thumbnail. Compare Sharp, Jimp,
ImageScript, image-js, jSquash and Pica where each supports the same task.

**Acceptance criteria**

Pin inputs, versions, settings and environments. Publish
commands, raw measurements and variability. Report unsupported cases and
incorrect output separately. Include throughput, absolute peak RSS, startup,
bundle size, browser responsiveness and file size at matched visual quality.
For AWS Lambda, compare concurrency, memory tier, duration and cost per 10,000
successful images with the region, architecture and pricing date recorded.
Publish cases where another library wins alongside PureJsImage's best results.

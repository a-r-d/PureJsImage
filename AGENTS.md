# Repository rules

## Before handing off changes

- Run `npm run check`. It runs the fast test tier.
- When changing JPEG XL encoder, ICC, or color code, also run `npm run test:slow`, or run
  `npm run check:full` for both. The slow tier holds the exhaustive JPEG XL encoder searches listed
  in `vitest.config.ts`. CI runs both tiers for JPEG, JPEG XL, shared code and full runs.
- Run the narrowest relevant benchmark or fixture verification when changing benchmark code.
- The root typecheck skips the viewer and scientific competitor harness files that import
  lane-only packages. When changing those harnesses or the `src` modules they import, install
  both lanes and run `npm run typecheck:lanes` (see `benchmark/README.md`). CI runs it on
  codec and full runs, including changes to the harnesses or library.
- Use existing tools. Before adding a dependency, including for tests, examples, benchmarks or
  tooling, explain in an issue why existing tools cannot meet the need and get maintainer agreement.
  Keep approved packages in `devDependencies` and omit unrelated lockfile changes.
  The core `purejsimage` package must have no runtime dependencies.
- Production codecs and processing code must be implemented in this repository. Do not bundle,
  vendor, copy, or runtime-import a third-party implementation to disguise a dependency as local
  package contents. Dev dependencies may be used only as test or benchmark oracles.

## Integration packages

- Keep integrations in `packages/*` as independently versioned npm workspaces.
  They depend on `purejsimage` at runtime. Import only its public exports. Never
  import an integration from core or load an accelerator automatically.
- Declare host frameworks as peers and pin the tested versions in each workspace's
  development dependencies. The dependency approval rule still applies to new
  external packages. Keep framework code, tests and examples out of the core tarball.
- Run `npm run integrations:check` for integration changes. Check the packed files
  and consumer installs against both published and local core. Read
  [the runbook](docs/integrations.md) before changing compatibility or release metadata.
  The release manager and separate authorization rules below apply to each package.

## Application platform program

- A large, staged application-platform implementation is in progress. Its architecture, approved
  decisions, ten-PR runbook, and authoritative progress checklist live in
  `docs/architecture/application-platform.md`.
- Before application-platform work, read that document through the checklist at the bottom and
  reconcile the current prompt with its approved alpha-release policy and dependency boundaries.
- Update the checklist in the same change as related work. Mark an item complete only after its
  stated acceptance gates pass, and record any intentional deferral or superseded requirement.
- Application-platform contracts may evolve while unreleased. Completed surfaces may land
  incrementally, but release hardening, compatibility promises, version changes, and publication
  require explicit release authorization.

## Releases

- When preparing, verifying, publishing, or auditing a release, follow the `release-purejsimage`
  repository skill in `.agents/skills/release-purejsimage/SKILL.md`.
- Only release manager Aaron Decker (`a-r-d`) publishes releases. Do not infer permission to change
  versions, create tags, push release commits, publish to npm, or create GitHub releases.
- Never request, expose, or store release credentials or npm one-time passwords.

## Codec capability rollouts

- When adding, expanding, restricting, deprecating, or documenting a codec capability, follow the
  `rollout-codec-capability` repository skill in
  `.agents/skills/rollout-codec-capability/SKILL.md`.
- Treat `capabilities/manifest.json` as the only manually edited source for published codec support.
  Regenerate README, codec pages, website tables, public JSON, and compatibility expectations; do
  not edit generated capability surfaces directly.

## Documentation

- When creating or updating README, website, or docs copy, follow the `write-docs` repository skill
  in `.agents/skills/write-docs/SKILL.md`.
- Write in plain simple English. Do not invent jargon. Avoid em dashes, contrast punchlines, and
  fluffy marketing speak. Many website pages should include a Quick Answer at the top.

## Experimental HEIF / HEIC

- HEIF/HEIC decoding must remain experimental and explicit opt-in because HEIC commonly carries
  HEVC/H.265 content that may be subject to third-party patent rights.
- Never export the HEIF/HEIC codec from the root package, include it in `allCodecs`, register it in
  the default browser demo, or activate it automatically on file detection. Keep the public codec
  available only through `purejsimage/codecs/experimental/heic`.
- The package may ship the first-party implementation under MIT, but project documentation must
  state that MIT grants no third-party patent rights and that users and distributors—including
  commercial products and services—must evaluate their own licensing obligations.

## Code style

- Write all source, benchmark, script, and test code in TypeScript with strict mode enabled.
- Never use `any`. Prefer narrow, clearly defined types, literal types, and discriminated unions over
  broad object shapes.
- Treat external input as `unknown` and narrow it with runtime checks. Do not bypass type safety with
  unchecked assertions or suppression comments.
- Prefer the smallest direct implementation that clearly solves the current problem.
- Use a few straightforward lines instead of introducing speculative layers, factories, or generic
  abstractions.
- Add an abstraction when it removes real repetition or enforces a real invariant, not because it may
  become useful later.
- Keep functions focused and data flow obvious. Avoid clever compression that makes code harder to
  review.
- In image-processing hot paths, minimize allocations, buffer copies, full-image materialization, and
  repeated pixel passes.
- Do not add features solely for API breadth. Optimize the workflows in the project specification and
  benchmark suite.

## Runtime portability

- PureJsImage must support both Node.js and modern browsers. Treat browser support as a release
  requirement for the shared codec, pipeline, transform, source, sink, and public API behavior—not
  as a best-effort compatibility layer.
- Keep the portable module graph free of Node built-ins, Node-only globals, and Node-only public
  types. Do not use `node:*`, `Buffer`, filesystem paths, or Node streams in modules reachable from
  `purejsimage/browser` or the codec entry points.
- Put Node path, Buffer, zlib, and temporary-file behavior behind the Node platform adapters. Put
  browser File/Blob, Uint8Array/Blob output, CompressionStream, and origin-private storage behavior
  behind the browser adapters. Do not duplicate codec or pixel-processing implementations between
  runtimes.
- Temporary-file use must be off by default and require an explicit public opt-in. Document the
  memory, process-RSS, storage-capacity, and performance tradeoffs wherever the option is exposed.
  Before consuming input rows, probe file creation, writing, reading, and truncation. If opt-in
  setup or writing fails, continue with the memory implementation and preserve the same output.
  Report failures that prevent recovery of already-written bytes as structured `ImageError`s, and
  clean up every created file or directory.
- Browsers cannot open arbitrary local path strings. Browser inputs should use File/Blob,
  ArrayBuffer, Uint8Array, fetched bytes, or an explicit `ImageSource`; browser outputs should use
  Uint8Array, Blob, or an explicit `ImageSink`.
- Resolve runtime capabilities and select adapters before entering codec or pixel hot loops. Never
  add repeated environment detection, polymorphic runtime branching, or platform lookups inside
  per-pixel, per-row, per-coefficient, or entropy loops.
- Feature-detect browser primitives such as CompressionStream and OPFS. Any fallback must be
  bounded, documented, and tested; when a safe bounded fallback is unavailable, throw an explicit
  `ImageError` instead of silently allocating a source-sized bitmap or loading a polyfill.
- Preserve existing Node performance and memory behavior when adding browser support. Browser
  portability work must not replace a bounded Node path with a generic full-frame implementation.
- For changes to public APIs, codecs, transforms, compression, sources, sinks, packaging, or runtime
  adapters, run `npm run browser:check` and add focused browser coverage. Changes to browser runtime
  behavior must also be exercised in a real modern browser, while `npm run check` remains the
  handoff gate. `npm run browser:test` runs the heavy JPEG XL parity files in Chromium only; run
  `npm run browser:test:full` to cover them in Firefox and WebKit as CI does.

## Lambda memory northstar

- The original production problem behind PureJsImage is Jimp's high peak memory in AWS Lambda image
  workflows. Reducing Lambda memory requirements, allocation pressure, and out-of-memory risk is a
  primary product goal, not a secondary optimization.
- A JPEG downscale must not be considered solved merely because it is faster than Jimp. Common
  baseline-JPEG resize pipelines should decode and retain bounded MCU rows or another bounded working
  set instead of a full source-resolution RGB or RGBA bitmap.
- Avoid duplicate full-frame buffers at codec boundaries. Push crop and resize requirements into the
  decoder wherever the format permits it, and release source rows as soon as they cannot contribute
  to output.
- A full-frame codec fallback must be explicit, documented, and benchmarked separately. It must not
  silently define the memory behavior of the primary Lambda workflow.
- Progressive JPEG is a distinct memory class: later scans require earlier DCT coefficients, but the
  decoder should retain compact coefficient storage rather than a full RGB or RGBA frame and should
  reconstruct final pixels in bounded rows.
- AVIF is a first-party codec goal. `@stacksjs/ts-avif`, libavif, libaom, dav1d, rav1e, SVT-AV1,
  browsers, and system tools may be used only as development oracles; never copy, vendor, or
  runtime-import their implementations.
- Design AVIF around YUV planes, tiles, superblocks, and bounded reconstruction buffers. Do not make
  a source-sized RGBA bitmap the default decoder/resize/encoder boundary. Any unavoidable full-frame
  state must be compact, explicit, separately benchmarked, and justified by AV1 dependencies.
- Treat ISOBMFF and AV1 bitstreams as hostile input. Validate nested box extents, item/property
  associations, integer arithmetic, allocation dimensions, tile boundaries, and entropy reads before
  allocating or indexing.
- Measure absolute peak RSS in isolated processes for both cold and warm executions. Ensure warmup
  allocations have actually been reclaimed before using a post-warmup baseline, and record external
  and ArrayBuffer memory when diagnosing retained pages.
- Prefer improvements that lower the Lambda memory tier needed by realistic concurrent workloads.
  Small percentage wins are useful, but they do not satisfy the northstar when peak memory still
  scales with the source bitmap.

## Tests and benchmarks

- Add or update a focused test for every behavior change and regression fix.
- Test public behavior and important edge cases rather than implementation details.
- Correct output is required before performance counts. Unsupported or invalid output is a failed
  benchmark, regardless of speed.
- Treat benchmark changes as measurement changes: keep inputs pinned, workflows reproducible, and
  comparisons equivalent across engines.


## Performance Rules for PureJsImage

The initial and reference implementation of every codec must remain first-party pure JavaScript:
no native addons, WASM, external binaries, or runtime-specific image libraries in the core or
reference codecs. Optimize these TypeScript implementations as real production paths; they define
portable behavior, provide the always-available fallback, and must not become neglected compatibility
stubs after accelerators exist.

Performance work should prioritize doing less work, reducing memory traffic, and producing JIT-friendly JavaScript.

### Hot-path rules

For pixel, codec, resize, color-conversion, entropy, transform, and compression kernels:

* Use TypedArrays (`Uint8Array`, `Uint16Array`, `Int16Array`, `Uint32Array`, `Float32Array`) rather than normal JS arrays.
* Keep hot functions monomorphic. A kernel should receive predictable argument types on every call.
* Prefer specialized kernels such as `resizeRGBA8Bilinear()` over one generic function containing format/depth/channel branches inside the pixel loop.
* Resolve format, bit depth, alpha, interpolation mode, etc. before entering the hot loop.
* Do not allocate objects, arrays, closures, or temporary buffers inside per-pixel/per-coefficient loops.
* Do not use callbacks such as `map`, `forEach`, or per-pixel visitor functions internally.
* Prefer simple indexed `for` loops.
* Minimize branches inside hot loops.
* Reuse scratch buffers and TypedArrays instead of repeatedly allocating them.
* Use `subarray()`, `.set()`, and other bulk TypedArray operations when they outperform manual copying.
* Avoid unnecessary Buffer/Uint8Array/ArrayBuffer conversions or copies.
* Keep intermediate working sets small and cache-friendly.

### Math optimizations

* Precompute values that repeat across pixels.
* Resize kernels must precompute source indices and interpolation/filter coefficients rather than recalculating them for every row.
* Use lookup tables for expensive functions when the input domain is small, especially 8-bit values.
* Consider fixed-point/integer arithmetic for pixel math, resampling, transforms, and codecs when it benchmarks faster and remains sufficiently accurate.
* Do not assume integer math is faster than floating point. Benchmark both.
* Use separable algorithms where possible, e.g. horizontal + vertical filtering rather than NxN 2D filtering.
* Prefer ring buffers or small row buffers over complete intermediate images.

### Pipeline optimizations

Before micro-optimizing arithmetic:

1. Avoid decoding or processing pixels that cannot affect the output.
2. Push crops/regions toward the decoder where possible.
3. Exploit codec-native reduced-resolution or region decoding when available.
4. Fuse compatible operations into one pixel traversal.
5. Avoid unnecessary RGB/YUV/colorspace conversions.
6. Avoid full-image materialization unless required by the codec or operation.
7. Reuse buffers.
8. Then optimize the actual kernel.

Example:

```text
Bad:
decode full image
→ crop copy
→ resize full intermediate
→ grayscale pass
→ RGB→YUV pass

Better:
decode only useful rows/region
→ resize using precomputed coefficients
→ fuse grayscale/colorspace conversion
→ feed encoder directly
```

### JIT considerations

Write hot JavaScript so V8 can optimize it easily:

* stable argument types
* stable TypedArray types
* simple numeric locals
* predictable control flow
* no polymorphic object shapes
* no abstraction layers inside pixel loops
* no dynamically changing value types

Some duplication between specialized kernels is acceptable when it measurably improves performance.

Do not refactor specialized hot kernels into generic abstractions merely to reduce code duplication.

### Memory and GC

Reducing GC pressure is a primary performance goal.

Avoid creating temporary garbage during image processing.

Where practical:

```text
allocate once
→ reuse many times
→ release/recycle
```

rather than:

```text
allocate
→ process
→ abandon
→ repeat
```

Full bitmap allocation is an explicit fallback, not the default execution model.

### Parallelism

The default execution path is single-threaded, and it stays the primary optimization target:
small Lambda functions run on one vCPU, and every extra thread costs memory.

Parallel execution is allowed only behind the explicit `threads` option on `Image.open()`,
which is off by default. Any parallel path must:

- leave default behavior unchanged: same output bytes, speed and memory when `threads` is unset;
- resolve capabilities once in the runtime adapters (`availableParallelism()` in Node,
  `navigator.hardwareConcurrency` and feature detection in browsers) before any hot loop, and
  fall back to the sequential path with the same output when parallelism is unavailable;
- keep Node-only parallel code behind the Node adapter and out of the portable module graph;
- bound its extra memory per thread and document that cost next to the option;
- produce output that decodes to the same pixels, and measure it as a separate benchmark engine
  (`purejsimage-threads`) rather than changing the default engine.

Prefer existing thread pools, such as Node's libuv pool for zlib, over new worker threads. Add
`worker_threads` or Web Workers only when a measurement shows a clear end-to-end gain after
startup, transfer and memory costs.

### Benchmark requirement

Never assume an optimization is faster.

For meaningful hot-path changes, benchmark before and after using representative images and record:

* wall-clock time
* throughput
* peak RSS / memory
* allocations where practical
* output correctness
* output quality/size for lossy codecs

Prefer a simpler implementation unless the more complex implementation demonstrates a meaningful measured improvement.

The guiding rule is:

> Make JavaScript do less work before trying to make individual JavaScript instructions faster.

## Rust / WASM

* After a pure-JavaScript reference codec is stable, build an equivalent optional Rust/WASM
  implementation for it. The long-term goal is an optional WASM implementation of every mature
  codec, without replacing its TypeScript reference.
* WASM codecs and accelerators must use distinct explicit imports and registration. The root
  `purejsimage` entrypoint, default codec paths, and pure-JavaScript codec entries must never load,
  bundle, download, or silently select WASM.
* The default package remains a zero-runtime-dependency pure-JavaScript implementation. Applications
  that do not explicitly opt into WASM must behave exactly as they do before accelerators exist.
* Optional WASM implementations must preserve the same API, limits, errors, metadata behavior,
  conformance fixtures, and bounded-memory goals as their TypeScript references.
* Compatibility or tolerant decoding modes must not disable an explicitly registered WASM
  accelerator. Pass the mode through the accelerator ABI and implement equivalent bounded recovery
  in Rust.
* A WASM decode accelerator failure during loading, initialization, or execution must transparently
  fall back to the first-party TypeScript decoder. Streaming fallback must resume without
  duplicate output rows or full-frame buffering, and regressions must cover failures after output
  has begun.
* When adding or modifying Rust/WASM code, follow the `rust-wasm` repo skill.

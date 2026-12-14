# Node 26 performance plan

## Quick answer

Use Node 26 to develop and measure PureJsImage. Keep the package working on
**Node 22 and newer, modern browsers, workers and restricted runtimes such as AWS Lambda**.
Select a faster implementation by testing the specific API once before the work starts.
Keep the current portable implementation available. A customer should never have to
change a runtime flag, install a native library or grant another permission to upgrade.

This is a contributor plan for the working tree. Each idea starts as an experiment.
See [results](#results) for what we tried and the [optimization log](../benchmark/optimization-log.md)
for decisions. This plan changes no published format support, version, or API.

Both rounds have local results. Start with the [second-round decisions](#second-round-december-14-2026)
for JPEG, PNG, WASM loading, repeated reads and the remaining research.
The [follow-up measurements](../benchmark/optimization-log.md#node-26-follow-up-december-14-2026)
include unsuccessful trials and tests that exposed regressions.

## Check the runtime first

The starting point is `46c9de72`. The development and primary CI pin is in
[`.nvmrc`](../.nvmrc). Keep `engines.node` at `>=22` and keep all three CI jobs.
The following observations use Linux x64, Node 22.21.1, 24.22.1 and 26.15.0.
An earlier patch, another engine or a sandbox may differ.

| Capability | 22 | 24 | 26 | Implication |
| --- | --- | --- | --- | --- |
| V8 | 12.4 | 13.6 | 14.6 | Remeasure existing JS and WASM before changing them |
| SIMD128 and a relaxed swizzle probe | yes | yes | yes | Existing SIMD artifacts use ordinary SIMD128 |
| V8 combination of two 128-bit operations into 256 bits | flag | flag | flag | Research only, no portable 256-bit WASM type assumed |
| WASM fp16 instructions | no flag found | flag | flag | Independent of JavaScript half precision support |
| `WebAssembly.Suspending` and `promising` | absent | present | present | Keep asynchronous I/O in JS |
| Speculative WASM indirect call inlining | off or absent | off | on | Inspect resize dispatch before changing the ABI |
| `WebAssembly.Memory.prototype.toResizableBuffer` | absent | absent | present | Can preserve views through growth |
| `DataView.getFloat16` and `Float16Array` | absent | present | present | Try native reads where bytes already have the right layout |
| `Uint8Array.fromBase64` and `fromHex` | absent | absent | present | Avoid intermediate binary strings and per-byte parsing |
| Node zlib CRC32 and Zstandard | present | present | present | Probe individual methods on older builds and keep adapter boundaries |

Run this from the repository root under each Node binary. It only prints capabilities.

```sh
node -e 'console.log(process.version, process.versions.v8, process.arch, {
  half: typeof DataView.prototype.getFloat16,
  base64: typeof Uint8Array.fromBase64,
  hex: typeof Uint8Array.fromHex,
  grow: globalThis.WebAssembly?.Memory?.prototype?.toResizableBuffer,
  zlib: process.versions.zlib, zstd: process.versions.zstd
})'
node --v8-options | grep -A1 -E 'wasm-(fp16|revectorize|inlining-call-indirect)'
```

See the [Node 26 changes](https://nodejs.org/en/blog/release/v26.0.0),
[V8 inlining notes](https://v8.dev/blog/wasm-speculative-optimizations),
[WASM memory interface](https://webassembly.github.io/spec/js-api/index.html#memories),
[half reads](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/DataView/getFloat16)
and [base64 decoding rules](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Uint8Array/fromBase64).

## Compatibility gates for every experiment

1. **Node 22, 24 and 26.** Exercise the built package and targeted tests on each.
   Test with optional APIs missing before import, including partial support. Keep
   new runtime types out of exported declarations. Keep strict TypeScript and the
   existing JS target. Never switch by Node version, CPU model or user agent.
   The existing Node PNG adapter checks an exact bundled zlib build and
   architecture because buffering changes can affect the generated IDAT chunks.
   Leave other builds on the regular stream until they pass the same byte checks.
2. **Browsers.** Run Chromium, Firefox and WebKit on bytes and Blob inputs, including
   a worker where relevant. Test native and fallback behavior, CSP without dynamic
   compilation, absent cross-origin isolation and unavailable OPFS. Keep Node imports,
   Buffer, paths, process globals and Node stream types out of portable modules.
   Missing browser primitives need a tested bounded fallback or the existing structured
   error. Never introduce a polyfill download or a full-size canvas.
3. **Restricted runtimes.** Start with one CPU, a read-only bundle, no writable
   path, no network, no subprocess, no dynamically generated code, no extra workers,
   and no WASM. Exercise an in-memory thumbnail and a scientific tile. Also try a
   low heap limit. Heap limits exclude external memory. Track RSS separately.
   Local restrictions are a simulation. Record managed Lambda runtime, architecture,
   memory tier, timeout, cold invocation and warm reuse separately when available.
   Test x64 and arm64. Never require access to a specific managed Node version.
4. **Bounded memory.** Keep decoder scale and crop planning, MCU rows, compact
   progressive coefficients, native planes, bounded tiles and backpressure. Check
   cancellation, concurrent opens, repeated jobs of different sizes, released rows
   and stale state after a failure. Count retained cache bytes and max block size.
   Temporary files and threads remain explicit opt-ins. If requested storage fails,
   preserve memory fallback, cleanup and errors for unreadable previously written bytes.
5. **Opt-in acceleration.** Root, browser and plain codec imports must work without
   touching WASM. Keep lazy explicit registration, separate scalar and SIMD trials,
   strict and tolerant modes, and resumable TypeScript fallback after load, init,
   growth or execution failure. Check that each output row is emitted once. Never
   require experimental flags, native addons, WASI, GPU access or a postinstall build.
6. **Correctness.** Compare actual bytes, sample type, order, dimensions, metadata,
   limits, cancellation and structured errors. For an existing lossy comparison
   follow its quality and size gates. A new fast path must preserve the existing
   result. Reject unbounded allocations, extra source reads, changed truncation
   behavior and any silent fallback that makes a performance measurement invalid.
   Keep all runtime code first-party and the published runtime dependency tree empty.

## Work queue

Work in order of observed cost. The IDs below stay stable when a row moves to
[results](#results). Keep unmeasured items open. Each row gives a comparison and
a reason to reject it.

### A. Numeric samples and scientific images

| ID | Experiment | Checks |
| --- | --- | --- |
| A1 | Compare native big-endian half reads with the arithmetic in `scientific/numeric-tile.ts`. Dispatch once per operation. | Enumerate all 65,536 encodings, both zeros, subnormals, infinities and every NaN. Check destination bytes, offsets, padding, cropped and planar data. |
| A2 | Compare a lazy 256 KiB float32 table and smaller exponent tables on Node 22 with arithmetic and native reads. | Include first use, many isolates, idle retention and small tiles. Reject a persistent table for a tiny gain. |
| A3 | Inventory duplicate readers in samples, pixel conversion, TIFF, HDF5 and JPEG XL. Share only identical semantics. | Check both endian orders and odd offsets. Separate raw bit preservation from numeric conversion. Never round scientific values through an 8-bit display path. |
| A4 | Compare aligned native-endian Float16Array bulk expansion into Float32Array with DataView and strided loops. | Test unaligned input, swapped bytes, detachment, aliasing and NaN payloads. Count any byte-swap pass. |
| A5 | Compare `setFloat16` and `Math.f16round` with current writers separately. | Check halfway ties, signed zero, overflow, subnormals, double rounding and NaN output. Keep existing rounding rules. |
| A6 | Fuse conversion with scale, mask, histogram, min/max or display operations only where the pipeline already requests them. | Compare NPY, Zarr and TIFF tile reads and small ROIs. Protect strides, fill values, nodata and Float64 reductions. |

### B. Encoded bytes and startup

| ID | Experiment | Checks |
| --- | --- | --- |
| B1 | Decode bounded XISF inline and embedded base64 directly to bytes. Compare `fromBase64` with `atob` plus a loop. | Preserve XML whitespace, padding, accepted short endings, malformed input errors and the pre-allocation limit. Include attachment and compressed controls. |
| B2 | Try `fromHex` instead of repeated slice and parse. Measure whitespace cleanup and validation separately. | Reject odd length and invalid characters in the same order as before. Test mixed case and limits at and below the decoded length. |
| B3 | Compare native base64 for AV1 inverse quantization matrices and VP8 probability tables with the current decoders. | Verify every byte and first-use timing. Preserve AV1 lazy initialization and tree shaking. Reject extra import work on unrelated formats. |
| B4 | Try `setFromBase64` and `setFromHex` for a caller-owned bounded destination. | Require full input consumption and exact bytes written. A short target can hide an invalid suffix. Avoid an additional allocated copy. |
| B5 | Audit binary-to-text output, hex digests and embedded assets for native `toBase64` and `toHex`. | Avoid whole-source strings. Preserve padding, case, alphabet, chunk boundaries and deterministic files. |
| B6 | Profile cold imports, first codec registration, first decoded block and warm reuse. Defer rarely used tables or metadata work. | Measure root, single-codec, browser and explicit WASM bundles. Reject larger imports or unbounded caches. |

### C. WASM and SIMD

| ID | Experiment | Checks |
| --- | --- | --- |
| C1 | Compare fixed buffers with `toResizableBuffer()` in AVIF and WebP. Convert before creating views. | Force multiple growth events, limits, failed growth, stale views, overlapping sessions and unavailable methods. A live buffer does not keep a relocated Rust allocation valid. |
| C2 | Compare one reservation, smaller stepped growth and existing pools. Count calls, view recreation and copied bytes per image. | Include tiny then large then tiny inputs. Record linear memory high-water mark and JS RSS after reuse. Avoid reserving worst-case memory on every open. |
| C3 | Count real indirect calls in resize, profile filter dispatch, then compare specialized scalar and SIMD kernels. | V8 may already inline stable targets. Check mixed filters, alpha, border pixels, noninteger scales and the JS reference. |
| C4 | On a compatible test host only, compare stock V8 with `--experimental-wasm-revectorize`. Inspect generated code for AVIF restoration, transforms, PNG, JPEG, resize and WebP. | Code generation is only a clue. Measure complete decodes and crops, count kernel use, separate compilation from execution and verify pixels. Never ship the flag. |
| C5 | Try adjacent independent SIMD128 blocks, row alignment, fewer shuffles, paired loads and stores and scalar tails. | Inspect emitted instructions and spills. Test odd widths and the final allocated byte. Repeat on arm64 before relying on an x64 effect. |
| C6 | Evaluate relaxed swizzles, lane selects, dot products and multiply-add only for inputs with proven equivalent results. | Probe exact instructions. Reject platform-dependent rounding, NaN, saturation, out-of-range lanes or different encoded bytes. Keep normal SIMD and scalar builds. |
| C7 | Evaluate half-vector instructions when portable and enabled by default. Compare conversion cost with JS before adding an artifact. | Research only while flag-gated. Measure module bytes, load cost, precision and fallback. |
| C8 | Compare fewer boundary crossings, reusable tile bands and bulk memory operations with current marshaling. | Count JS to WASM copies and transfer sizes. Reject delayed first row or an extra frame. Keep all bounds checks. |
| C9 | Inspect module compilation, instantiation, cache reuse and failed initialization. Compare per-instance reuse and compiled-module reuse. | Measure cold, warm, concurrent, aborted and failed jobs. Never share mutable state between callers or cache a poisoned session. |
| C10 | Review branch hints, JS Promise Integration, multiple memories and memory64 only for measured problems. | Keep JS I/O and compact wasm32 offsets by default. Reject new ABI or artifact cost without a portable workload win. |

### D. Portable JS, compression and I/O

| ID | Experiment | Checks |
| --- | --- | --- |
| D1 | Profile baseline JPEG downscale, progressive crop, PNG filters, transparent WebP, AVIF restoration and RGB/RGBA resize under all three V8 versions. | Compare the same revision and fixture across runtimes first. Reopen a past rejection only with a changed hot function or allocation profile. |
| D2 | Try monomorphic typed-array loops, precomputed axes, lookup tables, specialized channel counts, bounds hoisting and block copies where profiles point. | Compare small and wide rows, alpha extremes and border kernels. Reject code growth for noise. |
| D3 | Minimize work before arithmetic. Push scale and region planning earlier, reuse scratch rows, fuse adjacent passes and skip unused channels. | Check first output, ring size, overfetch, alias safety, cancellation and lossless byte equality. |
| D4 | Compare Node adapter zlib and Zstandard versions, CRC32, chunk sizes, buffer reuse and existing CompressionStream behavior. | Feature-detect each method. Test truncation, output limits, checksums, invalid streams, backpressure and actual compressed size. Keep shared code portable. |
| D5 | Test BYOB reads, subarray versus copy, fixed-size ArrayBuffer transfer and bounded range coalescing. | Prove ownership first. Keep caller buffers usable, avoid retaining a large backing store and preserve range, abort and retry semantics. |
| D6 | Measure async iterator and Promise costs, stream queue depth, stable shapes, cold parser work and cache hits. | Keep public ordering, error timing, cleanup, per-open isolation and cache ceilings. Avoid per-sample feature checks. |
| D7 | Recheck explicit threads with available cores, small jobs and saturated libuv pools. Compare existing workers with sequential execution. | Track transfer, startup and peak memory per thread. A one-vCPU Lambda and missing browser workers must retain the sequential path. |
| D8 | Inspect retained pages across warm jobs and memory tiers. Compare bounded pools against immediate release. | Report absolute peaks, external bytes, ArrayBuffers, GC and time to first block. No production GC calls or hidden disk I/O. |

## How to run an experiment

1. Read [benchmark rules](../benchmark/README.md) and the latest log entries.
   Pick one ID and a real affected workload. Record Git base, diff, Node, V8,
   OS, CPU, flags, fixture digest and runtime capabilities. Use a fresh build of
   each revision. Keep the same runtime for a code comparison.
2. Prove which branch ran. Compare with the old path, including a forced fallback.
   Run correctness checks outside the timer. Profile CPU, allocations, reads and
   crossing counts separately. Do not time instrumentation.
3. For a registered workload, use the paired runner. For example, with the
   prepared JPEG corpus and the starting revision available locally, run

   ```sh
   npm run bench:hillclimb -- --suite web --workload jpeg-resize-1200 --goal speed --base-ref 46c9de72
   ```

   Inspect the summary under `.tmp/hillclimb/`. For an uncovered path, pin a
   deterministic fixture that actually reaches it. Do not substitute a float32
   reader for half samples or an attachment for inline XISF.
4. Alternate base and candidate first in isolated processes. Run at least seven
   pairs and repeat noisy or small changes with 15 or 21. Measure import, first
   operation and steady state separately. Reclaim warmup garbage before baseline.
   Record median, MAD, IQR, variation, paired delta, wins, throughput, output
   bytes, peak RSS and I/O. Check a neighboring workload. Keep heavy runs serial.
5. Use the runner's default thresholds of 3% speed or 5% memory. Reject a
   regression over 5% in either metric or any correctness or protected I/O
   regression. Investigate noise. Record misses and remove unhelpful complexity.
   Log the artifact, command, evidence and decision. Separate kernel results
   from workflow improvements and local measurements from cloud runs.
6. Run focused tests on each supported Node line, real browser tests, the relevant
   corpus and lane type checks. Use the [WASM checks](../.agents/skills/rust-wasm/SKILL.md)
   for acceleration changes. Run `npm run browser:check` and `npm run check`.
   Add `npm run test:slow` for JPEG XL encoder, ICC or color changes. Keep
   generated support and public benchmark data separate from experiments.

## Results

The initial local screen found a large half-read and hex conversion cost.
A 4000 × 3000 JPEG resized to 800 pixels wide and two AVIF decodes showed
similar warm times with and without experimental revectorization. These are
starting hypotheses. Keep production flags unchanged.

### Reproduce the scientific workloads

Use the repository's TypeScript compiler and Node 26 from the checkout root.
The [sample benchmark](../benchmark/scientific/run-sample-decode.ts) accepts
`float16` or `uint16` for a little-endian NPY array, and `base64` or `hex` for an
inline XISF plane. It constructs the same 1024 × 1024 input each time. It opens
the file, reads all 32 tiles through the scientific adapter and copies them to a
caller-owned output array. That final array is part of this workload. The
`statistics` case measures the range, mean, population standard deviation and
invalid sample count of the same float16 plane. It returns a small result and
checks its digest against the original two-pass implementation.

```sh
out=.tmp/hillclimb/node26-example
node_modules/.bin/tsc --ignoreConfig --module nodenext --target es2024 --strict \
  --skipLibCheck --types node --rewriteRelativeImportExtensions --rootDir . \
  --outDir "$out" benchmark/scientific/run-sample-decode.ts
for job in float16 uint16 base64 hex statistics
do
  for mode in cold warm
  do
    node --expose-gc "$out/benchmark/scientific/run-sample-decode.js" "$job" "$mode"
  done
done
```

The benchmark checks the shape and SHA-256 against samples computed separately
from the reader. The timer excludes imports, fixture generation and the final
digest. Cold means first read. Warm means five prior reads followed by a forced
major collection in the benchmark process. `processPeakRssBytes` includes setup
and warmups. The `before` and `after` snapshots bracket the timed read.
`--expose-gc` is for the benchmark only.

For a paired comparison, compile the same benchmark and counting source against
each revision's `src` tree. Alternate the two compiled `src` directories under the
same output path for each fresh process. Match `inputDigest`, `digest`, workload,
mode, architecture, runtime and protected metrics before comparing. On the same
machine, run the same JS with the other supported Node binaries. Keep one trial
per JSON record. The [comparison code](../benchmark/hillclimb/compare.ts) reports
the spread and paired deltas.

### First round, December 14, 2026

Linux x64, Core i7-10700. All timings below are median milliseconds on the same
runtime before and after the source changes. Each row used 15 alternating pairs,
except Node 26 uint16, which used 21 after a noisy first run. Hashes, block sizes,
read counts, requested bytes and output sizes matched. The reader changes include
reuse of released storage and smaller conversion loops. These numbers describe
the combined changes.

| Warm workload | Node | Before | After | Peak process RSS before → after, MiB |
| --- | --- | ---: | ---: | ---: |
| NPY float16 | 22 | 66.17 | 12.04 | 94.38 → 82.01 |
| NPY float16 | 24 | 35.37 | 6.07 | 102.68 → 96.58 |
| NPY float16 | 26 | 41.56 | 6.14 | 118.21 → 91.54 |
| NPY uint16 | 22 | 7.30 | 3.91 | 87.89 → 72.68 |
| NPY uint16 | 24 | 14.05 | 3.74 | 103.43 → 84.47 |
| NPY uint16 | 26 | 17.30 | 3.68 | 91.61 → 79.24 |
| XISF base64 | 26 | 5.63 | 2.65 | 80.80 → 82.90 |
| XISF hex | 26 | 50.20 | 8.82 | 90.80 → 88.36 |

On Node 26 the first NPY half read took 12.17 ms, down from 40.25 ms. The first
XISF base64 and hex reads took 7.57 and 12.42 ms, down from 10.70 and 56.17 ms.
**Base64 peak RSS rose by 2.10 MiB during repeated reads**, within the 5% gate.
The first-read peak fell from 67.16 to 66.09 MiB. Check repeated large headers on
arm64 and in a managed Lambda before drawing conclusions about memory tiers.

| IDs | Decision | Evidence or next step |
| --- | --- | --- |
| A1–A3 | Keep the native nonplanar half-to-float32 row loop and a shared arithmetic fallback. | All binary16 inputs agree byte for byte. Normal exponents fit in a positive 32-bit shift. No permanent 256 KiB table. Planar data and aliased storage keep the original traversal. |
| A5 | Keep the current half writer. | Direct native writes changed 31,743 of 95,232 midpoint probes. The current path rounds to float32 first. Check NaN signs and payloads before testing a replacement. |
| B1–B2 | Keep independent native byte decoders where available. | Retain bounded XML and block checks, error ordering and older-engine paths. |
| B3 | Keep lazy AV1 matrix decoding. Leave VP8 alone. | Peak RSS fell on 41 of 42 paired cold AVIF decodes. Wall time varied. VP8 showed no consistent benefit. |
| B4 | Drop the extra base64 destination. | It had the same peak memory problem in the first repeated-read test and adds suffix checks. |
| C1–C2 | Keep fixed WASM buffers and current growth. | The binaries lack a declared maximum. A capped experiment saved no view constructions. Pre-growing AVIF raised linear memory by 896 KiB. |
| C3–C4 | Keep normal V8 settings. | The measured resize used none of the indirect sites. Wider AVIF instructions gave no repeatable workflow improvement. |
| C5–C7 | Reviewed, no new binary. | Profile exact lane selection in CDEF before considering it. Relaxed multiply-add can change rounding. Keep fp16 SIMD on the watch list. |
| D1–D2 | Profiled baseline JPEG. Drop both resize prototypes. | Node 24 and 26 had similar warm times. Grouping vertical taps and unrolling horizontal taps did not help consistently. Other codecs still need profiles. |
| D3, D8 | Reuse released storage within a single read. | Keep held buffers distinct. Ignore late releases. Use fresh storage for a short tail. Keep caller allocators, evidence accounting and zero-copy paths intact. |

### Second round, December 14, 2026

The second round starts from the retained first-round code above. Use
`46c9de72` for cumulative comparisons. Keep the original results visible so
that an improvement from the first round cannot hide a later regression.
The work below runs locally. **Managed Lambda benchmarks are deferred by
request.** Keep testing restricted runtimes, including single-CPU execution.
This x64 host cannot establish arm64 performance.

| Work | Decision | Evidence and boundaries |
| --- | --- | --- |
| JPEG (D1–D3) | Keep progressive crop planning | After parsing the scans, the TypeScript renderer can skip reconstruction outside a leading crop. Preserve full-size samples, the interpolation halo and the existing WASM path. The coefficient store still spans the image. Drop the two baseline entropy experiments. |
| PNG (D1, D2, D4) | Qualify one zlib build | Restore the existing short-input and wide-output policies on bundled x64 zlib `1.4-02826db`. Keep other builds unchanged. Drop the new CRC, Paeth and 128 KiB inflate prototypes. |
| WASM loading (C9) | Share compiled PNG and WebP modules | A transcode read the same asset twice. Cache the compiled module for each fixed URL. Keep separate mutable instances and evict failed loads. Drop the JPEG change because the first request after a burst slowed down in 21 of 21 pairs. |
| Repeated XISF reads (B4, D8) | Limit native base64 to 1 MiB where `atob` is available | Repeated 2.75 MiB reads initially raised peak RSS by 7.08%. With the cutoff, the peak fell in 15 of 15 pairs. Reuse the constant `inline:base64` attribute to avoid retaining the XML through a substring. Keep hex decoding independent. |
| Scientific conversion (A4, A6) | Combine dataset range and basic statistics | Compute min, max, mean, standard deviation and invalid counts in one pass. Keep histogram and percentile paths unchanged. Native half-array expansion needed a byte swap and NaN repair on x64, so keep the original row dispatch. |
| Output and startup (B5, B6) | Parse DICOM entries on first lookup | Index the 5,211 exact tags once and expand each entry only when used. Keep pattern rules. No production base64 writer needed conversion. The TIFF hex case occurred only in a synthetic binary metadata tag. |
| WASM kernels and transfers (C5–C8, C10) | Reuse checked WebP views | On the 12 MP gradient, 3,000 inverse rows used four WASM scratch views instead of 17,999. Refresh views on memory or geometry changes. Keep copies, bounds checks, ABI and binaries unchanged. No measured need for larger offsets or extra memories. |
| Streaming (D5, D6) | Update coverage incrementally | Sparse reads spent more time recomputing the unique-byte count than reading the response body. Binary search and merge only touching ranges. No changes to the cache, requests, cancellation, backpressure or stream ownership. |
| Parallel compression (D7) | Keep opt-in | On Node 26, a small PNG, one CPU and a one-thread libuv pool all kept sequential bytes. Explicit parallel jobs matched reopened pixels with idle and busy pools. |
| Other codecs and compression (D1, D4) | Keep portable Zstandard and the current VP8L reader | Node 22.21.1 returned a full array for a truncated checksum and stopped at the first of two frames. All 63 WebP and AVIF control jobs matched across runtimes. The new VP8L symbol lookup failed to improve complete jobs consistently. |

#### Measurements to reproduce

These are local Node 26 process medians. A paired change is the median of
the percentage change in each alternating pair. It can differ from the
percentage change between the two displayed medians. Peaks include warmup.
Output bytes and the relevant read limits matched. The statistics case
deliberately eliminates a second read.

| Workflow | Before → after | Paired time | Wins | Peak RSS before → after |
| --- | ---: | ---: | ---: | ---: |
| Progressive JPEG crop, resize and encode, warm | 779.76 → 540.50 ms | −30.31% | 15/15 | 139.51 → 130.64 MiB |
| JPEG to PNG, warm | 261.14 → 246.51 ms | −3.72% | 13/15 | 106.34 → 106.95 MiB |
| Lossless WebP with alpha to PNG, plain JS, warm | 52.00 → 46.51 ms | −10.83% | 21/21 | 93.61 → 93.59 MiB |
| Lossless WebP with alpha to PNG, optional WASM, warm | 31.90 → 25.79 ms | −20.90% | 15/15 | 91.68 → 91.75 MiB |
| Sparse NPY region, local mocked HTTP, warm | 242.15 → 154.08 ms | −37.55% | 15/15 | 142.53 → 134.82 MiB |
| NPY range and statistics, first read | 57.92 → 37.64 ms | −35.31% | 7/7 | 71.04 → 70.90 MiB |

The WebP WASM number includes PNG, loader and row-view changes together.
The first plain JS Rose run was noisy. A separate 21-pair repeat confirmed
the improvement. The default baseline JPEG resize was neutral.
Do not apply the crop result to all JPEG thumbnails. PNG and WebP loader
reuse reduced ten asset reads to one in five registrations per format. Total
timings for the loader-only experiments were close. Keep that change for the
reduction in reads. The older JPEG loader remains in both runtime adapters.

The sparse NPY fixture used 2,048 rows of 8,192 bytes, an offset of 123
pixels and a 512-pixel crop. It fetched the same 2,048 blocks of 4,096 bytes
and one probe. The speedup measures local bookkeeping with no network latency.
Both statistics trials use the first-round tile improvements. The single-pass
scan used 34 reads and 2,097,282 requested bytes, down from 66
reads and 4,194,434 bytes. DICOM used about 1.5 MiB less peak RSS on each
first read in the paired runs. First-read timing varied too much for a claim.

For the JPEG crop, build both revisions and run this from the root of each
build. Reuse one absolute trial path and alternate first position for 15 pairs.
The expected JPEG is 82,447 bytes. The first and second lines measure the
first operation and a repeated operation in the same process.

```sh
node --expose-gc --input-type=module <<'JS'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createImageLibrary } from './dist/index.js'
import { jpegCodec } from './dist/codec-entries/jpeg.js'
const input = readFileSync('benchmark/corpus/files/tundra-4000x3000-progressive.jpg')
const images = createImageLibrary([jpegCodec])
for (let run = 0; run < 2; run++) {
  if (run) global.gc({ type: 'major', execution: 'sync', flavor: 'last-resort' })
  const start = performance.now()
  const output = await (await images.open(input))
    .crop({ x: 787, y: 617, width: 2400, height: 1600 })
    .resize({ width: 600 }).jpeg({ quality: 80 }).toBuffer()
  const ms = performance.now() - start
  const peakMiB = process.resourceUsage().maxRSS / 1024
  const hash = createHash('sha256').update(output).digest('hex')
  if (hash !== 'e45325c2c96267ff55e4e570b57bad835ff779433082536bb99a687916809272')
    throw new Error('Progressive crop output changed')
  console.log({ run, ms, peakMiB, bytes: output.length })
}
JS
```

#### Remaining research

- Recheck x64 results on arm64 hardware before making architecture-specific
  claims. Keep managed Lambda measurements deferred.
- Investigate the existing timing-dependent final PNG IDAT split separately.
  Five of 855 stress comparisons differed by a 12-byte chunk wrapper. Both
  versions produced the same layouts under controlled schedules and the
  compressed payload was identical. Keep complete-file checks in the suite.
- Revisit JPEG module sharing if the first request after concurrent jobs
  can avoid the observed slowdown. Keep CDEF SIMD work gated on an isolated
  kernel profile, exact arithmetic and a complete workflow win. Leave fp16
  SIMD on the watch list while it needs an experimental flag.
- Check real large-header XISF files with additional long metadata strings.
  The location fix only removes one source of retained XML. Eight open test
  documents used 27.68 MiB of external memory after GC, down from 57.01 MiB.
  Peak RSS during opening did not show the same reduction. For repeated
  1 MiB reads, the median fell from 7.75 to 3.38 ms while process peak RSS
  rose from 81.14 to 83.24 MiB. At 2.75 MiB, peak RSS fell from 114.32 to
  112.22 MiB and the timing was inconclusive.

### First-round compatibility evidence

- The focused set passed 226 tests on each local Node version. It includes
  every binary16 encoding, both target precisions, padding, unaligned input,
  late and repeated releases, a final short block and malformed XISF input.
  The [restricted process test](../tests/restricted-node.test.ts) bundles
  before dropping privileges. It runs without file access, workers, child
  processes, JIT, WASM, fetch or the optional typed-array methods. The old
  space limit is 64 MiB. Only Node 26 also enforced the network permission.
- A separate one-CPU check allowed reads of the compiled package and package
  metadata. Four in-memory JPEG thumbnails, XISF reads and half conversions
  per version produced the same results. The decoded RGBA SHA-256 for the
  thumbnail was `95609cc7d99d5de1a5851a2f9f01c60ce08368dd631e668fe633de556d629a03`.
- All 204 selected Chromium, Firefox and WebKit tests passed across two runs.
  The [worker test](../browser-tests/restricted-worker.pw.ts) ran all eight
  combinations of optional half, hex and base64 methods on each engine. It
  disabled WASM, fetch and storage, used no cross-origin isolation, and verified
  that CSP blocked dynamic code generation.
- All 154 TIFF corpus outcomes matched the baseline, including two unsupported
  files and four safe rejections. Both benchmark dependency lanes typechecked.
  The full Node 26 check passed with 5,118 fast tests, three skipped tests
  and 239 slow JPEG XL tests. No codec capability or default registration changed.

### Second-round compatibility evidence

The 19-file focused set below passed 353 tests each on Node 22.21.1,
24.22.1 and 26.15.0. It includes restricted execution and the fallback
paths for missing features. The 93 selected Playwright cases passed in
Chromium, Firefox and WebKit. They include progressive crops, the loader
retry after a failed browser fetch, lossless WebP after other jobs, sparse
HTTP reads, DICOM, single-pass statistics and the restricted worker.

An additional one-CPU process test opened a 512 × 340 progressive JPEG,
cropped 490 × 330 pixels and encoded PNG three times with four threads
requested. The process could only read the built package and its metadata.
JIT, WASM, fetch and optional numeric and byte APIs were unavailable.
Every output matched sequential encoding and the original build on all three
Node versions. The same pixels passed through a raw buffer produced different
IDAT boundaries in both revisions. The compressed payload matched.

The JPEG, PNG and WebP reference workers matched all 655 recorded corpus
outcomes, including known unsupported and invalid files. Each of the two
forced WASM lanes produced 439 passes and 216 matching errors across the
same 655 files. The workers provide their own loaders, so use the separate
registration tests as well. No WASM binary or public capability changed.

Both benchmark lanes typechecked. The full Node 26 check passed with
5,134 fast tests, three skipped tests and 239 slow JPEG XL tests. After a
type guard changed in the browser harness, the WebP scalar and SIMD fallback
case passed again in all three engines.

### Recheck a candidate before merging

After building the package, use the following commands in a prepared checkout.
Use the matching Node binary for each line of the runtime matrix. Install the
[benchmark lanes](../benchmark/README.md) before checking their types.

```sh
node node_modules/vitest/vitest.mjs run --maxWorkers=2 \
  tests/jpeg-progressive-crop.test.ts tests/wasm-loader.test.ts \
  tests/wasm-jpeg.test.ts tests/wasm-png.test.ts tests/wasm-webp.test.ts \
  tests/http-range-source.test.ts tests/dicom-dictionary.test.ts \
  tests/png-parallel.test.ts tests/scientific-render.test.ts \
  tests/scientific-range-statistics.test.ts tests/zstd.test.ts tests/zstd-arithmetic.test.ts \
  tests/restricted-node.test.ts tests/scientific-float16-tile.test.ts \
  tests/scientific-numeric-tile.test.ts tests/scientific-interchange-formats.test.ts \
  tests/xisf.test.ts tests/xisf-inline.test.ts tests/xisf-writing.test.ts
node node_modules/vitest/vitest.mjs run --maxWorkers=2 \
  tests/av1-post-filter.test.ts tests/tiff.test.ts tests/mrc.test.ts
npm run typecheck:lanes
npm run bench:scientific:numeric-tiles
for format in jpeg png webp
do
  npm run corpus:imazen -- --corpus ../codec-corpus --format "$format" \
    --output "benchmark/.tmp/node26r2/$format" --baseline benchmark/results \
    --timeout-ms 30000 --memory-mb 512 --concurrency 2
  for variant in scalar simd
  do
    npm run corpus:imazen:wasm -- --corpus ../codec-corpus --format "$format" \
      --variant "$variant" --output "benchmark/.tmp/node26r2/$format-$variant" \
      --timeout-ms 30000 --memory-mb 512 --concurrency 2
  done
done
npm run corpus:imazen -- --corpus ../codec-corpus --format tiff \
  --output benchmark/.tmp/node26-tiff --baseline benchmark/results \
  --timeout-ms 30000 --memory-mb 512 --concurrency 2
npm run browser:test -- --workers=2 browser-tests/compatibility.pw.ts \
  browser-tests/jpeg-progressive-crop.pw.ts browser-tests/wasm-loader.pw.ts \
  browser-tests/scientific-float16-tile.pw.ts browser-tests/xisf-inline.pw.ts \
  browser-tests/restricted-worker.pw.ts browser-tests/astronomy-formats.pw.ts \
  --grep 'WASM|scalar|JPEG metadata|JPEG EXIF|PNG|WebP|DICOM|HTTP range|quantization-matrix AVIF|half samples|XISF reads inline|reads astronomy files|restricted worker|progressive JPEG crop'
npm run browser:test -- --workers=2 browser-tests/compatibility.pw.ts \
  browser-tests/jpegxl-float-color.pw.ts browser-tests/jpegxl-float-completion.pw.ts \
  --grep 'TIFF|JPEG XL float'
VITEST_MAX_WORKERS=4 npm run check:full
```

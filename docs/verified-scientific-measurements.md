# Verified scientific measurements at bounded cost

A developer should be able to select two peaks and two backgrounds on a real
instrument map, check the calibration and cost, then repeat the measurement
in a separate process. A second workflow writes regular calibrated stacks
for use with an independent OME-Zarr reader. Raw samples must stay accessible
when a physical measurement cannot be justified.

This is an engineering checklist for the [application platform](architecture/application-platform.md#verified-scientific-measurements-at-bounded-cost).
New interfaces are opt-in and provisional. A checked item means verified for
the stated inputs. Open items are planned unless marked implemented, partially
verified, deferred or blocked. The [reader manifest](../capabilities/manifest.json)
defines the supported input profiles.

## Starting point

The library baseline is `0f238025805eaefa578e6a89ea3252e028e64860`.
Use the [companion corpus](https://github.com/PureJsImage/PureJsImage-corpus)
at `ed9956d09da3fb820195508898a290f1ee805313` for the baseline. Preserve
[earlier comparisons](scientific-corpus-expansion.md) as historical records.

Use the existing [reader registry](scientific-reader-registry.md), labeled
datasets, [tile memory model](contracts/tile-memory-model.md),
[graph controller](analysis-graphs.md), [ownership rules](contracts/lifecycle-and-ownership.md),
[execution evidence](execution-evidence.md) and [reproducibility rules](contracts/reproducibility.md).
Keep Node paths and filesystem adapters out of portable code. Use strict
TypeScript, first-party implementations and the existing development tools.
Measure any change to an entry point ceiling separately. Keep ordinary image
imports and global limits unchanged.

## M1. Read a WDF map once

Start with the [Renishaw reader](../src/scientific/readers/wdf.ts),
[spectral reductions](../src/scientific/spectral.ts), scalar strips, dataset
wrappers and [WDF tests](../tests/scientific-wdf.test.ts). Compare on the
same bytes and the same selection before and after the change.

- [x] **M1.01** Trace reads from a reduction to the source. Measure the base
  before changing behavior. Retain a callable generic plane path for comparison.
- [x] **M1.02** Generate X-fast and Y-fast 128 × 64 × 1,024 float32 maps with
  32 MiB of DATA. Set the stage to (x, y) µm, shift to `500 + k` cm⁻¹ and
  intensity to `x + 256*y + k`. Open with the real reader, reset the counters
  and call `reduceSpectralRange` for 1, 8, 32 and 64 channels from index 100.
  For the inclusive interval [600, 599 + N], check every pixel against
  `N*(x + 256*y + 100) + N*(N - 1)/2` and a separate native-order scan.
  Keep the full TypeScript benchmark outside the fast test suite.
- [x] **M1.03** Compare requested MiB with the historical X-fast series
  31.75, 254, 1,016, 2,032 and Y-fast series 31.50, 252, 1,008, 2,016.
  Explain differences. Report logical bytes and calls separately from unique
  bytes, network transfer, inflations, managed bytes, process RSS and time.
- [x] **M1.04** Read bounded groups of contiguous spectra. Preserve accumulation
  order, precision, axes, crop origins, components, units, masks, nonfinite
  behavior, plane and series reads, and buffer ownership. Keep narrow reads selective.
- [x] **M1.05** Require at most 40 MiB after open for either 64-channel map,
  exact pixels and no full cube allocation or second pass. Gate a small fixture
  in CI. Check off-origin rectangles, the last row and column, skinny crops,
  a point, descending and uneven fractional coordinates, nonfinite samples,
  cancellation, failed reads and cleanup.
- [x] **M1.06** On a genuine map, separate open and compute for cold and warm
  local and controlled HTTP Range runs. Record input identity, environment,
  repeats, requests, bytes, elapsed time, throughput and peak memory.

### WDF baseline

Use Node 26 from the library root. The [benchmark](../benchmark/scientific/run-wdf-reductions.ts)
generates the maps in memory and opens them through the registry. For
isolated timings, append a direction and a count, for example `reader y 64`.
The separate [file benchmark](../benchmark/scientific/run-wdf-io.ts) checks
the input hash and every output byte against independent NumPy sums.

```sh
node --expose-gc benchmark/scientific/run-wdf-reductions.ts generic
node --expose-gc benchmark/scientific/run-wdf-reductions.ts reader
file=../PureJsImage-corpus/.cache/materialized/scientific/wdf/renishaw-renishaw-test-streamline-wdf/renishaw_test_streamline.wdf
node benchmark/scientific/run-wdf-io.ts streamline "$file" 3
```

The generic control forwards only `descriptor` and `readPlane`. On the base
it reproduced the reader's requests and pixel hashes in all eight cases.
The reducer reads [scalar strips](../src/scientific/scalar-strips.ts) for one
plane at a time. For L pixels along the fast axis a WDF read spans
`4 * ((L - 1) * 1024 + 1)` bytes. Each new channel shifts this span by
four bytes. This explains both the amplification and the small fractions
above the rounded historical figures.

| Channels | X-fast MiB | X calls | Y-fast MiB | Y calls |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 31.750244 | 64 | 31.500488 | 128 |
| 8 | 254.001953 | 512 | 252.003906 | 1,024 |
| 32 | 1,016.007813 | 2,048 | 1,008.015625 | 4,096 |
| 64 | 2,032.015625 | 4,096 | 2,016.031250 | 8,192 |

At 64 channels the respective unique spans were 33,308,672 and 33,062,912
bytes. The independent dense reference read 33,554,432 bytes in 32 calls
each time. All pixels matched the formula and reference. The generated
input itself accounts for 32 MiB plus headers in the memory benchmark.
Neither memory input incurs network transfer or decompression.

### WDF results

The reader identifies adjacent spectra after validating the map. The
[run iterator](../src/scientific/spectrum-runs.ts) visits the native fast
axis, starting at the first selected channel and stopping at the last
selected channel of the last point in a run. It borrows at most 1 MiB per
read. A misaligned address or a different byte order needs one reusable
scratch buffer of at most 1 MiB. The reducer adds samples in index order
with float64 arithmetic. Each strip contains at most 64 rows and 1,048,576
pixels. An ordinary dataset can still supply one plane at a time.

| Channels | X-fast MiB | X calls | Y-fast MiB | Y calls |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 31.750244 | 64 | 31.500488 | 128 |
| 8 | 31.751953 | 64 | 31.503906 | 128 |
| 32 | 31.757813 | 64 | 31.515625 | 128 |
| 64 | 31.765625 | 64 | 31.531250 | 128 |

Requested bytes equalled unique bytes in all eight cases. Every pixel
matched the two references. The [small byte gates](../tests/scientific-wdf-reduction.test.ts)
cover both directions, partial strips and a one-point 256-byte read. The
tests also check rounding order, invalid values, descending unequal steps,
borrowed unaligned buffers, failure, cancellation and retry. The same
capability works on [ENVI BIP](../tests/envi.test.ts) through both adapters.

### Instrument maps

Use the file benchmark above with `7 both` for StreamLine and `5 both`
for the wood map. The input and independent output SHA-256 values are
[pinned in the benchmark](../benchmark/scientific/run-wdf-io.ts). Both
measurements sum channels 100 through 163 inclusive. The NumPy reference
accumulates the native DATA in float64 and places each point using the two
ORGN coordinate records. The byte comparison covers all 2,205 StreamLine
and 22,500 wood pixels. The wood input is
`Delignified_SE-acetylated_map.wdf` from [Sultan et al.](https://zenodo.org/records/20675391).

Node 26.15.0 on Linux x64, Intel Core i7-10700. Each pair alternated the
order of two client processes. Cold means the first open in a new client.
Warm means a second open on the same source after garbage collection. OS
page caches were left intact. A separate process served the bytes over
loopback HTTP Range. The client used 256 KiB blocks and a 1 MiB cache.
The table gives medians, with the plane control first and the reader second.
RSS is the process high-water mark through compute, so the warm peak includes
the cold run. The rate counts selected source samples, in millions per second.

| File | Source | Open ms | Compute ms | Rate | Peak RSS MiB |
| --- | --- | ---: | ---: | ---: | ---: |
| StreamLine | File cold | 6.13 / 6.05 | 127.04 / 7.65 | 1.11 / 18.44 | 105.82 / 100.77 |
| StreamLine | File warm | 1.67 / 2.04 | 143.66 / 6.10 | 0.98 / 23.13 | 106.89 / 100.77 |
| StreamLine | HTTP cold | 28.21 / 27.78 | 707.25 / 26.37 | 0.20 / 5.35 | 142.39 / 107.99 |
| StreamLine | HTTP warm | 4.57 / 3.39 | 666.22 / 15.57 | 0.21 / 9.06 | 145.56 / 107.99 |
| Wood | File cold | 9.26 / 9.05 | 1,469.83 / 56.80 | 0.98 / 25.35 | 175.56 / 131.85 |
| Wood | File warm | 8.15 / 4.42 | 1,371.76 / 49.10 | 1.05 / 29.33 | 178.17 / 131.85 |
| Wood | HTTP cold | 37.42 / 38.02 | 13,838.22 / 307.88 | 0.10 / 4.68 | 196.84 / 130.84 |
| Wood | HTTP warm | 9.55 / 9.63 | 12,314.29 / 312.52 | 0.12 / 4.61 | 198.02 / 139.71 |

| Map and phase | Logical calls | Logical bytes | HTTP requests | HTTP payload bytes |
| --- | ---: | ---: | ---: | ---: |
| StreamLine open cold | 29 | 37,792 | 4 | 544,146 |
| StreamLine open warm | 29 | 37,792 | 2 | 282,001 |
| StreamLine planes | 2,880 | 217,877,760 | 895 | 234,618,880 |
| StreamLine runs | 45 | 3,415,680 | 13 | 3,407,872 |
| Wood open cold | 35 | 365,028 | 8 | 1,835,009 |
| Wood open warm | 35 | 365,028 | 6 | 1,572,864 |
| Wood planes | 9,600 | 5,807,462,400 | 22,462 | 5,888,278,528 |
| Wood runs | 150 | 90,779,400 | 349 | 91,488,256 |

Open costs exclude compute. The compute byte counts apply to both states.
Unique bytes were identical for both methods on each map and equalled the
run totals. HTTP transfer can differ from logical requests because of cached
or partially used blocks. No decompression was needed. These timings measure
this client, cache and server. See [paired variability](../benchmark/optimization-log.md#wdf-window-reads-december-19-2026).

## M2. Measure named windows together

Use M1 for contiguous spectra and C.04–05 for independent reference values.

- [x] **M2.01** Expose a typed opt-in measurement of two peak sums, two
  backgrounds, corrected values and a ratio in one bounded traversal. Keep
  raw products. Document weights, formulas, units and a worked example.
- [x] **M2.02** Resolve inclusive physical bounds once. Record indices, units,
  calibration evidence and invalid-sample rules. Check sums, means and
  trapezoids on actual coordinates, reversals, overlaps, duplicate names,
  empty windows, zero denominators and missing calibration.
- [x] **M2.03** Check one logical cube as ENVI BIP, BSQ and BIL. Reuse
  contiguous spectra, read a single BSQ band selectively and test both byte
  orders, offsets, nonzero origins and partial final blocks.
- [x] **M2.04** Share only the optional reader capability needed by these
  layouts. Test wrappers, a declining reader and the generic fallback.
  Enforce limits on outputs, selected channels, scratch and concurrent work.
- [x] **M2.05** Compare fused and separate reads on identical inputs in each
  layout. Count calls and bytes, check the dense WDF job stays near one scan
  and measure single-window behavior and crossover cases.

### Named window calculation

Call `prepareSpectralWindows(dataset, request)` from `purejsimage/scientific`.
Planning reads the normalized descriptor only. The frozen, JSON-safe `plan`
records the rectangle, fixed indices, level, axis, calibration evidence
(or `null`), exact coordinate unit and contributing centers. The union is
in increasing source index order. Each named output lists its calculation
order or names its operands. The following example uses the
[descending WDF fixture](../tests/scientific-spectral-windows.test.ts).

```ts
const measurement = prepareSpectralWindows(dataset, {
  spectralAxis: 'shift',
  unit: 'cm⁻¹',
  selection: { displayAxes: ['x', 'y'], fixedIndices: [] },
  windows: [
    { name: 'peakA', from: 27, to: 30, reduction: 'sum' },
    { name: 'baseA', from: 21, to: 26.5, reduction: 'mean' },
    { name: 'peakB', from: 9, to: 20, reduction: 'sum' },
    { name: 'baseB', from: 1, to: 8, reduction: 'mean' },
  ],
  corrections: [
    { name: 'netA', peak: 'peakA', background: 'baseA' },
    { name: 'netB', peak: 'peakB', background: 'baseB' },
  ],
  ratios: [{ name: 'ratio', numerator: 'netA', denominator: 'netB' }],
})
for await (const tile of measurement.read()) {
  try {
    const p = 6 * tile.planeStrideElements
    if (tile.valid[p]) console.log(tile.x, tile.y, tile.data[p])
  } finally {
    tile.release()
  }
}
```

For each window include every center in the closed interval `[from, to]`.
Do not interpolate endpoints. Sums and arithmetic means give every selected
channel equal weight, in source index order. The correction subtracts the
background mean once per peak channel. At the first pixel the four groups
of counts are `[12, 18]`, `[4, 6]`, `[3, 9, 6]` and `[5, 3]`. This gives
raw results 30, 5, 18 and 4 counts. The two corrected sums are
`30 − 2 × 5 = 20` and `18 − 3 × 4 = 6` counts. Their ratio is `20 / 6`
with unit `1`. Negative corrected counts are allowed.

An `integral` sorts by increasing physical coordinate. Add
`(v[i−1] + v[i]) × 0.5 × (c[i] − c[i−1])` for each adjacent pair.
The points `(26.5, 4), (27, 18), (30, 12), (31.5, 16)` give
`5.5 + 45 + 21 = 71.5` counts·cm⁻¹. A single center returns its sample and
original unit, as in `integrateSpectralRange`. Unknown sample units remain
`null`. Ratios require compatible units. The caller must supply the exact
axis unit. A missing calibration or unit leaves raw `readPlane` available.

Each tile contains planar float64 results and a parallel byte mask in output
order. One nonfinite sample, a missing marker at stored precision, overflow
or a zero denominator gives NaN and mask 0 in that output and its dependents.
Other products keep their own masks. Each valid value has mask 1. Use
`retainSamples: true` for the contributing samples in pixel order, then
union index order. Half floats expand to float32 and 64-bit integers must
convert exactly to float64. The tile owns its arrays until release. The
prepared measurement refuses concurrent reads and a new tile while one is held.

| Limit | Default | Maximum |
| --- | ---: | ---: |
| Outputs, including intermediate products | 16 | 32 |
| Distinct selected channels | 4,096 | 65,536 |
| Execution buffers | 16 MiB | 128 MiB |
| Native request, unpacked count interval or decoded plane | 1 MiB | 1 MiB |

The execution limit covers numeric offsets, interval widths, output, masks,
optional samples, the packed count buffer, native span and alignment
space or scalar strip assembly.
It excludes plan metadata (at most 131,072 window contributions on an axis
of up to one million channels), existing source storage, reader internals and
consumer copies. External buffering, compressed block reads and RSS can
exceed the request size. A scalar reader can touch more source bytes than
its decoded plane. The implementation splits both spatial dimensions and
can split a spectrum into disjoint intervals. A plan must fit one pixel.

### Layout comparison

[The benchmark](../benchmark/scientific/run-spectral-windows.ts) uses the
M1 cube in both WDF orders and three ENVI orders. For ENVI it sets
`maxFrames: 1024` explicitly and uses wavelength values in nm. WDF uses
Raman shifts in cm⁻¹. Numeric centers and sample values match. Each call
plans the job, reads the data and returns all products and masks. The
separate control uses `reduceSpectralRange` for each raw product. Both paths
copy to the same output layout and check every value, validity byte and hash.
The four overlapping windows cover indices 100–131, 124–139, 132–163 and
140–153. That is 94 contributions and 64 distinct channels.

```sh
for layout in x y bip bsq bil
do
  node --expose-gc benchmark/scientific/run-spectral-windows.ts "$layout" 10
done
```

These are the initial M2 measurements. See [the file review](#contiguous-envi-bands)
for the later reduction in calls on BIL and BSQ.
Node 26.15.0 on Linux x64, memory source, one process per layout, one
warmup pair then nine measured pairs in alternating order. Times are median
milliseconds. Calls and MiB are logical requests after open. On every
fused run requested bytes equaled unique bytes for one query.

| Layout | Calls, separate → fused | MiB, separate → fused | Four windows ms | One 64-channel sum ms | One band ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| WDF X-fast | 256 → 64 | 127.02 → 31.77 | 24.41 → 11.26 | 11.76 → 7.61 | 4.17 → 3.24 |
| WDF Y-fast | 512 → 128 | 126.05 → 31.53 | 24.44 → 11.56 | 11.08 → 7.16 | 3.76 → 2.98 |
| ENVI BIP | 256 → 64 | 127.02 → 31.77 | 42.39 → 12.89 | 15.89 → 8.51 | 8.82 → 4.06 |
| ENVI BSQ | 376 → 256 | 2.94 → 2.00 | 50.33 → 21.67 | 25.86 → 23.61 | 6.93 → 2.47 |
| ENVI BIL | 6,016 → 4,096 | 2.94 → 2.00 | 54.05 → 25.28 | 24.72 → 20.72 | 6.45 → 2.47 |

Single windows requested the same bytes in both paths. Disjoint windows
saved no bytes on BSQ or BIL. They still shared planning and reduced
end-to-end time. At one WDF point four disjoint ranges took four calls
and 256 bytes either way. Replanning and collecting that small result cost
0.286 vs 0.187 ms X-fast and 0.266 vs 0.187 ms Y-fast (50 queries per trial).
Choose by workload. The [experiment log](../benchmark/optimization-log.md#named-spectral-windows-december-19-2026)
has variability, throughput and process memory. The
[ENVI checks](../tests/envi.test.ts) cover both byte orders, odd offsets
and partial blocks. The [browser test](../browser-tests/scientific-spectral-windows.pw.ts)
passed in Chromium, Firefox and WebKit.

After M1 and M2 the generated size report measures 266,597 minified bytes
for core plus the scientific entry, up 12,834 bytes from the base. The
ceiling is 300,000. Core alone remains 28,668 bytes. All scientific readers
together grew by 2,734 bytes. No size ceiling or runtime dependency changed.

### Single-band ENVI crops

The first version disabled read-ahead for every uncompressed ENVI file.
This protected BSQ band boundaries but raised request counts in
`npm run bench:geo:check`. On the 64 × 64 single-band fixture, a crop went
from 3 to 10 requests (8,664 to 600 bytes). The native and reprojected
pair went from 3 to 66 (8,664 to 4,568 bytes). Keep automatic buffering
for a single band and exact ranges for uncompressed cubes. Both geographic
workloads again use three requests and return 8,664 bytes with the same
checksums. The [Node test](../tests/envi.test.ts) distinguishes logical
row bytes from the one underlying buffer fill. The
[Blob test](../browser-tests/scientific-spectral-windows.pw.ts) checks
neighboring rows against their source values.

## M3. Reuse compressed HDF5 chunks

Follow M2 and the file survey in C.06. Keep sparse event storage separate.

- [x] **M3.01** Inspect a real acquisition with an independent reader. Verify
  filters, chunk dimensions, storage order and calibrated signal coordinates.
  Also generate a three-dimensional control. A 2D array tests mechanics only.
- [x] **M3.02** Group overlapping selections by native chunk. Bound reads,
  leases and retained bytes. Preserve edge geometry, fill, masks and source
  identity through cancellation and failure.
- [x] **M3.03** Count inflations and hits separately on seam, repeated,
  disjoint and partial final chunks. Require one decode per required chunk
  when the working set fits. Force eviction and compare with the pinned oracle.
- [x] **M3.04** Report costs through execution evidence. Compare local and
  range reads and exercise overlapping spatial patches.

### HDF5 acquisition and cache

The h5py survey found two useful controls for spatial reads. `deflate.h5` has
20 × 20 uint8 values in 1 × 2 chunks. HSpy `example2_v3.1.hspy` has one
compressed 16 × 16 diffraction image. Neither supplies a calibrated signal
cube. The small NCEM signal example had no compression. Velox detector event
streams stay on their sparse reader.

The [Delmic reader](../src/scientific/readers/delmic.ts) exposes XY at a
fixed wavelength as well as the original pair of display axes. Acquisition 2
in `test_hyperspectral.h5` stores uint16 in wavelength, time, Z, Y, X order.
h5py 3.16.0 found 512 × 1 × 1 × 4 × 4 values and two 256 × 1 × 1 × 4 × 4
gzip level 4 chunks. `ImageData/DimensionScaleC` has 512 increasing centers,
from 3.7631634521484377e-7 to 8.208825073242188e-7 m. The four intervals
use indices 252–259, 250–253, 504–511 and 300–303. These are measured
wavelengths. The spatial positions are pixel indices.

To reuse decoded chunks, pass a positive `hdf5ChunkCacheBytes` to
`ScientificReaderRegistry.open` with Delmic, HSpy, [EIGER](#eiger-frame-reuse)
or the generic HDF5 reader. For direct access pass `decodedChunkCacheBytes` to
`openHdf5File` from `purejsimage/scientific/readers/hdf5`. Both options
default to off. Specialized readers that open files directly, including
NCEM and Velox, do not use the registry option. Close the document or file
before finalizing the evidence session.

The [cache](../src/scientific/formats/hdf5-chunk-cache.ts) uses the file,
object address and native chunk coordinates. One EIGER document shares
the byte and entry limits across all selected companions. It checks source
identity on hits and after decoding. For Node files, this includes a
[filesystem check](#replacing-an-open-hdf5-file) per block.
It retains at most the byte limit and
4,096 entries, using the least recently used entry for eviction. A larger
chunk still obeys the decoder limits and passes through without retention.
Allow space separately for the HDF5 index and metadata pages, one active
encoded chunk, filter scratch, the current decoded chunk and each returned
selection. Up to 32 active and queued chunk requests share one decoder.
Each output owns its bytes. A paused consumer keeps no cache lease. The
reader materializes only the requested part of an unallocated chunk.
Storage fill alone never invalidates a sample.

For Delmic and HSpy, the named window planner detects consecutive selected
channels in a common chunk. When one plane spans more chunks than the
cache holds, `chunk-aligned-planes` finishes channels for a group of spatial
chunks before advancing. A partial starting chunk ends at its native
boundary. If the result or the selected plane needs several tiles,
the planner [fits whole spatial chunks](#fitting-spatial-chunks-into-a-result-tile)
where possible. This also works when the requested channels lie in
separate chunks. A chunk taller than 64 rows, a tile limit too small
for one chunk, concurrent requests and cache pressure can still
cause extra reads.

### HDF5 reuse measurements

After syncing the corpus collection, run these from the library checkout.
The [benchmark](../benchmark/scientific/run-hdf5-windows.ts) verifies
the input SHA-256, the numerical output and every validity bit. It uses a
private loopback range server. Its last two optional arguments set HTTP
page and cache bytes. The defaults are 4,096 and 8,192.

```sh
data=../PureJsImage-corpus/.cache/materialized/scientific
node benchmark/scientific/run-hdf5-windows.ts delmic "$data/delmic/delmic-test-hyperspectral-h5/test_hyperspectral.h5" 9
node benchmark/scientific/run-hdf5-windows.ts hspy "$data/hspy/signal/signal.hspy" 9
node benchmark/scientific/run-hdf5-windows.ts patch "$data/hdf5/hdf5-deflate-h5/deflate.h5" 9
```

Each cell below shows the first execution after open and a repeat on the
same document. Times are medians of nine fresh processes per configuration.
Each execution resolves the windows again. The patch job reads two 5 × 3
regions at (11, 16) and (15, 17). The time to open is separate.

| Input | Cache bytes | Inflations | Hits | Requested bytes | HTTP transfer bytes | File ms | HTTP ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Delmic | off | 22 / 22 | 0 / 0 | 90,454 / 90,454 | 12,288 / 12,288 | 25.24 / 11.78 | 23.44 / 14.12 |
| Delmic | 8,192 | 2 / 2 | 20 / 20 | 8,214 / 8,214 | 12,288 / 12,288 | 17.50 / 5.47 | 16.40 / 8.02 |
| Delmic | 16,384 | 2 / 0 | 20 / 22 | 8,214 / 0 | 12,288 / 0 | 17.29 / 3.85 | 16.06 / 3.87 |
| HSpy | off | 40 / 40 | 0 / 0 | 2,746 / 2,746 | 105 / 0 | 33.64 / 16.78 | 30.64 / 16.70 |
| HSpy | 192 | 11 / 11 | 29 / 29 | 759 / 759 | 105 / 0 | 26.22 / 10.24 | 23.87 / 9.92 |
| HSpy | 1,056 | 11 / 0 | 29 / 40 | 759 / 0 | 105 / 0 | 24.82 / 4.47 | 22.88 / 4.51 |
| Patches | off | 18 / 18 | 0 / 0 | 14,312 / 180 | 14,132 / 0 | 21.84 / 9.18 | 23.55 / 8.63 |
| Patches | 8 | 16 / 16 | 2 / 2 | 14,292 / 160 | 14,132 / 0 | 22.66 / 9.08 | 24.44 / 8.71 |
| Patches | 32 | 16 / 0 | 2 / 18 | 14,292 / 0 | 14,132 / 0 | 22.69 / 1.13 | 24.22 / 1.12 |

The uncached file and HTTP open medians were 19.91 and 59.57 ms for
Delmic, 15.45 and 37.46 ms for HSpy, 11.49 and 31.22 ms for the patches.
HTTP also caches encoded pages. Most HSpy data arrived during open.
The first patch read included four index reads. With a 32-byte decoded
cache the first local patch pair cost 0.85 ms extra and the repeat saved
8.05 ms. Keep retention off for isolated reads.

In an evidence trace, count completed `hdf5-inflate` operations and cache
events in the `hdf5-chunks` scope separately. A lookup of a missing chunk
is a miss with no inflation. The `hdf5-decoded-chunks` category gives
managed resident bytes. All runs returned to zero on close. The
[cache tests](../tests/hdf5-chunk-cache.test.ts) cover eviction, late
results, changing identity, a full queue, both spatial orders, cancellation
and retry. The [browser test](../browser-tests/scientific-spectral-windows.pw.ts)
checks six planes with one inflation. See the
[experiment log](../benchmark/optimization-log.md#compressed-hdf5-chunks-december-19-2026)
for variability and memory.

The scientific entry with core grew 740 minified bytes to 267,337.
All scientific readers together grew 2,506 bytes to 1,905,333. Keeping
cache construction out of the two EMD readers and sharing only the
netCDF-4 probe with geo kept all ceilings intact. The combined geo readers
shrank by 414 bytes to 982,269. Core stayed at 28,668 bytes.

## M4. Inspect and plan

Use M2, the [application guide](application-platform.md) and the existing
[geo analysis](geo-optical.md). Complete one WDF job through M5 before
expanding the command line to BCF and Sentinel-2.

- [x] **M4.01** Provide portable TypeScript and an opt-in Node command for
  inspect and plan. Document a local invocation without global installation.
- [x] **M4.02** For WDF, BCF and a pinned Sentinel-2 scene report accessible
  and skipped datasets, axes, units, calibration, missing companions, operations
  and refusal reasons. Use deterministic bounded versioned JSON on stdout,
  opt-in detail and separate stderr diagnostics.
- [x] **M4.03** Bound metadata acquisition. Prove zero reads and zero execution
  during graph dry runs. Show selections, output shape and type, access strategy,
  enforced budgets, lower bounds, estimates, unknown costs and warnings.
- [x] **M4.04** Demonstrate an image and summed spectrum in a partial BCF,
  refusal of spatial EDS and access to uncalibrated raw channels. For Sentinel-2,
  check offsets exactly once, nodata, mask and overlap. Disclose required scans.
- [x] **M4.05** Run the public example in a clean consumer and browser. Test
  invalid schema, stable diagnostics, exit codes, cancellation and limits.

### WDF acquisition and dry runs

Follow the [offline example and StreamLine commands](measurement-jobs.md).
The [portable example](../examples/verified-measurements/index.ts) imports
only public exports. `npm run package:types` installed the local tarball in
a clean consumer, compiled the example, bundled it for browsers and ran it
on the included map. The four ratios were 3. The [CLI tests](../tests/measurement-cli.test.ts)
check deterministic JSON, separate diagnostics, nonzero exits, damaged input
and replay with a custom budget. The ordinary image import stayed unchanged.
The shared NumPy writer added 78 minified bytes to the scientific entry.

The [measurement session](../src/analysis/measurements/session.ts) opens the
reader before planning. WDF opening checks the stage coordinates of all
acquired points. The reader skips the spectral payload. After opening,
`plan` resolves the channels and asks the analysis controller to validate
the graph. It reads no bytes and executes no nodes. The
[counting tests](../tests/measurement-session.test.ts) check both scan
directions, split tiles, altered input, reusing a session after cancellation
and refusals at small budgets. Run `npm test -- tests/measurement-session.test.ts`.

On the [StreamLine region](#independent-raman-measurements) in corpus revision
`7bf0738`, opening took 28 source reads and 37,788 bytes. The 3 × 2 crop
selects 19 channels or 456 bytes of float32 samples. The plan predicted three
reads and 7,728 bytes because it uses contiguous intervals across neighboring
spectra. The measured reads matched. All 42 values and 42 validity flags
matched the independent record. These counts describe logical source reads.
Reader memory, transport overhead and elapsed time remain unknown at plan time.

The job records separate limits for one metadata pass, each identity pass,
the numeric reads and the spectral kernel. Retaining samples can change the
tile size, so the plan also reports a second estimate for that option.
An unavailable subset does not prevent a reference-only run.

### BCF acquisition and refusals

The [BCF example](measurement-jobs.md#measure-a-bruker-bcf-map) and
[measurement tests](../tests/measurement-session.test.ts) cover the BCF
part of M4.02 and M4.04. Inspecting `test_TEM.bcf` took 61 logical reads
and 229,171 bytes. It listed `image/3` and `SpectrumData0`. Both the
skipped map entry and the operation report identify incomplete rows.
The [CLI regressions](../tests/measurement-cli.test.ts) trim the last
pixel from a copy of the local fixture and check that diagnostic. They
also check an uncalibrated but spatially complete detector. An explicit
read budget exhaustion during acquisition fails the command even when
the reader can skip an unsupported map.

| File | Reads per open | Requested bytes per open | Bytes per identity pass |
| --- | ---: | ---: | ---: |
| Local 3 × 2 | 6 | 3,380 | 37,144 |
| 16 × 16 packed | 22 | 68,721 | 135,448 |
| 30 × 30 compressed | 223 | 888,161 | 954,648 |

The dry run issues zero reads. Execution includes a second open and
two content hashes. The packed events are already in memory when the
numeric step starts. Its zero source reads exclude both opens and hashes.

### Sentinel-2 acquisition and planning

The [SAFE workflow](measurement-jobs.md#measure-a-sentinel-2-ndvi-region)
opens a Level-2A product with an explicit companion resolver. The
[tests](../tests/measurement-ndvi.test.ts) count reads on the product,
tile XML, B04, B08 and SCL. They check that a second dry run reads nothing.
The inspection identifies skipped bands and missing grid or band files.
The normal Sentinel-2 reader still checks every declared native band.
The job profile inspects the two 10 m reflectance bands and the 20 m
quality band. Without SCL, a caller must request unscreened NDVI.

On [T10SEG](#sentinel-2-offsets-and-masks), inspection took 86 reads and
247,363 bytes. The plan records the origin, signed pixel spacing, EPSG
code, native coefficients and quality window. It rejects nonoverlapping
grids. Each 10 m file has 121 tiles and the quality file has 81. The
screened region touches just one tile per file. Before reading a pixel,
the reader must index every tile-part header. The lower bound for the
operation was 329 reads and 3,924 bytes. Split tile parts or larger
payloads can cost more. The plan leaves both estimates null. A budget
violation during the scan stops the read. Tests cover cancellation,
retry, an absent file, a source change outside the selected samples
and a threshold one byte below the actual cost.

## M5. Execute and verify

Use the M4 plan directly. Follow [Analysis Project v1](contracts/analysis-project-v1.md)
for recipes and ROIs.

- [x] **M5.01** Run and verify a WDF ratio, spatial BCF measurement and
  small Sentinel-2 NDVI region. Rebind sources explicitly and revalidate.
- [x] **M5.02** Store large payloads outside the project in a separately
  versioned artifact. Keep source identity strength, graph and invocation
  hashes, implementation versions, selections, masks, units, tolerances and I/O.
- [x] **M5.03** Save a compact summary, native numbers and preview. Reference
  original inputs by default. Make the minimal numeric subset opt-in. Exclude
  credentials, query strings, local paths and unrelated metadata. Check sizes,
  identities and completeness before replay.
- [x] **M5.04** Distinguish original-source replay, subset replay and integrity
  checks. Show the first differing coordinate and values. Test changed sources,
  shifted origins, missing masks, edited recipes, corrupt output, interruptions
  and incompatible versions.
- [x] **M5.05** Recompute the ratio and valid mask in a fresh process without
  PureJsImage. Export a browser selection as a job and match values and
  provenance on a headless rerun. Keep the example in this library.

### WDF execution

The [reference provider](../src/analysis/measurements/graph.ts)
binds a source dataset and a pixel ROI on the output grid. The graph records
the physical windows and the hash of the resolved calibration and channels.
The job checks the ROI hash separately because the rectangle is a graph input.
Execution computes the full SHA-256 identities before and after reading,
reopens the metadata between those passes and checks the graph, binding and
invocation hashes against Analysis Project v1. Each identity pass read all
3,689,873 bytes of StreamLine. The second metadata pass read 37,788 bytes.
These checks assume a stable source. They cannot detect a temporary change
that is reversed between hashes.

The StreamLine directory used 10,414 bytes with the subset. The saved
NumPy input file used 584 bytes, including 456 bytes of native samples.
Each [verification mode](measurement-jobs.md#understand-a-result-directory)
passed in a fresh Node process. The [bundle tests](../tests/measurement-bundle.test.ts)
cover a changed source, shifted ROI, invalid version, missing mask, payload
damage, edited recipe, interrupted writes, foreign files and first-difference
coordinates. The [browser handoff](../browser-tests/verified-measurements.pw.ts)
matched the project, values, mask, samples and preview byte for byte on
the small fixture and StreamLine in Chromium, Firefox and WebKit. To include
StreamLine, set `PUREJSIMAGE_STREAMLINE_WDF` to the materialized WDF and
run `npx playwright test browser-tests/verified-measurements.pw.ts` after building.

Corpus revision `6a53e7e` adds `oracles/verify_measurement.py`. NumPy 2.5.5
matched all 42 values and masks using only the saved subset, then verified
the complete selection and all 114 samples against the source. A second
3 × 2 control with a NaN and a zero denominator gave four valid ratios
and two invalid ones in both programs.

### BCF execution and memory

The [real-file request](../examples/verified-measurements/bruker.json)
selects 82 channels. The 492 uint32 samples occupy 1,968 bytes before
the NPY header. The three complete [Bruker maps](#bruker-count-comparisons)
passed all three verification modes. In a separate process corpus
`5001be0` verified the full linear axis against the original file and
checked all 492 samples, 42 output values and 42 mask entries on each
map exactly. The browser checks include the local EDS file. Set
`PUREJSIMAGE_BRUKER_BCF` to the 30 × 30 file to add compressed input.
Together with both WDF cases, 12 checks passed across three engines.
The packed consumer ran both local examples.

During development the first BCF open kept its packed map through the
second open. Retaining just the descriptor reduced measured live
ArrayBuffer growth after planning from 1,214,499 to 2,528 bytes on the
30 × 30 map and from 1,236,605 to 2,528 bytes on the 50 × 50 map. The
comparison used five new processes per variant and stable post-collection
measurements. All numeric digests matched. Wall times varied.

The [session benchmark](../benchmark/scientific/run-measurement-session.ts)
uses the [commands and definitions](measurement-jobs.md#inspect-the-cost-before-running)
with the real requests. Medians below use five processes per row on
Node 26.15.0. Each request returned six pixels. Run time includes identity
checks and revalidation. RSS is the process peak through the end of the
timed run, including warmup where applicable. Bundle creation and independent
checks follow the timed run.

| File | State | Open ms | Plan ms | Run ms | Pixels/s in run | Peak MiB |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 30 × 30 compressed | cold | 50.70 | 20.42 | 64.25 | 93.38 | 113.02 |
| 30 × 30 compressed | warm | 22.56 | 3.77 | 63.35 | 94.70 | 122.47 |
| 50 × 50 v2 | cold | 72.73 | 20.93 | 112.79 | 53.20 | 133.71 |
| 50 × 50 v2 | warm | 55.83 | 3.14 | 107.77 | 55.67 | 138.86 |
| StreamLine | cold | 5.86 | 19.75 | 71.91 | 83.43 | 106.09 |
| StreamLine | warm | 2.21 | 2.22 | 79.48 | 75.49 | 108.84 |

### Sentinel-2 execution and verification

Run the [NDVI commands](measurement-jobs.md#measure-a-sentinel-2-ndvi-region)
and the [session benchmark](../benchmark/scientific/run-measurement-session.ts).
For the second row set `maskClouds` to false. Keep that setting and
change the third row's origin to (2499, 5117). All regions are 9 × 5.
The [independent reference](#sentinel-2-offsets-and-masks) in corpus
`91a211a` verified each bundle from its subset and again with the pinned
originals. Rasterio mapped pixel centers to SCL cells and NumPy computed
NDVI with integer reflectance numerators. All 135 values and mask entries
matched exactly, including 20 nodata pixels and the cloud boundary.

| Region | Valid | Embedded bytes | Bytes per identity pass | Numeric reads | Numeric bytes |
| --- | ---: | ---: | ---: | ---: | ---: |
| Cirrus, screened | 9 | 195 | 51,070,214 | 329 | 2,096,388 |
| Cirrus, unscreened | 45 | 180 | 50,696,796 | 246 | 2,023,509 |
| Tile seam, unscreened | 25 | 180 | 50,696,796 | 248 | 1,805,190 |

Five isolated processes per row and temperature produced the same
numeric digest and invocation as the verified job. Each cell shows the
cold and warm medians. Execution includes two complete identity passes,
a second metadata acquisition and the JP2 operation. Peak RSS includes
startup and any warmup through execution. Time excludes forced collection
and bundle creation. The screened kernel counted 960 bytes. That excludes
decoder memory and outputs. The maximum absolute peak was 164.27 MiB.

| Region | Open ms | Plan ms | Execute ms | Pixels/s | Peak RSS MiB |
| --- | ---: | ---: | ---: | ---: | ---: |
| Cirrus, screened | 26.85 / 15.78 | 19.48 / 3.40 | 2,311 / 2,249 | 19.48 / 20.01 | 157.24 / 160.97 |
| Cirrus, unscreened | 27.14 / 13.85 | 18.65 / 1.82 | 2,195 / 2,126 | 20.50 / 21.17 | 150.59 / 150.05 |
| Tile seam, unscreened | 27.16 / 13.78 | 19.08 / 1.85 | 2,398 / 2,378 | 18.77 / 18.93 | 152.00 / 153.83 |

The [browser tests](../browser-tests/verified-measurements.pw.ts) use a
directory prefix that must disappear from the job. Set
`PUREJSIMAGE_SENTINEL_SAFE` to the product XML file to include T10SEG.
All 18 checks passed across Chromium, Firefox and WebKit with both WDF,
both BCF and both SAFE inputs enabled. The headless CLI reproduced the
browser projects and quantitative files byte for byte. The
[artifact tests](../tests/measurement-bundle.test.ts) change an excluded
SCL code into a different excluded code. Subset arithmetic still passes.
Original verification locates the changed 20 m cell.

The focused suite passed 392 tests. `npm run package:types` installed
the packed package in a clean consumer and ran all three workflows.
The first measurement entry included three readers, project support,
the graph engine and artifact verification. The size check recorded
433,580 minified bytes and capped that entry at 465,000 bytes. The initial
core chunk stayed at 28,668 bytes. The full geo reader bundle grew by
204 bytes to 982,473 bytes within its 985,000 byte ceiling.

The existing `analyzeSatelliteRegion` path now shares its calibration
and classification code with subset replay. Compare `ndvi` and
`cloud-mask` together on the three regions in table order, reopening
the product in three separate processes per revision. All output hashes
matched. The first region took a median 1,464 ms on the base and 1,435 ms
on the branch (30.75 and 31.36 pixels/s). Median peak RSS through the last
region was 169.85 and 169.70 MiB. These short checks establish parity.
They do not establish a speed improvement.

## M6. Write calibrated OME-Zarr

Follow the [conversion guide](ome-zarr-stack.md) to try the writer. It
uses the same native samples and unit mapping as the [virtual store](../src/scientific/virtual-ome-zarr.ts)
and the calibrated reference data from C.09.

- [x] **M6.01** Identify the exact profile for regular multichannel CZYX
  stacks with bounded rectangle reads. First choice is NGFF 0.4 on Zarr v2.
- [x] **M6.02** Preflight retained, transformed, sidecar-only, dropped and
  unsupported fields with reasons. Cover dtype, byte order, axes, channels,
  origins, spacing, units, missing values, transforms and calibration evidence.
  Decline unrepresentable strict conversions and distinguish fill from masks.
- [x] **M6.03** Stream chunks with backpressure to an explicit portable sink
  and Node directory adapter. Check partial edges, memory, conflicts, interrupted
  writes, cancellation, cleanup and preservation of existing data.
- [x] **M6.04** Bind resume state to strong source identity, plan, schema and
  writer semantics. Verify completed chunks, repair incomplete ones, refuse
  stale state and expose completion only after successful verification.
- [x] **M6.05** Reopen with Zarr Python and PureJsImage. Check corners,
  interior, seams, final planes, channel identity, calibration and native values.
  Validate the pinned NGFF metadata separately from array values. Compare
  virtual and persisted access for 1, 10 and 100 identical query sets including
  conversion time and storage.

### Selected OME-Zarr profile

Use one [NGFF 0.4 image](https://ngff.openmicroscopy.org/0.4/) on
[Zarr v2](https://zarr-specs.readthedocs.io/en/latest/v2/v2.0.html).
The [virtual store](../src/scientific/virtual-ome-zarr.ts) already reads
rectangles for XY and XYZ, reverses descending Z and writes padded chunks.
[Native plane copying](../src/scientific/native-plane.ts) checks each
block, preserves big-endian sample bits and releases each borrow. The
[object store](../src/zarr/core.ts) resolves a key to a bounded ImageSource.
The [Node adapter](../src/zarr/node.ts) opens files for reading. Writing
needs a distinct sink and a verifiable completion boundary.

Target exactly three regular calibrated spatial axes and one channel
axis with at least two channels. Preserve uint8, uint16, int16 and
float32 precision, using big-endian order for multibyte samples. Write
one resolution at `0` in CZYX order without compression or filters.
Use slash-separated keys and one XY tile per channel and depth position.
Read only the contributing rectangle. Edge padding is zero and carries
no missing-data meaning. Use scale followed by translation, OMERO labels
and RGB colors. Keep calibration evidence separate from standard axes.
Reject irregular spacing, a separate spatial reference, pyramids, time
series and label images.

The first dataset in `scientific/lif/project007-lif` has four named
channels, seven planes, 512 × 512 samples per plane and nonzero origins
in metres. The local `channels.lif` fixture has descending Z. The Zeiss
image in the collection has only index coordinates in its descriptor
and provides a refusal case.

### CZYX preflight

[Preflight](../src/scientific/ome-zarr/plan.ts) checks the descriptor
without opening a destination or reading samples. Strict mode refuses
any dropped field or information that would require a sidecar. Use
`fidelity: 'report'` only after reviewing those fields. Both modes
decline irregular geometry, inconsistent level-zero coordinates, missing
spatial units, unrepresentable sample types and non-rectangular access.
The plan keeps channel labels, order and colors. It reserves annotations
such as original channel IDs, units and calibration evidence for the
sidecar. It omits arbitrary reader metadata. A scientific missing-value marker
remains separate from storage fill. Software that reads only NGFF
will see the underlying values without that marker.

[Six focused tests](../tests/ome-zarr-preflight.test.ts) and the three
existing virtual-store tests passed. The descending Leica fixture maps
Z from 2 and −2 µm to −2 and 2 µm. Report mode planned 112 chunks
of 256 × 256 bytes for `MemBlock_2642` in `Project007.lif` and preserved
all three channel labels and colors for the [control](#calibrated-ome-zarr-control).
Both modes refused the three uncalibrated spatial axes in
`Plate1-Blue-A-02-Scene-1-P2-E1-01.czi`. The conversion limit is
65,536 chunks, or 2 MiB of SHA-256 digests. The largest tile holds
1,024 × 1,024 float32 values (4 MiB). These sizes exclude the reader,
sink and metadata. Preflight bounds the plan to 512 KiB of canonical
JSON with separate limits on value count and text length.

### Chunk writes and recovery

The [portable writer](../src/scientific/ome-zarr/write.ts) hashes the
selected CZYX samples before writing. The [Node adapter](../src/scientific/ome-zarr/node.ts)
checks each partial prefix before appending and publishes a verified
`.zgroup` with an exclusive hard link. Use one writer per destination.
The [failure tests](../tests/ome-zarr-write.test.ts) cover cancellation,
source changes, conflicts, corruption, borrowed blocks, overlapping
sessions, short writes, a stopped publication and deterministic repair.
The four focused writer, preflight, reader and virtual-store suites passed
115 tests. [Chromium, Firefox and WebKit](../browser-tests/ome-zarr-writer.pw.ts)
reopened an interrupted export from the 16 MiB example sink. All 17 files
matched a clean Node run.

Twice, the [example](../examples/verified-measurements/export-stack.ts)
was stopped with SIGKILL after 12 of 112 writes on the first series in
`Project007.lif`. Neither partial group had a completion marker. A new
process reused 12 chunks, wrote 100 and verified all 112. All 117 files
matched the uninterrupted export (7,345,442 object bytes). The SHA-256
of the ordered digest table was
`20595208c3a1b6ef138b60898c5308ec3324eb4af42b7aac1a0608f44eeaf636`.
This identifies the selected native samples at this tile size, independent
of the bytes of other series.

The explicit `purejsimage/scientific/writers/ome-zarr` entry measured
47,449 bytes minified. Its dedicated 52,000-byte ceiling leaves about
10% for changes. The writer and Node adapter stay out of default imports.
The browser build, both benchmark typechecks, generated metadata checks
and packed consumer (1,823 files) passed.
The [packed consumer](../scripts/check-package-types.ts) also moves the
source directory between runs. The first example used filesystem paths
in calibration evidence. Using relative object IDs allows the new process
to verify and reuse five complete chunks and regenerate the missing sixth
with the same receipt.

### Independent stack verification

Corpus commit `12e5057` adds `oracles/verify_ome_export.py` and the
commands in `docs/ORACLES.md`. It reads the pinned Leica files using
the XML dimension strides and channel offsets. The generated control
uses the original formula. The verifier checks all stored samples
and padded bits before reading the receipt.

| Source | Samples | Chunks | Extra regions | Exact dtype |
| --- | ---: | ---: | ---: | --- |
| Project007 first series | 7,340,032 | 112 | 6 | uint8 |
| Descending Scan | 36 | 12 | 4 | Big-endian float32 |
| Calibrated control | 693 | 36 | 6 | Big-endian int16 |

All three passed Zarr Python 3.4.2 and NumPy 2.5.5. The [pinned NGFF
schema](#calibrated-ome-zarr-control) checks the image attributes. A
separate profile check interprets channel labels and colors, axes, units,
scale and translation against the sources. It covers these inputs and
does not establish general viewer compatibility.

The first virtual replay refused `micrometer` on a calibrated Z axis.
The [shared length mapping](../src/scientific/ngff-units.ts) now accepts
the NGFF spellings that both stores emit, as well as their existing
abbreviations. The [virtual test](../tests/scientific-virtual-ome-zarr.test.ts)
reads back a Nikon stack, projects it again and checks the same calibrated
metadata and bytes.

### Virtual and persisted access

On Project007 a set reads six identical 32 × 32 crops from both
representations. Here are the median cold times in milliseconds from
three trials. Each cell gives virtual access first, then persisted
access including one conversion. Close a held group after the last set
or reopen all documents for every set.

| Tile edge | Session | 1 set | 10 sets | 100 sets |
| ---: | --- | ---: | ---: | ---: |
| 256 | held | 192.21 / 3325.78 | 200.23 / 3343.86 | 263.24 / 3482.50 |
| 256 | reopen | 187.99 / 3324.87 | 1617.95 / 3361.30 | 14999.81 / 3637.84 |
| 512 | held | 48.90 / 400.76 | 56.60 / 416.27 | 115.34 / 533.15 |
| 512 | reopen | 48.87 / 402.33 | 280.80 / 437.12 | 2223.01 / 675.14 |

The 512-pixel tile spans the source width. This cut conversion from
3308.06 to 385.09 ms with 7,364,608 allocated bytes in either case.
Both small stacks were faster to use virtually through 100 sets.
The companion checks in `47b0ec7` establish the expected digests
independently. All 57,600 crops and all 24 exported groups matched.
See the [benchmark commands, warm passes, bytes and peak RSS](../benchmark/optimization-log.md#ome-zarr-access-and-conversion).

## C. Independent corpus checks

Each crop is a measurement on an existing case. Count logical acquisitions,
generated controls and refusals separately. Follow the companion repository's
[oracle conventions](https://github.com/PureJsImage/PureJsImage-corpus/blob/ed9956d09da3fb820195508898a290f1ee805313/docs/ORACLES.md).

- [x] **C.01** Inventory cached inputs and pinned oracles. Record case,
  numerical evidence, family, vendored byte and offline comparison baselines.
- [x] **C.02** Add a focused collection and small offline numerical subset.
  Use canonical records, independent recipes and the comparison runner.
  Test compatibility of any schema or runner changes against the base.
- [x] **C.03** Target 24 new independent checks on at least 12 logical
  datasets. Seek six new datasets including two real acquisitions. Report
  the exact counts for each class and explain gaps.
- [x] **C.04** Add six checks across the Renishaw map, map2 and StreamLine
  inputs. Use asymmetric positions, off-center crops, channel sums and a
  corrected ratio. Verify native order against ORGN and reserve map2 for
  a blind check of the first implementation.
- [x] **C.05** Add four ENVI checks. Distinguish the existing scientific and
  geographic int16 cases. Generate matched BIP, BIL and BSQ acquisitions with
  asymmetric values, irregular wavelengths, a known ratio and an uncalibrated control.
- [x] **C.06** Add four HDF5 checks. Inspect deflate.h5, HSpy example2 v3.1
  and other dialects with h5py. Test seams, partial final chunks, overlap and
  contiguous versus compressed storage.
- [x] **C.07** Add three BCF checks. Compare the 16 × 16 and 30 × 30 packed
  acquisitions, disjoint energies and independent sums. Check the relation
  to the stored aggregate. Include a reproducible partial-support case.
- [x] **C.08** Add three Sentinel-2 checks using T10SEG on 2024-06-25 and
  the optical oracle. Check calibrated reflectance, mixed-validity NDVI and
  already-applied offsets offline.
- [x] **C.09** Add four OME-Zarr checks without losing int16-2x3 or scene06.
  Generate an odd-sized multichannel stack with distinct channels, nonzero
  origin and anisotropic spacing. Check samples, axis order, transforms and
  native edge chunks independently.
- [x] **C.10** Inspect [wood Raman data](https://zenodo.org/records/20675391)
  and other pinned instrument sources for small complete acquisitions.
  Check sizes, data, rights and privacy before admission. Keep uncertain assets external.
- [x] **C.11** Record revisions, measured hashes and sizes, attribution, rights,
  privacy, companions, selections, tool versions, conventions, tolerances and
  discrepancies. Preserve original bytes and deterministic generation or mutation
  recipes. Regenerate reports and indexes from the canonical records.

### Baseline evidence

All 989 distinct opened blobs passed byte count and SHA-256 checks. The
corpus had 701 cases in 187 families and 2,919,668 bytes stored in Git.
The 623 numerical cases covered 168 families with 874 regions, 52 series,
113 calibrated checks, 285 transforms, 243 masks and five reductions.
548 cases had local oracle replay and 75 had published references. The
99 packages in the Python 3.12.13 oracle environment matched the pins.
The base offline run passed 700 cases. Only `geo/gsc/gsc-fakegsc-gsc`
was unsupported. There were no failures, crashes, timeouts or missing inputs.

### New instrument acquisitions

Companion revision `1f7c13ca3998b9cb2f3e3c6818b507ea735c1364` adds
three external acquisitions. See `docs/ORACLES.md` and
`oracles/instrument_maps.py` in that checkout.
The original wood map, an UltraX detector map and a SuperX aggregate add
five exact regions, including three series and two reductions. The six
UltraX event histograms agree with their own stored spectra at every bin.
The SuperX file has no exact detector binding. Its 4,096 raw counts remain
available. RosettaSciIO asset rights are unconfirmed. The wood record
uses CC BY 4.0. All files stay external. The corpus now has 704 cases,
626 numerical cases, 879 regions and unchanged family and vendored totals.

In the corpus, use the pinned Python environment from `oracles/environment.txt`.
Sync checks the size and hash of each downloaded record and extracted member.
Commit `1eded5d` adds exact ZIP record requests with no full response fallback.
Commit `746d80d` prevents a saved control build from inheriting a surrounding
checkout's Git revision. Its executed build digest matched the original
baseline. All four initial collection cases passed against the base and
`c5b3134b`. The four independent replays, 11 Python tests and 77 corpus
tests passed.

```sh
npm run corpus -- sync --collection verified-measurements
.cache/oracles/bin/python -B oracles/regions.py --collection verified-measurements
npm run report:purejsimage -- --library ../PureJsImage --offline --collection verified-measurements --output .cache/measurements/report
```

### Independent Raman measurements

With corpus `7bf0738`, run the collection commands above. The
`oracles/measurements.py` recipe adds eight regions to four WDF acquisitions.
Seven are on the three Renishaw maps. They cover an asymmetric spectrum and
a seven-product crop per map plus all 2,205 StreamLine sums. The eighth
is a wood ratio. NumPy places spectra by measured ORGN coordinates, checks
WMAP traversal and converts stored wavelengths on map and map2 using the
incident wavenumber. StreamLine keeps column-major order. Its full 64-channel
sum digest is `1c5dee6114c2384a8c73e6e87571ec5a2e56d4d8d8416f43d83577f510fc1b77`.

The four intervals start at the integer parts of N/8, N/4, N/2 and 3N/4,
where N is the channel count. The intervals contain 5, 3, 7 and 4 channels.
These choices exercise arithmetic without identifying any compound.
The same rule applied to map2 after the library implementation was committed
at `b0f691db`. The first comparison passed without adjustment.

| Input | Crop x, y | Size | First ratio |
| --- | --- | --- | ---: |
| map | 1, 0 | 2 × 2 | 2.637988060084078 |
| map2 | 6, 4 | 3 × 2 | 1.0115661794922204 |
| StreamLine | 15, 9 | 3 × 2 | 1.2346272274741779 |
| wood | 50, 30 | 3 × 2 | 0.014376747745392108 |

All 154 values and mask entries matched exactly. All were valid. The
independent Python test also covers missing data and division by zero.
With the new expectations the base passed both Velox cases and reported
four unsupported window jobs. The branch passed all six cases and the
independent replay. No new input bytes were required.

### Offline ENVI controls

Corpus `f39b583` includes `verified-measurements` and the fully offline
`verified-measurements-smoke`. To reproduce the small comparison from
the corpus checkout after building the library, run

```sh
npm run corpus -- sync --collection verified-measurements-smoke --offline
.cache/oracles/bin/python -B oracles/regions.py --collection verified-measurements-smoke
npm run report:purejsimage -- --library ../PureJsImage --offline --collection verified-measurements-smoke --output .cache/measurements/small
```

The existing two-band ENVI controls cover a scientific BSQ pair and three
registered geographic rasters. The new signal uses 7 × 5 pixels, eleven
uneven wavelengths, a three-byte offset and signed int16 samples. BIP and
BSQ are little-endian. BIL is big-endian. These encodings and the BIP
header with no wavelength unit count as one logical signal. They add
seven unique blobs and 3,273 vendored bytes under CC0.

Rasterio 1.5.2 and NumPy 2.5.5 gave identical results on all three layouts.
In the 4 × 3 crop at (2, 1), the corrected ratio is
`(34 + 4x) / (6 + 3y)` at nine valid pixels. A zero divisor at (4, 2)
and missing samples at (3, 3) and (5, 2) invalidate seven of the 84
products. The unitless header preserves raw results and rejects the nm
window. See `docs/ORACLES.md` in the corpus for endpoint and mask rules.

At this checkpoint the small collection passed 4/4, the focused collection
passed 10/10 on the branch and 2/10 on the base. All eight base differences
were missing support for named windows. Both collections passed independent
replay. The corpus now has 708 cases, 630 numerical cases and 895 regions.
The additional selections include equivalent encodings and controls.

### Independent HDF5 checks

Corpus `e6fa3ff` adds nine regions. Two overlapping patches on the GDAL
Deflate file reach the last column. A third patch checks HSpy example2.
The Delmic ratio and the last wavelength add two more. The offline
`scientific/hspy/signal` control adds four. The pinned h5py recipe in
`oracles/hdf5_windows.py` regenerates the 16,489-byte file before opening it.
Contiguous and shuffled, Deflate-compressed, Fletcher32-protected versions
of the same signed big-endian scan agree on all 5 × 7 × 11 values. Compare
the seven products and masks over (3, 2) through (6, 4) in both versions.
Check the unallocated chunk at channel 5 and partial final chunk at 10
separately. The physical interval centers have a 0.25 eV step from 10 eV.

The first comparison exposed an XY refusal on Delmic. The reader now
supports that plane without changing the original view. An initial test
budget counted only the new patches and refused the HSpy full decode.
Keeping the original full-decode limits resolved it. All 14 focused cases
passed with the built library and independent replay. The base passed four
and reported ten unsupported measurements. The new file is the only
addition to Git for this group.

### Bruker count comparisons

Corpus `f02a8f4` adds 13 selections on four existing external files.
The original checks remain in place, including the 1.747–1.758 keV
measurement on the 30 × 30 acquisition. Run the
[collection commands](#new-instrument-acquisitions) to include the BCF
cases. The built library passed all 18 cases. The base passed five and
could not run the other 13. All 18 passed independent replay.

The [reader](../src/scientific/readers/bcf.ts) reports both the pixel sum
and the stored spectrum total. RosettaSciIO 0.16.0 and NumPy in the
corpus script `oracles/bcf_measurements.py` check these separately.
All three maps have a single index and matching image geometry. Sharing
that index does not guarantee equal totals.

| Bruker map | Pixel sum | Stored spectrum | Channels that differ |
| --- | ---: | ---: | ---: |
| 16 × 16 packed | 20,194 | 20,198 | 4 |
| 30 × 30 compressed | 18,621,362 | 18,621,587 | 188 |
| 50 × 50 v2 | 949,769 | 949,769 | 0 |

Check all 2,048 stored channels. Sum the decoded maps separately at
0.42–0.69 and 1.60–1.85 keV. At (1, 2) compare a 3 × 2 ratio using the
same peaks with backgrounds at 0.80–1.00 and 1.90–2.00 keV. Preserve
negative corrected results and valid zeros. The 64 × 64 `test_TEM.bcf`
omits 13 positions in ten rows. Keep image 3 and the 26,005-count
spectrum. A dense array filled with zeros cannot establish whether
those positions were acquired.

When neither energy coefficient is present, the [raw channel tests](../tests/scientific-bcf-map.test.ts)
read the stored spectrum, an XY plane and a point series by index. Setting
the unit to keV in a request cannot supply missing calibration. Removing
only one coefficient remains an input error. The
[browser check](../browser-tests/scientific-spectral-windows.pw.ts) uses
the same [mutation](../tests/helpers/bcf.ts) on the 3 × 2 fixture. All 78
focused tests and nine Playwright checks passed. The standalone BCF reader
grew by 163 minified bytes. The core and scientific platform stayed the same.

### Sentinel-2 offsets and masks

Corpus revision `414bd0f` adds three 9 × 5 windows on
`geo/sentinel2/t10seg-20240625` and a generated, 6,436-byte
`geo/sentinel2/stac-offset-applied` control. Rasterio 1.5.2 and NumPy
2.5.5 in `oracles/optical_analysis.py` and `oracles/stac_control.py`
independently derive the native values, map coordinates, NDVI and masks.
The collection uses only local assets, including STAC search and byte ranges.

| Selection | Finite NDVI without screening | Finite NDVI with screening |
| --- | ---: | ---: |
| T10SEG at (2061, 233) | 45 | 9 |
| T10SEG at (2499, 5117) across row 5120 | 25 | Unscreened check only |
| STAC at (13, 13), 5 × 5 | 23 | 11 |

The first T10SEG pixel has red and near-infrared values 2,096 and 1,857.
Subtract 1,000 once and divide by 10,000 to obtain 0.1096 and 0.0857.
The ratio is −239 / 1,953 before float32 rounding. The STAC page retains
the −0.1 offset and records that the producer already applied it. The
[reader](../src/geo/readers/sentinel2.ts) uses the scale alone in that case.
Both scenes passed on the base and the branch. Of 20 cases in
`verified-measurements`, the base passed seven and reported 13 unsupported.
The branch and independent replay passed all 20. The corpus checks passed
84 TypeScript tests and 18 Python tests. The separate Landsat 9 comparison
also passed after the shared oracle change.

### Calibrated OME-Zarr control

Corpus `656d46b` adds `scientific/ome-zarr/calibrated-czyx` and keeps
`int16-2x3` and `scene06-ozx`. Its `oracles/ome_stack.py` uses Zarr 3.4.2
and NumPy 2.5.5. Run `oracles/regions.py --collection verified-measurements`
in the pinned environment. The recipe regenerates 40 objects totaling
2,637 bytes. It checks all 693 signed samples, channel names and colors,
nonzero origins, unequal spacing and all 36 padded chunk payloads. The
catalog compares six exact selections. One crosses both chunk seams.
The first XY sample at C1, Z1 is a valid zero. The last sample is 12,292.

The [pinned image schema](https://github.com/ome/ngff-spec/blob/c38936e37020815c56e1f8dd520958f305f24be3/schemas/image.schema)
passed in Ajv 8.20.0. Negative controls reject a substituted schema and
an invalid image. This checks attribute structure separately from
opening the array and interpreting its coordinates.

### Independent selection count

Compare the regions and optical windows of each case with corpus base
`ed9956d`. All earlier selections remain. The 52 new region records
include five repeated ENVI checks across layouts and one repeated HSpy
ratio across storage variants. Counting each once gives **46 distinct
regions and five optical windows**. Count the four ENVI files as one
signal and the two HSpy layouts as one signal. Count the unitless ENVI
raw read once. Its calibration refusal adds no extra numerical result.

| Input | Logical datasets with new checks | Distinct regions | Optical windows |
| --- | ---: | ---: | ---: |
| WDF | 4 | 10 | 0 |
| Velox EMD | 2 | 3 | 0 |
| ENVI | 1 | 3 | 0 |
| HDF5, HSpy and Delmic | 4 | 8 | 0 |
| BCF | 4 | 13 | 0 |
| Sentinel-2 and the STAC control | 2 | 3 | 5 |
| OME-Zarr | 1 | 6 | 0 |

Seven of the 18 logical datasets are new. The wood Raman file and two
Velox acquisitions are external. ENVI, HSpy, STAC and CZYX are generated
controls. The 26-case collection includes five unchanged comparison
cases alongside 21 with additions. It passed all 26 on the branch and
13 on the base, which reported 13 unsupported. There were no failed or
unavailable inputs. All 26 replayed independently from 98 unique blobs.
The offline subset passed all eight on the branch.

### Source and evidence audit

Corpus commit `9281db2` records the two offline sync commands in
`docs/ORACLES.md`. A clean source archive with an empty materialization
directory reproduced 65 independent cases, including all eight in
`verified-measurements-smoke`. Running `oracles/regions.py` with the full
cache checked 558 Python cases. The 75 published references are separate.

For the 26 focused cases, all 99 required paths and the corresponding
source blobs matched their byte counts and SHA-256. The unitless control
shares the BIP payload. The 98 unique inputs contain 419,437,178 external
bytes and 30,348 generated bytes. The new controls added 28,835 bytes to
Git. All 15 cases with unknown redistribution rights remain external.
The wood ZIP record and both complete EMD archives also matched their
transport hashes. The 11 updated cases retain their earlier assets,
companion lists, provenance, rights, privacy records and selections.

Check `catalog/cases` for selection details and tolerances and
`catalog/sources` for pinned revisions and license evidence. The 51
reference operations in the focused cases used NumPy 2.5.5, h5py 3.16.0,
RosettaSciIO 0.16.0, Rasterio 1.5.2, Zarr 3.4.2 and aicspylibczi 4.0.1.
An operation may check multiple regions. The reported region count
excludes duplicate encodings. Keep external acquisitions, detailed
comparison logs and private instrument metadata out of Git.

### Corpus after the additional checks

Compare `generated/coverage.json` and the case records at `ed9956d` and
`d175ac8` in the corpus. The distribution by family gained six ENVI
cases, two Velox EMD cases and one each for Sentinel-2, HSpy, OME-Zarr
and WDF. All 187 families remain, including 168 with numerical checks.

| Evidence | Base | After the additional checks |
| --- | ---: | ---: |
| Cases / numerical cases | 701 / 623 | 713 / 635 |
| Certification records | 652 | 690 |
| Regions / optical windows | 874 / 33 | 937 / 38 |
| Series / linear calibrations | 52 / 113 | 62 / 152 |
| Transforms / masks | 285 / 243 | 288 / 260 |
| Reductions / ratios / calibration refusals | 5 / 0 / 0 | 15 / 14 / 2 |
| Files in Git / bytes | 93 / 2,919,668 | 145 / 2,948,503 |
| External members / bytes | 896 / 12,504,115,907 | 903 / 12,611,366,670 |
| External downloads / bytes | 871 / 12,284,980,934 | 878 / 12,360,570,409 |

The [ENVI acquisitions](#envi-acquisitions) add seven regions. The
[EIGER detector](#eiger-frame-reuse) adds four. Using the same
[counting rule](#independent-selection-count) gives **57 distinct regions
and five optical windows across 21 logical datasets**. Nine datasets
are new, including five external acquisitions and four generated controls.
Two ENVI regions also check refusal of a physical window without units.
The sparse BCF case separately checks a missing spatial product.

The 29 focused cases include 12 new, 12 revised and five unchanged
cases. All prior regions and windows remain. For T10SEG, hashing the
first five windows of the new replay reproduced both prior digests.
Hashing all eight reproduced the revised sample and display digests.
The 105 paths resolve to 104 distinct blobs. All 17 cases with unknown
redistribution rights remain external. Of 57 certification records in
the collection, 56 use versions pinned in the current environment. One
is the original EIGER reference. New EIGER comparisons use h5py.

## QA. Integration and review

- [x] **QA.01** Run focused tests, `npm run build`, `npm run check`, browser
  checks in Chromium, Firefox and WebKit, [lane typechecks and scientific
  benchmarks](../benchmark/README.md#scientific-reader-source-and-memory-harness).
  Check manifests, package metrics, generated docs and a clean packed consumer.
- [x] **QA.02** In the corpus validate, build the index and run `npm run check`.
  Replay independent oracles. Compare numeric-smoke, the focused collection
  and all available inputs offline against the built library. Report deltas.
- [x] **QA.03** Review both cumulative diffs, trace a success and a refusal
  to storage, recheck resource lifetimes, identity, precision, orientation,
  masks, amplification, cold starts and import boundaries. Repeat affected gates.
- [x] **QA.04** Provide a reproducible short demo, revision references,
  results and limitations. Distinguish actual measurements from estimates.

### Final integration checks

Start with the [offline Raman job](measurement-jobs.md#try-the-offline-raman-example)
and the [small Leica export](ome-zarr-stack.md#try-a-small-leica-file).
For an acquisition and an independent comparison, follow the
[StreamLine steps](measurement-jobs.md#repeat-on-streamline-with-an-independent-reader)
with [corpus `d175ac8`](https://github.com/PureJsImage/PureJsImage-corpus/tree/d175ac8f7e93a76d24ff4476be9a0125b7906672).
The [storage trace](#storage-and-bundle-review) covers the job and the
refusal when a Bruker file lacks energy calibration.

The build and both lane typechecks passed. On the code in `3a1f7676`,
`npm run check:full` passed 7,767 fast tests and 229 slow tests. The
three tests that need the sibling corpus passed separately with
`PUREJSIMAGE_EVAL_CORPUS=../PureJsImage-corpus npm test -- tests/measurement-eval.test.ts`.
All 146 scientific smoke workloads and 116 range workloads passed.
The range run covered 29 workloads at four delays. Both runs reproduced
the earlier output hashes.

The focused browser run passed 258 tests across Chromium, Firefox and
WebKit. After the [saved limit and cancellation fix](#reopening-a-job-with-its-limits),
the affected WDF test passed again in each engine. In a separate HTTP
test each browser worker recovered from cancellation, reproduced all nine
files and detected a changed acquisition through a fresh source.

### Package boundaries

The [package contract](../tests/project-contract.test.ts) checks both
opt-in imports and both Node adapters. It also keeps the measurement and
stack writer functions out of the root, scientific and analysis exports.
The first full run after the ENVI fix exposed two missing expectations
for these additions. The 47 package contract tests passed with
465,000 and 52,000 byte ceilings on the separate browser entries.
The [fourth measurement reader](scientific-measurement-site.md#evidence)
later brought the measurement bundle to 477,562 bytes with a 480,000 byte
ceiling. The writer and ordinary package limits stayed the same.

After the additional checks, all 245 earlier package export mappings
were unchanged. The four new entries resolved in the packed install.
The [package metrics](../benchmark/generated/package-metrics.json)
at `dbdb1724` report 440,317 minified bytes for measurements and 48,592 for the
writer. The Node core entry grew by 162 bytes, its execution chunk
by 24 and the image worker by four. The scientific entry grew by
18,048 to 271,811. No existing ceiling changed. A separate browser
build of the installed ESM with esbuild targeting ES2022 kept the
root at 125,248 bytes, JPEG at 117,084 and PNG at 98,670. None of
these three imports included either opt-in workflow.

### Packed jobs across runtimes

With the code at `b4e3a6ad`, the local package installed alone in an
empty directory. It contained 1,823 files and unpacked to 14,662,155
bytes. Node 22.21.1, 24.22.1 and 26.15.0 produced matching bytes in
63 files. The check covered all CLI modes for StreamLine, the 30 × 30
Bruker map and T10SEG. Each runtime ran the Node 22 plans. The comparison
also included a [Leica export](ome-zarr-stack.md#try-a-small-leica-file)
and the three small examples. Corpus `d175ac8` matched 129 values and
their masks against the original measurements and all 36 Leica samples.

The [portable example](../examples/verified-measurements/index.ts)
originally wrote the same job with a different property order. It now
uses the public project serializer with the same final newline as the
CLI. In a local dedicated worker in each of Chromium 159, Firefox 157
and WebKit 27.2, the StreamLine and Bruker jobs, both result directories
and the Leica export matched Node 22 in all 35 files. The
[browser regression](../browser-tests/verified-measurements.pw.ts)
compares the UTF-8 job with fresh CLI output before replay.

After [fitting the WDF reads](#fitting-wdf-reads-to-a-byte-limit), an
offline install at `dbdb1724` unpacked to 14,664,998 bytes in 1,823
files. It had no runtime dependencies. All 63 files from the earlier
run still matched. Adding the exact 456-byte job and a 3 × 5 crop with
six reads brought the comparison to 89 files across all three Node
versions and 53 files per browser worker. The independent verifier
checked 276 values and flags over the five jobs, including repeated
points, and all 36 samples of the small Leica export.

Importing the source adapters from `purejsimage/browser` in these
examples used to require canvas declarations even when the caller
only needed a File. Use `BlobSource` and `MemorySource` from
`purejsimage` in the shared examples. The package selects its browser
entry when bundling for the browser. The
[packed consumer](../scripts/check-package-types.ts) now typechecks
the examples against the DOM, WebWorker and Node environments
individually, including Node without DOM declarations. The worker
bundle stayed at 582,375 minified bytes in this comparison.

### First full comparison

With library `766d72f2` and corpus `9281db2`, the 701 earlier verdicts
stayed the same. The ten new cases passed. The single unsupported case
remains `geo/gsc/gsc-fakegsc-gsc`. Both reports had zero failures,
unavailable inputs, crashes and timeouts. Compare by case ID and verdict.
Run times include separate child processes and do not measure reader speed.

| Measure | Initial corpus | First full comparison |
| --- | ---: | ---: |
| Cases / passes | 701 / 700 | 711 / 710 |
| Families / numerical families | 187 / 168 | 187 / 168 |
| Numerical cases / regions | 623 / 874 | 633 / 926 |
| Series / linear calibrations | 52 / 113 | 62 / 148 |
| Transforms / masks | 285 / 243 | 288 / 259 |
| Reductions / ratios / refusals | 5 / 0 / 0 | 14 / 13 / 1 |
| Objects in Git / bytes | 93 / 2,919,668 | 145 / 2,948,503 |
| External objects / bytes | 896 / 12,504,115,907 | 899 / 12,606,260,583 |

The full reports took 181.72 and 179.85 seconds with two workers.
The branch passed all 58 numeric smoke cases, eight measurement smoke
cases and 26 focused cases. Validation, index regeneration, all 86
TypeScript and 21 Python tests and the [independent replay](#source-and-evidence-audit)
passed. These results precede the additional checks below.

Build the library with `npm run build`. From the sibling corpus
checkout, follow its `docs/ORACLES.md` for the local Python environment
and sync instructions. The full offline run needs all inputs cached.
Use a private directory for the detailed reports.

```sh
npm run corpus -- validate
npm run corpus -- build-index
npm run check
.cache/oracles/bin/python -B oracles/test_regions.py
.cache/oracles/bin/python -B oracles/regions.py
dest=$(mktemp -d)
for group in numeric-smoke verified-measurements-smoke verified-measurements
do
  npm run report:purejsimage -- --library ../PureJsImage --collection "$group" \
    --offline --jobs 2 --output "$dest/$group"
done
npm run report:purejsimage -- --library ../PureJsImage --offline --jobs 2 --output "$dest/full"
```

### Comparing both corpus revisions

Run the same offline command with both library builds and both corpus
checkouts. Each pair of reports for a given build had the same digest
of the compiled files. These are wall times for test runs with two
workers. They include setup and process startup.

| Corpus | Library | Passed / total | Unsupported | Seconds |
| --- | --- | ---: | ---: | ---: |
| `ed9956d` | `0f238025` | 700 / 701 | 1 | 181.72 |
| `ed9956d` | `dbdb1724` | 700 / 701 | 1 | 220.18 |
| `d175ac8` | `0f238025` | 697 / 713 | 16 | 185.29 |
| `d175ac8` | `dbdb1724` | 712 / 713 | 1 | 184.12 |

No run had a failure, crash, timeout or unavailable input. The original
corpus produced identical records for all 701 cases after excluding
elapsed time and peak RSS. That comparison included 362 output hashes.
The GSC case `geo/gsc/gsc-fakegsc-gsc` remains unsupported.

On the expanded corpus the original library lacked the named spectral
window API for 15 cases. Seven existing cases added window checks
(three WDF, three BCF and one Delmic). Eight new cases exercised it
(six ENVI, one HSpy and one WDF). All 15 passed on `dbdb1724`. All 698
other records matched, excluding time and peak RSS. The same build
passed 58 of 58 numeric smoke cases, eight of eight measurement smoke
cases and 29 of 29 focused cases. See the
[evidence and storage changes](#corpus-after-the-additional-checks).

After the saved job fix, `3a1f7676` reproduced all 701 records on the
original corpus and all 713 records from `dbdb1724` on the expanded
corpus, again excluding elapsed time and peak RSS. The focused and both
smoke collections passed again. A separate T10SEG run exceeded its
92-second limit during the full library test. It passed in 38.79 seconds
in isolation and 39.26 seconds in the full offline comparison with the
same limit.

### Storage and bundle review

On the [StreamLine job](#wdf-execution), a Linux file trace matched the
application counters. Inspection and planning each read 37,788 bytes in
28 requests. Execution and original verification each made 67 reads for
7,463,050 bytes. Each included two metadata passes and two complete
3,689,873-byte identity passes. The numeric operation made three 2,576-byte
reads at offsets 1,173,268, 1,250,492 and 1,327,716. The writer synced
and read back all seven payloads before creating `complete.json`.
Neither subset nor integrity verification opened the input. The
independent Python check matched 114 samples, 42 values and their masks.

To repeat the trace, prefix the [CLI commands](measurement-jobs.md) with
`strace -f -qq -s 0 -y -e trace=openat,pread64,read,write,fsync,close -o TRACE`.
Use a different private trace for each command. Filter reads by input
file descriptor and include resumed calls. The same check on the BCF
control with no energy calibration refused keV planning after six reads
for 3,380 bytes. It left stdout empty and produced no output directory.
Channel indices still returned 3, 6, 60 and 70,000 counts at (2, 1).

The [bundle tests](../tests/measurement-bundle.test.ts) cover immediate
reuse of the caller's buffers, edits to the job during encoding, cancellation
and a replay adapter that omits a required plane. The writer captures
the preview in its own BMP body before yielding. Original verification
checks the replayed plan, native types, sample and class planes, and the
NaN convention for masked output. The [browser tests](../browser-tests/verified-measurements.pw.ts)
compare every file including the manifest and receipt. All 18 runs
matched the CLI on fixtures and real inputs in three engines.

For the preview check against `72d3c1e4`, seven fresh Node processes per
version and shape encoded a float64 plane with every seventeenth pixel
invalid. A second pass ran after collection. All 112 previews matched
byte for byte, including padding. With a 512 × 512 plane the cold median
went from 7.64 to 6.48 ms and peak RSS from 88.38 to 88.18 MiB. A
1 × 262,144 plane went from 63.77 to 34.05 ms. The 262,144 × 1 case
saved 768 KiB of array storage but its second call rose from 6.79 to
12.48 ms. Five processes per version and shape then measured seven
calls each after 12 warmups. All 280 outputs matched. The wide median
was 6.50 and 6.47 ms. These timings cover only the BMP step.

### Job budgets and receipts

The [session tests](../tests/measurement-session.test.ts) cover a
480-byte working budget that leaves 93 bytes per WDF read. A request for
24 adjacent float32 channels needs two reads per pixel. The old estimate
rounded up to 24 channels and admitted a four-read budget for four pixels.
Planning and execution now both fit 23 whole channels in the first read.
Request a new plan if an earlier estimate split a sample at the byte limit.

An additional sweep used unaligned WDF views of 6 × 5 pixels with 17, 20,
24, 31, 63, 127, 255 and 512 channels. Both fast axes, three selections
and 22 working budgets gave 1,056 plans. Of these, 110 refused insufficient
memory. The rest ran with and without embedded samples. All 1,892 results
matched the default-budget values, masks and predicted reads. There were
11,902 numeric reads for 4,228,304 bytes and 278 successful subset replays.
Alignment scratch now counts toward measured kernel memory. Cancellation
after the first unaligned read released the allocation. An aligned borrowed
span contributes to the planned bound and the read counters only.

The [verifier](../src/analysis/measurements/recorded-cost.ts) now checks
the two identity passes against each resource's size and 1 MiB chunking.
It checks the active subset or reference limits and WDF sample coverage.
These checks can reject internally impossible receipts. Only an original
replay observes new source reads.

The [five-layout comparison](#layout-comparison) against
`d49342dd` matched 500 pairs of input hashes, output hashes, plans and
read counters. The X-fast and Y-fast overlap medians changed from 11.11
to 11.20 ms and 11.46 to 11.64 ms respectively. Peak RSS changed from
123.34 to 123.59 MiB and 123.59 to 122.16 MiB. The fix corrects accounting.

### Fitting WDF reads to a byte limit

The [StreamLine job](measurement-jobs.md#repeat-on-streamline-with-an-independent-reader)
at `6e8a50a3` needed 7,728 bytes in three reads for six pixels.
It refused a 456-byte execution limit even though the job needs only
19 float32 samples per pixel. When the first estimate is too large,
the [planner](../src/analysis/measurements/spectral.ts) now tries shorter
groups of adjacent spectra or contiguous runs of selected channels.
It resolves the calibration once and checks the resulting tiles with
and without saved samples. A 6,000-byte budget took six reads and the
456-byte budget took 24. All three jobs produced identical values,
masks, samples and previews.

For the whole 45 × 49 map, set the same request's `roi` to
`{"x":0,"y":0,"width":45,"height":49}`. Use the bytes and reads below
for `maxExecutionBytes` and `maxExecutionReads` respectively. Each row
gives both the predicted and measured cost of the numeric operation.
The last column includes space for a possible aligned copy of the input.

| Reads | Bytes | Largest read, bytes | Kernel bound with subset, bytes |
| ---: | ---: | ---: | ---: |
| 45 | 3,449,160 | 76,648 | 459,867 |
| 90 | 3,423,240 | 38,824 | 384,219 |
| 315 | 3,293,640 | 10,456 | 327,483 |
| 2,205 | 2,205,000 | 1,000 | 308,571 |
| 8,820 | 167,580 | 28 | 306,723 |

All five cases used 306,571 managed bytes at peak. For each case,
the independent verifier at corpus `d175ac8` checked 41,895 samples
and reproduced 15,435 values and flags from the saved subset and the WDF.
The [timings](../benchmark/optimization-log.md#wdf-execution-budgets)
show why the default keeps the longer reads.

The [session tests](../tests/measurement-session.test.ts) cover X-fast
and Y-fast crops, an invalid signal, a final one-row tile, refused byte
and call limits, and metadata-only plans. The [browser check](../browser-tests/scientific-spectral-windows.pw.ts)
uses a 120-byte execution limit on a Y-fast Blob. A separate comparison
on 6,048 combinations of crop, channel count and limits preserved all
1,222 accepted plans from the previous package. Another 598 fit. All
3,639 executions matched the previous default numeric results and new
estimates. Enumerating uniform group sizes on 29 lengths from two through
1,024 points on both fast axes gave 868 distinct budgets, including 228
crossing tile boundaries. All 1,736 runs matched the expected largest
read, total bytes, calls and ratios. The planner does not search arbitrary
mixtures of group sizes.

### Reopening a job with its limits

Passing `job.limits` to either TypeScript opener used to fail even
though the CLI could restore the same job. Both openers and the CLI
now validate all six budgets and three fixed limits on a saved job.
The [session tests](../tests/measurement-session.test.ts) check changed
ceilings, missing fields, unknown options and a fresh range source.
The [CLI test](../tests/measurement-cli.test.ts) rejects an incomplete
record before opening a file, including when given a separate limits file.
See [how to rebind a job](measurement-jobs.md#select-in-a-browser-and-replay-in-node).

The StreamLine example uses 456 bytes in 24 numeric reads. With 256 KiB
HTTP pages and a 1 MiB cache, a cold client needed a one-byte probe and
544,145 response bytes for metadata. Execution transferred 7,904,034
more bytes in 32 requests. The two identity passes accounted for
3,427,729 and 3,689,873 bytes, the second metadata pass for 262,144
and the numeric reads for 524,288. These are loopback response bodies.
The eight output files matched the local CLI.

In another run a 4 MiB cache held the whole acquisition. Rechecking the
same source made no requests. Changing a byte outside the crop affected
neither the selected samples nor the outputs. A fresh source still
rejected the original identity, with and without an ETag. Running the
job against the changed input produced a different invocation hash.

Cancellation during graph planning used to report invalid input. The
[browser test](../browser-tests/scientific-spectral-windows.pw.ts)
now cancels a replay and retries with the saved limits. The Node tests
also check that planning preserves the original reason. In six fresh
processes, held and reopened sessions on StreamLine, Bruker and T10SEG
completed 42 runs and recovered from six cancellations. All 350 saved
files matched. After collection, ArrayBuffer bytes returned to the warm
baseline in each process and no acquisition handle remained open.

The final packed install reproduced all 89 files on each of the three
Node versions and all 53 files in each browser worker. The measurement
entry measured 440,358 minified bytes. No ceiling changed.

### Reusing input objects

The [file binding regression](../tests/measurement-bundle.test.ts)
opens the WDF fixture, then immediately replaces the source in the
caller's input object with a map of equal size filled with 99 counts.
The old run read the first sum (34) from the file but stored the
replacement's digest. The replacement's first sum was 198. The session
now captures the source before opening can yield. Only the original
file verifies. The same tests cover changing a one-read metadata budget
during path resolution. The [session tests](../tests/measurement-session.test.ts)
also check that editing an expected identity or turning on embedding
after a run starts cannot change that run.

In a separate Linux process check, a directory watcher sent a signal
to the CLI on the first write to `samples.npy` for a generated
256 × 128 × 64 WDF. Both SIGINT and SIGTERM gave exit 130, empty
stdout and an `ABORTED` diagnostic. Both removed the new directory.
A SIGKILL left six files, including 524,288 bytes of the incomplete
sample file. Verification refused the missing receipt. A rerun refused
to overwrite the partial directory. Reusing the path cleaned up by
SIGTERM succeeded and passed all three verification modes.

### Checking all Sentinel-2 inputs

A full-height screened column at x = 641 failed at B08 tile 44 on
`8b18ea14`. The JPEG 2000 packet length table gave 84,247 bytes.
The decoder consumed 84,246. The last header bits ended exactly on FF
and the decoder started the body on the following 00. The checked
[packet reader](../src/codecs/jpeg2000-packets.ts) now consumes the
required zero stuffing bit and aligns the next byte as specified in
[T.800 B.10.1](https://www.itu.int/rec/dologin_pub.asp?id=T-REC-T.800-201906-S%21%21PDF-E&lang=f&type=items#page=79).
The original plan then ran with 357 reads of 21,251,999 bytes, separate
from the two 51,070,214-byte identity passes. The 236,070-byte kernel
ceiling held. The 10,980 results included 454 valid values.

The [471-byte grayscale fixture](../tests/fixtures/jpeg2000/terminal-ff.jp2)
is a generated 17 × 16 image. Use the seeded samples in the
[packet tests](../tests/jpeg2000-hardening.test.ts) with Pillow 13.0.0,
OpenJPEG 2.5.4, mode L, one resolution and `plt=True`. Both streams with
and without PLT decode exactly. Corrupt lengths, a set stuffing bit
and a truncated header still fail. All 11 `npm run fixtures:jpeg2000`
cases passed. Five alternating pairs of
`node benchmark/jpeg2000/run-rss.ts --output <path>` against `8b18ea14`
kept the pinned 29,301-byte JPEG identical. Median cold and warm resize
times changed from 503.43 / 436.76 to 497.97 / 437.88 ms. Maximum RSS
changed from 122.67 / 127.04 to 124.70 / 129.37 MiB. All stable codecs
together grew by 30 minified bytes. No size limit changed.

Corpus `eb20ab0` checks the same 323 native tiles independently. The
[replay](../benchmark/scientific/verify-sentinel-tiles.ts) reads one
tile at a time and pins the table digest. All 271,260,900 red,
near-infrared and scene classification samples matched. Run from the
library with the corpus environment and T10SEG product prepared.

```sh
corpus=../PureJsImage-corpus
scene="$corpus/.cache/materialized/geo/sentinel2/t10seg-20240625/MTD_MSIL2A.xml"
tmp=$(mktemp -d)
"$corpus/.cache/oracles/bin/python" -B "$corpus/oracles/sentinel_tiles.py" "$scene" > "$tmp/expected.tsv"
node benchmark/scientific/verify-sentinel-tiles.ts "$scene" > "$tmp/actual.tsv"
cmp "$tmp/expected.tsv" "$tmp/actual.tsv"
```

Six additional jobs covered three 512 × 512 crops, the last pixel,
the full column and a [water and cloud boundary](../examples/verified-measurements/t10seg-water.json)
at (725, 4217). The NumPy original-source check matched 1,594,916 DNs,
137,604 native class cells and all 797,458 NDVI values and masks,
including 113,259 valid values. The first water pixel has DNs 2,242 and
2,062, giving −180 / 2,304 after offsets. The 195-byte subset recovered
all 25 water pixels and excluded 20 cloud pixels. This example also
passed browser selection and byte-identical Node replay in all three
engines with `PUREJSIMAGE_SENTINEL_SAFE="$scene"`. These checks leave
the 32 raw regions and eight optical windows of case revision 3 intact.

### Private input in diagnostics

Six of 11 malformed command lines on `80ec1819` echoed a synthetic signed
URL on stderr. It appeared in an unknown request, rectangle, window or
limit property, or in the unit for a new or saved request. Each command
now exits 1 with empty stdout, an error code and a diagnostic that omits
the supplied text. The [CLI checks](../tests/measurement-cli.test.ts)
keep the field or the calibrated unit visible. The
[bundle tests](../tests/measurement-bundle.test.ts) replace a job field,
a read receipt field, an axis field or a project ROI reference and
recompute the outer digests. The verifier refuses each without printing
the private identifier. These messages do not remove measurement values
from successful output or mismatch reports. Treat those as sensitive.

### Keeping the stack bound to its source

On `615775f5`, changing a dataset object after launch could switch a
uint16 export to an int16 reader without changing its declared type.
The first value changed from 100 to 1,100. A separate test sink
changed the first byte of the receipt or one of three metadata files
before storing it. All four damaged stacks passed readback because
the sink had also changed the expected bytes. The
[writer tests](../tests/ome-zarr-write.test.ts) now require the original
reader and an independent metadata check. The chunk digests already
had separate storage. In [all three browsers](../browser-tests/ome-zarr-writer.pw.ts),
a late abort from an earlier in-memory session used to remove a new
checkpoint. It now leaves both the checkpoint and the published output
alone.

Five alternating pairs of `project-wide` conversion workers on the
[Leica benchmark](../benchmark/scientific/run-ome-zarr-stack.ts)
produced identical 33-file trees for all cold and warm runs. Python
Zarr and the original Leica data agreed for all 7,340,032 samples
in one new tree. The writer still requested 15,400,269 source bytes in
912 calls. Median cold / warm times including open went from
378.71 / 381.89 to 379.61 / 394.05 ms (2.63 / 2.54 stacks per second
after the change). Highest RSS went from 110.12 / 120.83 to
107.26 / 121.32 MiB. The extra metadata copy is for correctness.

### Native words and calibrated positions

The [preflight tests](../tests/ome-zarr-preflight.test.ts) reproduce
three errors on `57a5b59a`. A signed color produced an invalid
[NGFF 0.4](https://ngff.openmicroscopy.org/0.4/) display string.
At an origin of 2⁵³, a step of 1.5 repeated an interior position even
though both endpoint checks passed. Reversing a descending Z axis
with a step of −2⁵⁴ could lose an origin of 0.125. Strict preflight now
refuses all three. Report mode still refuses repeated positions.
For the other two, it explains the change and keeps the original fields
in the sidecar. A step of 2 at the same large origin stays usable.

A local seed of 71,998,113 covered 16,384 linear grids of 2 to 65
samples across binary64 exponents. NumPy and the writer agreed on
10,246 exact grids, 1,805 inexact reversals and 4,333 refusals.
Ordinary positive grids use a constant-time spacing check. Near the
precision limit, a 33,554,432-position X axis took 35.4 ms in one
preflight. Wider axes failed the chunk limit before that traversal.

To check every bit without downloading an instrument file, use
[the generator](../scripts/generate-ome-zarr-native.ts) and corpus
`7716d17` with the pinned Python environment. The generator requires
a new directory.

```sh
out=$(mktemp -d)
node scripts/generate-ome-zarr-native.ts "$out/native"
corpus=../PureJsImage-corpus
for kind in uint16 float32
do
  "$corpus/.cache/oracles/bin/python" -B "$corpus/oracles/verify_ome_export.py" "$out/native/$kind" --native "$kind"
done
```

The [two inputs](../tests/helpers/ome-zarr-native.ts) rotate 12 words
across six little-endian planes. Both the library and Zarr Python
recovered all 144 samples in big-endian order after Z reversal. This
includes infinities, subnormals, different NaN payloads and both zero
signs. The independent check covered 48 padded chunks, 12 rectangle
reads, the original markers (65,535 and negative zero), original
colors, white display fallbacks and the two physical transforms.
Both attribute documents passed the pinned schema separately. The
writer entry measured 48,405 minified bytes within its 52,000-byte
ceiling at this step.

### Checking a checkpoint before repairs

The [directory tests](../tests/ome-zarr-write.test.ts) reproduced
an earlier missing chunk being filled before a later conflict was
found. They also caught an append to a replacement file with the
same three-byte prefix. Resume now compares stored bytes with each
tile during the identification pass. It also checks the metadata
and any temporary group prefix before the first repair. Node tracks
existing file and directory identities, rechecks each short prefix
on the append handle and creates missing paths exclusively. The
[portable test](../browser-tests/ome-zarr-writer.pw.ts) left a
conflicting checkpoint unchanged in all three browsers. Keep one
writer per directory. See the [restart procedure](ome-zarr-stack.md).

Stopping a Project007 export after 12 of 112 writes left no group
marker. A separate process reused 12 tiles, wrote 100 and matched
all 117 files of the fresh export. For a second case, copy a clean
256 × 256 export without `.zgroup` or `0/0/0/0/0` and keep the
first 53,211 bytes of `0/3/6/1/1`. Resume reused 110, filled one
gap and repaired one prefix. Both results passed the pinned image
schema and the Python check at corpus `7716d17`, each covering
7,340,032 samples, 112 chunks and six rectangle reads.

Five alternating pairs used the Project007 conversion worker with
`mode: 'resume'` on fresh copies of the second case. Each process
resumed one cold and one warm directory. All 20 directories matched
the fresh output, with 114 source tile reads, 29,200 source calls
and 8,191,309 requested bytes each. Against `ac1a68e8`, median
open plus resume went from 1,745 to 1,736 ms cold and 1,724 to
1,702 ms warm. Peak process RSS went from 112.81 to 112.15 MiB
cold and 117.32 to 118.18 MiB warm. These differences are small.
The writer entry grew 183 bytes to 48,588 minified.

### Preserving spectral precision

The [spectral window cases](../tests/scientific-spectral-windows.test.ts)
now include a single negative zero. An integral at that center keeps
the sign, just like the original integration API. Sums and means start
from positive zero as before. The same tests replace the plane method
and the direct numeric method after planning. A prepared operation
now uses the methods it selected at the start. The caller must keep
the underlying data stable during execution.

One synthetic reader advertised float32 but supplied the float64
value 16,777,217. Retaining the samples changed the result by one.
The [numeric adapter](../tests/scientific-numeric-tile.test.ts)
now rejects a conflicting sample type or component count and releases
the block before conversion. The wider run passed 2,493 tests with
one skip, including the 1,024 layout seeds. All 15 browser cases
passed. This step added 441 minified bytes to the scientific entry
and 210 to the Geo entry. Root and default browser sizes held steady.

The first version slowed down planar ENVI sums. Moving the two
accumulators into one synchronous loop fixed that regression. In
[nine paired runs](../benchmark/optimization-log.md#single-spectral-window-on-planar-envi-data)
against `ea10e6fe`, the window API used 7.58% less time for a
64-channel BIL sum and 25.14% less time for BSQ by median paired
change. All 1,296 measurements matched on values, masks and I/O.

### Disjoint channels in one window

An axis can put neighboring physical wavelengths far apart in the
file. Both spectral APIs now split those reads when a crop is one
point wide along the fast scan axis. Each contiguous interval keeps
adding to the same float64 accumulator in storage order. Wider scans
can still group adjacent spectra. The [WDF tests](../tests/scientific-wdf-reduction.test.ts)
check sums with large opposing values, missing samples and placement
in both scan orders. The [ENVI tests](../tests/envi.test.ts) cover
the three layouts and all seven sample types in both byte orders.

In the [65,536-channel example](../benchmark/optimization-log.md#disjoint-channels-at-one-point),
two 4-byte reads replaced one 262,144-byte read. Two calls took longer
for an in-memory view. On a warm file the median fell from about 83
to 52 µs. The eight dense WDF comparisons retained the byte counts
above and exact output. The scientific entry grew by 272 minified
bytes from `74540dea`. No ceiling changed.

### Contiguous ENVI bands

The initial memory benchmark hid a file regression. On `3c3ffa20` a
72 × 60 BSQ crop across 64 bands could open the same file 3,840 times.
Without an outer session, the caller paid for an open and close per row.
The two spectral APIs now use [one source session](../src/scientific/spectrum-runs.ts)
per native output tile, including on WDF. They release it before yielding.
An existing caller session can keep the handle alive.

BIL stores bands together within a line. Join consecutive selected bands
when a full line fits. BSQ stores lines together within a band. Join rows
within one plane and join adjacent bands only if the complete planes fit.
Keep uncompressed spans at or below the read limit, at most 1 MiB. A
partial line still requests exactly the selected samples. A single BSQ
band never requests another plane.

On dense partial lines, a local reader may buffer four 16 KiB pages
during one tile. These source pages are separate from measurement
buffers. Allow them only with multiple bands, a read limit of at least
16 KiB and rows at most 4 KiB apart. Even with page rounding the range
must fit in four times the selected bytes. A new tile starts fresh so a
same-size replacement cannot reuse the previous file. The
[file tests](../tests/envi.test.ts) also check a smaller limit, a point,
cancellation, invalid samples, odd offsets and gaps. The
[browser test](../browser-tests/scientific-spectral-windows.pw.ts) checks
the same band groups on Blobs in all three engines.

The [Headwall acquisition](#envi-acquisitions) has a single BIL line.
The file benchmark uses the original header locally and counts the binary
data separately. It pins both inputs and checks all 1,600 column sums
against Rasterio and NumPy. After syncing the collection, run

```sh
input=../PureJsImage-corpus/.cache/materialized/scientific/envi/headwall-dark/darkReference
for query in headwall headwall-all
do
  node benchmark/scientific/run-wdf-io.ts "$query" "$input" 7 both 1024
done
```

The full sum went from 978 logical reads to three at the same 3,129,600
bytes. Warm median computation including planning fell from 67.90 to
14.27 ms on file and 63.12 to 27.20 ms over loopback. The latter still
transferred the whole file in 12 ranges. See the
[paired results](../benchmark/optimization-log.md#contiguous-envi-bands)
for timings, memory, local page costs, crossovers and WDF controls.
The core plus scientific entry now measures 271,411 minified bytes
against 300,000. No ceiling changed.

### Replacing an open HDF5 file

A cached chunk could outlive a file replaced at the same path. A new
read from the file failed while a cache hit still returned old data.
The [regression tests](../tests/hdf5-chunk-cache.test.ts) replace a
file with one of the same size and timestamp, remove it between two
blocks, and change its timestamp while reading. They also cover
buffered and instrumented sources. The [Delmic browser test](../browser-tests/scientific-spectral-windows.pw.ts)
changes the source identity after two selections.

For a Node `FileSource`, the decoded cache now checks device, inode,
size and nanosecond modification time before accepting a hit or a
newly decoded block. This costs one asynchronous stat per block.
Wrappers must forward the original identity object for this check to
apply. Other sources remain responsible for reporting identity changes.
A path supplied as metadata alone never causes a filesystem lookup.
These checks cannot detect changes that preserve all four values.

On nine paired file runs, the extra check increased the median repeat
from 3.05 to 4.89 ms on Delmic and 3.89 to 6.09 ms on HSpy with room
for all chunks. The same reads took 10.68 and 17.60 ms with caching
off. All four inputs still needed zero repeat inflations or LZ4 decodes
with a sufficient budget. See [file and range results](../benchmark/optimization-log.md#hdf5-file-replacement).
The Node core entry grew by 162 minified bytes to 28,830. The browser
entry stayed at 125,635 bytes when bundled directly with esbuild.
No ceiling changed.

### Fitting spatial chunks into a result tile

The HSpy control has five rows, seven columns and eleven channels.
Each compressed chunk holds up to three rows by four columns by
four channels. A 24-byte plane limit fits one spatial chunk at
two bytes per sample. A full row leaves room for only three more
columns. Taking just one row per tile caused repeated inflations
when the decoded cache held two chunks.

The [planner](../src/scientific/spectral-windows.ts) now leaves room
for a chunk's height before deciding how many columns to read.
The [tests](../tests/hdf5-chunk-cache.test.ts) cover transposed
selections, disjoint channels and both working and read limits.
There may be more result tiles. The byte limits stay in effect.
The decoded chunk and filter workspace have separate budgets.

Run this after building the package and syncing the collection.

```sh
control=../PureJsImage-corpus/.cache/materialized/scientific/hspy/signal/signal.hspy
node benchmark/scientific/run-hdf5-windows.ts hspy-tiled "$control" 7
PUREJSIMAGE_HSPY_CONTROL="$control" node_modules/.bin/playwright test browser-tests/scientific-spectral-windows.pw.ts
```

The benchmark checks 245 results and masks against the h5py and
NumPy digest for the full control. With a 192-byte cache the file
reader went from 28 inflations to 11 and requested 759 bytes
instead of 1,974. One of twelve chunks is unallocated. The browser test
checks 35 sums in both orientations, including the storage fill of
−23. See [HDF5-005](../benchmark/optimization-log.md#hdf5-spatial-chunk-boundaries)
for the time and memory tradeoff. The core plus scientific entry
grew by 197 minified bytes to 271,779. The core entry stayed at
28,830 bytes. No ceiling changed.

### Replaying the recorded selection

Corpus `d175ac8` checks the spectral plan even when the returned
values and masks are right. The previous runner accepted a test
plan with swapped axes, a shifted crop, the wrong source type and
a different policy for invalid samples. The new tests also change
the fixed depth while keeping a singleton axis. Run
`npm test -- test/spectral-measurements.test.ts` in the corpus.
All 29 focused cases passed with the added checks.

In a separate local test, changing one claim in each copy of a stack
receipt left the array, NGFF metadata and both digests intact. The
previous check accepted 61 of 66 inconsistent receipts. The updated
`oracles/verify_ome_export.py` rejected all 66. It checks the original
calibration, channel identity, output layout, byte counts and field
decisions against the pinned examples. The three
[regular stacks](#independent-stack-verification) and both
[native controls](#native-words-and-calibrated-positions) still passed.
Run `.cache/oracles/bin/python -B oracles/test_regions.py` in the corpus
for regression cases. See its `docs/ORACLES.md` for the five export commands.

## Additional checks

Keep the same original baselines and record new evidence separately.

- [x] **EX.01** Check real spectral data with and without units. Isolate
  disagreements before adding comparisons to the corpus.
- [x] **EX.02** Measure a second chunked HDF5 dialect with a contrasting
  layout and an independent numerical reference.
- [x] **EX.03** Use seeded randomized differential tests across layouts.
- [x] **EX.04** Repeat range requests with realistic cache pressure.
  Report calls, transfer, cache behavior and correctness separately.
- [x] **EX.05** Prepare six independently scored tasks for a fresh agent.
  Include two refusals, first attempts, time, bytes, human interventions
  and token counts when available.
- [x] **EX.06** Try the fused path on a second real signal domain.
  Compare correctness and cost against the generic traversal.

### ENVI acquisitions

The first ENVI comparisons used generated controls. Corpus `f476d05`
adds two extensionless binaries with their original headers. Sync
`scientific/envi/apple-skin-flesh` and `scientific/envi/headwall-dark`
or use the updated `verified-measurements` collection. Both pairs passed
replay from an empty cache. Rasterio and NumPy agreed on all 2,056,320
native samples. The base reported a missing window API in each case.
The branch matched all seven new selections exactly.

* The [apple scan](https://doi.org/10.5281/zenodo.20719557) contains
  120 irregularly spaced coordinates. The record gives nm. The header
  omits the unit. A 500 to 550 nm selection failed with the expected
  calibration error. Band zero retained −0.0005483059212565422 at
  (51, 19) and the last native block was readable.
* The [Headwall dark reference](https://github.com/danforthcenter/plantcv/blob/76b9ecd4c8062b16e2e0ced253ec613bb22ed210/tests/testdata/darkReference.hdr)
  spans 978 wavelengths on a single detector line. At column 1446 the
  corrected denominator was `84 − 6 × 14 = 0`. Only the ratio was
  invalid. The last three positions summed to 13,901, 15,345 and
  14,368 across all channels. This is a sensor baseline.

Two other candidate headers omitted [required byte order](https://www.nv5geospatialsoftware.com/docs/enviheaderfiles.html).
They were excluded. No reader default or input validation changed.
The four new files add 5,106,087 external bytes and zero vendored
bytes. The 28 focused cases replayed independently against 102 unique
inputs. See `oracles/measurements.py`, `docs/ORACLES.md` and
`test/spectral-measurements.test.ts` in the companion checkout.

### EIGER frame reuse

The [reader](../src/scientific/readers/eiger.ts) lists the segments
in an NXmx master. Select the first segment with
`createEigerReader({ segment: 1 })` and open `data_000001`. The
corpus recipe in `oracles/hdf5_windows.py` uses h5py 3.16.0 with
hdf5plugin 7.1.0. This acquisition lists 900 external links. The corpus
supplies the master and one numbered file. Its frames are numbered
1 to 50. Each 1 × 3269 × 3110 chunk contains one uint16 frame with
Bitshuffle and LZ4. Both axes have a nominal 75 µm pitch. A 5 × 3 crop
needs a 20,333,180-byte decode.

Replay the five crops in corpus `54f2a7c` against both checkouts.
The first 15 counts reproduce the published frame 49 reference. The
second crop overlaps the first. Two more select frame 0, including a
detector gap. Keep the stored 65535 counts. The last crop reaches the
lower right corner of frame 49. Frame indices here start at zero.
The base and branch match all 87 counts and the four additional axis
checks. The original reference covers only the first crop.

```sh
data=../PureJsImage-corpus/.cache/materialized/scientific
master=$data/eiger/200hz-0-1dpf-1-master-h5/200Hz_0.1dpf_1_master.h5
node benchmark/scientific/run-hdf5-windows.ts eiger "$master" 9 65536 262144
```

The [runner](../benchmark/scientific/run-hdf5-windows.ts) checks
both file hashes and the independent digest of the five crops on
each execution. It tracks completed `hdf5-lz4` operations separately
from Deflate and HTTP page hits. Frame 0 occupies 2,222,706 encoded
bytes and frame 49 occupies 2,217,989. The cold read includes a
4,096-byte index page. The master is read only during open. Each HTTP
source has a separate 256 KiB page cache with 64 KiB pages.

In nine isolated clients per configuration, the first five crops and
their repeat gave these medians. Each execution checked all 87 values.
The 54 clients made 108 passes. Opening the two files cost 57 logical
reads of 191,463 bytes. HTTP used 31 requests and transferred 1,825,720
bytes during open, including the probes. The table excludes open.

| Retained frames | LZ4 decodes | Frame hits | Evictions | HTTP requests | Transfer bytes | File ms | HTTP ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Off | 5 / 5 | 0 / 0 | 0 / 0 | 175 / 175 | 11,367,028 / 11,367,028 | 410.68 / 386.63 | 511.54 / 473.53 |
| 1 | 3 / 2 | 2 / 3 | 2 / 2 | 105 / 70 | 6,813,432 / 4,553,596 | 257.58 / 162.20 | 327.77 / 195.76 |
| 2 | 2 / 0 | 3 / 5 | 0 / 0 | 70 / 0 | 4,553,596 / 0 | 172.71 / 1.01 | 222.67 / 0.93 |

With room for one frame the first two queries share a decode, and
the next two share another. Returning to frame 49 forces eviction.
At 40,666,360 bytes both frames fit. The second pass needs no reads.
This saves time but keeps two complete frames live. Median HTTP
process peak through the first pass rose from 161.44 to 174.93 MiB.
See [memory and variation](../benchmark/optimization-log.md#reusing-a-detector-frame).
Retention stays off unless the caller requests it.

The [two-file tests](../tests/scientific-eiger.test.ts) use matching
object addresses, chunk coordinates and file lengths. They exercise
eviction across companions, identity changes, cancellation after
decompression and concurrent retries. The [browser test](../browser-tests/scientific-spectral-windows.pw.ts)
checks both local frame zeros, two hits and zero retained bytes after
close in Chromium, Firefox and WebKit. This option adds 1,809 minified
bytes to the separate EIGER entry and 320 to all scientific readers.
The root and browser entries do not import it.

### Seeded layout comparisons

The [differential test](../tests/scientific-spectral-layouts.test.ts)
builds a logical cube before writing WDF in both fast-axis orders and
ENVI in BIP, BIL and BSQ order. It disables direct spectrum access in
three more runs. Each reader must match a separate scalar calculation.
The test checks contributing indices and centers, unmodified samples
when requested, product values, masks, rectangle coverage, non-overlap
and read limits. A native interval read or a BSQ or BIL query must read
exactly the selected input bytes. A batched interleaved run may include
gaps up to the size of one scan of the selected pixels.

The fast suite runs 24 consecutive seeds from `0x57df00`. This command
replays 1,024 seeds. Filter by the decimal seed in a test name to
reproduce a failure.

```sh
PUREJSIMAGE_SPECTRAL_EXHAUSTIVE=1 npm test -- tests/scientific-spectral-layouts.test.ts
```

All 8,192 executions passed. Per layout the checks covered 8,539 pixels
and 65,079 products, including 5,434 invalid outputs. There were 512
reversed calibrations, 256 four-byte read limits and 93 unions with a
gap. Both endian orders, unaligned data, NaN, infinity and zero
denominators were included. These generated cases check execution
paths. They add no instrument or catalog evidence.

### Repeated remote measurements

Use the [range benchmark](../benchmark/scientific/run-remote-windows.ts)
after syncing the two WDF files in the corpus collection. The last
arguments set trial count and milliseconds of delay per HTTP response.
Use 1 and 0 for a quick check. In the corpus, the independent script
`oracles/remote_windows.py` in `3b67512` recomputes the expected digests
from the stage coordinates and original spectra.

```sh
wdf=../PureJsImage-corpus/.cache/materialized/scientific/wdf
node benchmark/scientific/run-remote-windows.ts streamline "$wdf/renishaw-renishaw-test-streamline-wdf/renishaw_test_streamline.wdf" 5 25
node benchmark/scientific/run-remote-windows.ts wood "$wdf/wood-delignified-se-acetylated/Delignified_SE-acetylated_map.wdf" 5 25
```

Keep the document open for six queries. Start at (2, 3) with a
16 × 19 crop. Repeat it, move to (11, 12), jump to the bottom right,
sample the point (4, 5) and revisit the first crop. The [comparison](../benchmark/scientific/window-comparison.ts)
uses the same two sum windows, two background means, two corrected
peaks and ratio in both implementations. The peak windows contain five
and seven channels. The backgrounds contain three and four. Both
implementations read exactly 76 sample bytes at the isolated point.

StreamLine requested 9,083,916 logical bytes in 324 calls for separate
operations and 2,349,516 in 84 calls for fused operations. On wood the
same comparison was 23,149,296 bytes and 384 calls against 6,028,396
bytes and 99 calls. These counts exclude open. Each session returns
1,521 pixels with seven values and masks per pixel.

Use the following medians to distinguish the cost of network requests
from the number of logical reads. The HTTP totals include open and the
one-byte range probe. Query times sum the six measurements after open.
Each pair shows separate then fused. The server waits 25 ms before each
response on loopback. There is no bandwidth limit or external service.

| Input | Page KiB | Cache MiB | Requests | Transfer bytes | Query ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| StreamLine | 256 | 1 | 116 / 29 | 29,904,274 / 7,097,746 | 3239.8 / 761.6 |
| StreamLine | 256 | 4 | 16 / 16 | 3,689,874 / 3,689,874 | 389.3 / 348.3 |
| StreamLine | 256 | 16 | 16 / 16 | 3,689,874 / 3,689,874 | 376.7 / 402.1 |
| StreamLine | 64 | 1 | 382 / 94 | 24,923,538 / 6,049,170 | 10547.2 / 2527.7 |
| StreamLine | 64–256 | 1 | 121 / 34 | 30,297,490 / 7,490,962 | 3279.9 / 816.7 |
| Wood | 256 | 1 | 493 / 130 | 128,974,849 / 33,816,577 | 13567.6 / 3441.9 |
| Wood | 256 | 4 | 480 / 117 | 125,566,977 / 30,408,705 | 13566.6 / 3249.7 |
| Wood | 256 | 16 | 66 / 66 | 17,039,361 / 17,039,361 | 1776.0 / 1760.7 |
| Wood | 64 | 1 | 744 / 201 | 48,693,249 / 13,107,201 | 20439.7 / 5295.1 |
| Wood | 64–256 | 1 | 499 / 136 | 128,909,313 / 33,751,041 | 13767.7 / 3552.6 |

All 600 queries matched the independent output digests, including
validity bytes. Request counts and transfer bytes matched the range
server in all 100 sessions. At 1 MiB with 256 KiB pages, the six
wood queries used 100, 100, 95, 90, 1 and 99 requests separately.
Fusing the windows lowered those counts to 25, 25, 24, 23, 1 and
24. Opening took eight requests in both cases. The fused client
still transferred 33,816,577 bytes for 17,039,360 unique source
bytes. A point can cost one whole page even for 76 logical bytes.

At 16 MiB both clients repeated and revisited the same wood crop
without a request. Both made 25, 0, 12, 22, 0 and 0 requests after
opening. Metadata pages can still be evicted. With StreamLine and
a large cache the fused median was slightly slower. A smaller
fixed page cut transfer volume but increased requests on both
acquisitions. The 64–256 KiB option uses adaptive page growth.
See [time, throughput and memory](../benchmark/optimization-log.md#remote-spectral-windows-under-cache-pressure).

### Offline evaluation tasks

The [operator command](../benchmark/scientific/agent-eval.ts)
stages [six small tasks](../benchmark/scientific/agent-tasks.ts)
from checked-in fixtures. It never starts an agent or sends data.
Use a local build and the sibling corpus at `e5e7dd7` or later with
the pinned Python environment in its `docs/ORACLES.md`.
No corpus downloads are needed for these exercises.

| Task | Required outcome | Independent check |
| --- | --- | --- |
| `raman` | WDF peak ratio and subset | ORGN, DATA, calibrated centers and 42 outputs with masks |
| `eds-a` | Refuse the sparse map | Missing pixel in a row, image and sum spectrum remain |
| `eds-b` | BCF peak ratio and subset | Four packed spectra, including 70,000 counts, and 28 outputs with masks |
| `eds-c` | Refuse physical energy windows | No calibration, all four raw channels remain |
| `ndvi` | Cloud-screened Sentinel-2 NDVI | Rasterio reads 70 band values and 12 classes, then checks 35 outputs with masks |
| `stack` | Calibrated CZYX export | LIF metadata, Zarr Python, 36 native samples, 24 chunks and 19 field decisions |

From the library directory, run the scripted practice test first.
It creates temporary trials, checks the answers and removes each
trial directory. The normal fast suite only needs the staging test.

```sh
npm run build
PUREJSIMAGE_EVAL_CORPUS=../PureJsImage-corpus npm test -- tests/measurement-eval.test.ts
```

For a manual trial choose a new directory and a task. Run the first
command below before handing out the work. Give a fresh candidate
only the printed `work/` directory, a local copy of the built package,
the [measurement guide](measurement-jobs.md), the [stack guide](ome-zarr-stack.md)
and [public examples](../examples/verified-measurements/). Keep the
answers above, grading code, earlier attempts and operator files
outside that workspace. Have the candidate read `TASK.md` and put
the requested artifacts in `answer/`. Stop editing before scoring.

```sh
run=.tmp/measurement-trial
task=raman
node benchmark/scientific/agent-eval.ts start --run "$run" --task "$task"
# After submission, replace 0 with the number of human corrections.
node benchmark/scientific/agent-eval.ts finish --run "$run" --task "$task" --interventions 0
node benchmark/scientific/agent-eval.ts report --run "$run"
```

Use `--corpus DIR` on finish for another checkout. Include `--tokens N`
when the candidate runner reports a count. Missing counts are null.
Use `--practice` on every start for scripted or operator rehearsals.
Keep separate directories for practice and agent runs.

Finish exits 0 for success and 1 for a wrong submission. A grading
error exits 2 and leaves the trial open. The corpus scorer reads
files only. It verifies the original input hashes, saved request,
arrays, masks and verification evidence. It cannot prove which
commands a candidate ran. A refusal needs an inspection, the attempted
request, a planning diagnostic and the remaining usable datasets.

Report divides correct first attempts by submitted tasks and lists
the unsubmitted ones. It records eventual successes separately.
Time runs from staging completion to submission and includes operator
delay. Byte counts cover the prompt, inputs and saved answers. Missing
or uncountable output has a null size. Reported source reads cover
the saved job or inspection only. Stack receipts have no I/O counter.

The [practice test](../tests/measurement-eval.test.ts) rejected six
damaged answers and accepted all six retries. First-attempt accuracy
stayed at 0/6. A mixed trial scored 2/3 with one unassisted success.
The stack with an empty field report failed. These are harness checks.
That rehearsal did not measure agent performance. See the
[54 fresh trials](measurement-agent-trials.md) for the later comparison,
setup, scoring rules and limitations.

### Checking evaluation receipts

An answer can contain the right arrays and a contradictory plan.
During QA.03 the scorer accepted 32 of 39 altered submissions from
the three numeric tasks. For example, it accepted a peak labeled
as a mean and a final identity pass reporting zero bytes.
The file checksums matched the edited files in these trials.

Use corpus `e5e7dd7` or later with the practice test above. Its
Python scorer independently checks the window arithmetic, the
rectangle, the graph and source bindings, the original verification
record and the read and memory totals. The checked-in test includes
a wrong report version, an unrelated rectangle hash and a missing
identity read. All 39 altered submissions failed on replay. The three
unchanged numeric jobs and three jobs with tighter budgets passed.
The latter included a Raman plan that made six reads instead of
three for the same 96 sample bytes.

### Packed spectra on Bruker maps

Use the [three complete acquisitions](#bruker-count-comparisons).
The [benchmark](../benchmark/scientific/run-bcf-windows.ts) accepts
only the pinned files. To regenerate expected digests, run
`.cache/oracles/bin/python -B oracles/bcf_measurements.py` in corpus
`9003598` or later. The reference uses RosettaSciIO 0.16.0 and NumPy
2.5.5. It checks source bytes, row occupancy, the stored spectrum and
the map separately. No extra downloads are needed after collection sync.

```sh
maps=../PureJsImage-corpus/.cache/materialized/scientific/bcf
for input in "$maps"/bruker-{16x16-*,30x30-*,bcf-v2-50x50px-bcf}/*.bcf
do
  for scenario in single pair distant point crop map embed
  do
    for method in generic reader
    do
      node --expose-gc benchmark/scientific/run-bcf-windows.ts "$input" "$method" "$scenario"
    done
  done
done
```

The commands above use Bash or Zsh. The first three tasks select
channel 100, sum 100 and 101, or return 100 and 2,047 separately.
The others compute the four calibrated windows, two corrections and
ratio at the last pixel, on the 3 × 2 rectangle and on the full map.
`embed` also retains the original uint32 samples for all 82 selected
channels. The full maps have 2, 0 and 96 invalid ratios respectively.
The initial generic pass matched the independent products, validity
and requested native samples in all 42 first and repeat executions.
See the [cost measurements](../benchmark/optimization-log.md#packed-bruker-spectra).

The [reader](../src/scientific/formats/bcf-map.ts) unpacks one pixel
at a time for [named windows](../src/scientific/spectral-windows.ts).
It fills a single uint32 interval from the first selected channel to
the last and reuses the buffer. Only the selected bins enter the
arithmetic and optional saved subset. A sum, a mean and an integral
can share the same record. The [regressions](../tests/scientific-bcf-map.test.ts)
cover a shifted origin, overlapping windows, trailing events, an
interval wider than the read limit, a 104-byte working limit and
cancellation between tiles.

The packed reader declines intervals wider than 128 times the number
of selected channels. On 192 selection comparisons, two distant bins
could take longer to unpack together than separately. The reader also
declines if the interval and one output pixel exceed the available
budget. The existing XY plane path remains available to wrapped
datasets without the optional method. The separate single-range APIs
retain their existing behavior.

In nine paired trials per selection all 756 executions matched
the independent references. For a full 30 × 30 ratio the first
calculation fell from 108.10 to 7.86 ms. The six-pixel job still
requires opening the whole member, revalidation and two identity
checks. With those checks in the run, the cold 30 × 30 crop went
from 68.79 to 61.89 ms and the full map from 170.64 to 69.12 ms.
The complete [timing and memory tables](../benchmark/optimization-log.md#packed-bruker-spectra)
include the narrow and sparse cases and the added scratch cost on
a small crop. Peak RSS did not consistently improve.

Three full maps and three crops passed all CLI verification modes.
Corpus `9003598` also compared 301,268 uint32 samples and 25,718
values and masks against the originals at zero tolerance. The
[session checks](../tests/measurement-session.test.ts) reproduce
earlier plane plans without relaxing the budget check. All four
previous BCF jobs, including the small local fixture, reproduced
every saved file byte for byte. A strategy edit alone fails. The
[browser replay](../browser-tests/verified-measurements.pw.ts)
passed 18 checks in Chromium, Firefox and WebKit.

The 152 focused tests, both lane typechecks, browser build,
API checks and packed consumer passed. Core stayed at 28,668
minified bytes. The standalone BCF reader grew by 102 bytes,
the scientific platform by 1,180 and the measurement entry by
1,698. No size ceiling changed.

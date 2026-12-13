# Exact palette search for dithered PNG

This change speeds up color selection in the indexed PNG and APNG encoders.
It applies when quantization needs to reduce the palette and the caller enables
dithering. The default stays off. Palette construction and its three refinement
passes use the original full scan.

## Why it preserves the output

Work in the encoder's existing coordinates. RGB is composited on neutral gray
and the fourth coordinate is alpha. The squared distance is
`D(x,c) = sum(w_i * (x_i - c_i)^2)` with weights `(0.299, 0.587, 0.114, 0.25)`.

Each axis covers [0, 256) with cell widths (32, 16, 32, 64). A cell has
midpoint t and half widths h. Pick a reference center u near t. For any other
center v the squared terms in x cancel, so

```
D(x,v) - D(x,u) = D(t,v) - D(t,u) + 2 sum(w_i (x_i - t_i) (u_i - v_i))
                >= D(t,v) - D(t,u) - 2 sum(w_i h_i |u_i - v_i|).
```

The bound holds on the closed box, including shared faces. Any reference works.
Choosing the nearest center at the midpoint makes pruning more effective.
The search removes v only if the lower bound exceeds 1e-7.

For a conservative rounding estimate, treat the stored binary64 centers and
weights as the inputs. Centers are weighted means of bounded samples.
Coordinate differences are below 257 in magnitude. The sum of the absolute
weighted square terms is below 83,000 per distance, and the width term is
below 21,000. Along each path a rounded subtraction can contribute twice
because it is squared. Even allowing 32 roundings with unit roundoff 2^-53
on the sum of absolute terms for **both** midpoint distances, the width
term and both query distances gives less than 2e-9 absolute error
(`353000 * 32 * 2^-53 / (1 - 32 * 2^-53)`). This absolute bound avoids
assuming good relative accuracy after cancellation. Subnormal terms are
negligible at this scale. The margin covers rounding in the pruning test
and the original query comparisons.

Survivors keep their palette order and use the original arithmetic on the
actual fractional query. Strict improvement preserves the first winner on
ties. The transparent slot stays excluded. Queries outside the box use the
full scan, including any overshoot from diffusion. An empty list also uses
the full scan. By induction, each pixel selects the same index and passes
the same error to the next pixels. All frames share the palette and index.
The row filters and compression receive identical inputs.

## Memory

The first query in each cell builds its list. Candidate indices occupy the
existing 65,536-byte histogram lookup table, which the dither path no longer
needs after palette construction. Each list must fit in full before writing
starts. If the remaining capacity cannot hold every eligible color, new
cells use the full scan. Previously built cells remain valid. An offset
always points to an occupied byte, so it fits in 16 bits. Lengths can reach
256 and also use 16 bits.

The two 4,096-entry Uint16 arrays cost 16,384 bytes together. The temporary
midpoint distances use 8 bytes per palette entry. At most 18,432 additional
typed-array bytes stay live, independent of image dimensions and frame
count. The encoder checks this cost against the remaining maxWorkingBytes
after the usual reservation. The minimum accepted budget stays unchanged.
Exact palettes, zero strength, fewer than 8,192 total pixels or fewer than
32 eligible centers skip the index. There are no per-pixel allocations or
cross-image caches.

## Reproduce

Use Node 24 on Linux and run from the repository root after `npm ci`.
The base is the tested main commit. Its PNG sources match the research
base f3da6f95. The control skips the remaining distance calculation when
green alone rules out a candidate, including tied later entries. This also
applies to its refinement passes. Only the temporary control copy changes.

```sh
set -eu
dir=$(mktemp -d)
mkdir "$dir/base"
git archive 5331995db2e72d8acbd88aca24f90932ff7918a5 src package.json | tar -xC "$dir/base"
cp -r "$dir/base" "$dir/green"
sed -i '/    const error = 0.299/i\    if (0.587 * dg * dg >= best) continue' "$dir/green/src/codecs/png-quantize.ts"
for spec in 6-main 7-matrix 8-large 9-main 10-matrix 11-icon,pixel-art,wpt
do
  rounds=3
  case "$spec" in
    7-*|8-*) rounds=1 ;;
    11-*) rounds=20 ;;
  esac
  ROUNDS=$rounds taskset -c 3 node benchmark/png/dither.ts "$dir/base" "$dir/green" \
    "${spec%%-*}" "${spec#*-}" >"$dir/$spec.jsonl"
done
```

Choose an available CPU for taskset. Runs 10 and 11 used CPU 0 here.
The driver uses Sharp only to read fixtures before timing. It times encoder
creation, all frame and row writes, compression, finish and output collection.
It compares complete files on every iteration, including warmups. Index 0 is
main, 1 is the green control and 2 is this change. Round -1 is the first pass
per configuration. Only the first configuration starts in a fresh process.
Subsequent rounds rotate and reverse the order. Each line records wall time,
process CPU time, process peak RSS so far, pixel count, output bytes and SHA-256.
Use the median of paired `100 * (1 - indexedMs / mainMs)` after warmup.

## Measurements

Node 24.22.3, Linux x64, Xeon Platinum 8573C. These were shared cloud
CPUs. Other checks ran during parts of the experiment. Small differences
are noisy. The table uses six warm pairs per input across two processes,
except the two large gradients which each have one warm pair. Times are
medians in milliseconds. The percentage is computed per pair before
taking the median, so it can differ from the ratio of column medians.

| Input | Main | Green | Index | Time saved | CPU main / index | Index MP/s | PNG bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1009 | 315 | 305 | 95 | 67.9% | 311 / 95 | 2.08 | 168490 |
| 1030 | 277 | 265 | 90 | 68.8% | 276 / 90 | 2.19 | 172211 |
| 1221 | 300 | 300 | 126 | 57.2% | 299 / 125 | 1.56 | 149917 |
| Kodak 03 | 558 | 628 | 247 | 55.0% | 558 / 247 | 1.59 | 170491 |
| Hubble galaxy | 455 | 546 | 238 | 45.5% | 449 / 237 | 1.39 | 189710 |
| Hubble nebula | 504 | 525 | 218 | 58.6% | 498 / 213 | 1.59 | 182900 |
| Screenshot header | 270 | 232 | 130 | 52.2% | 269 / 124 | 1.53 | 47834 |
| Whole slide viewer | 1740 | 1769 | 510 | 69.7% | 1727 / 492 | 2.38 | 650492 |
| Tux with alpha | 288 | 259 | 176 | 38.4% | 280 / 176 | 0.87 | 29314 |
| Gradient 1024² | 1478 | 1306 | 460 | 70.9% | 1469 / 459 | 2.30 | 264222 |
| Gradient 2048² | 6038 | 4931 | 2226 | 63.1% | 5917 / 2168 | 1.88 | 967023 |
| Gradient 2560 × 2400 | 16244 | 6662 | 2923 | 82.0% | 12699 / 2927 | 2.10 | 1385408 |
| Texture | 234 | 221 | 55 | 76.6% | 230 / 55 | 2.69 | 148944 |
| Noise | 569 | 559 | 281 | 49.8% | 500 / 238 | 0.54 | 148961 |
| Alpha ramp | 410 | 403 | 315 | 25.0% | 358 / 273 | 0.47 | 42187 |
| Four-frame APNG | 1574 | 1502 | 851 | 43.7% | 1426 / 815 | 0.69 | 153464 |

Across the first six rows, median paired wall time fell 56.8% and CPU time
fell 57.0%. Green alone took 3.7% longer. Across just the first three
photos, wall time fell 67.7%. In Chromium 156, five warmed runs per photo
using the browser runtime gave median times of 308 to 145, 395 to 164
and 306 to 126 ms respectively. Firefox 157 gave 399 to 203, 420 to 278
and 400 to 239 ms. The paired savings across these three inputs were
53.5% for Chromium and 39.3% for Firefox. Bytes matched within each runtime.

All 795 triples from the commands above matched, including first passes.
The matrix covers 1009, the alpha ramp and the icon at every power of two
from 2 through 256 and strengths 0, 0.25, 0.5 and 1. The 64, 128 and 256
color dithered groups saved 30%, 39% and 56% respectively. The 32-color
group was mixed and 15% slower overall in this short sweep. Smaller
palettes, zero dithering and exact inputs bypass the index. Short timings
varied even on those paths. A separate 30-round repeat on 5034, 5052,
icon, pixel art and WPT gave paired changes ranging from 6.3% slower to
10.3% faster. Treat the large-image timings as individual observations.

I repeated the 32-color measurements without competing builds. At full
dither, two processes with 12 warm rounds each showed paired savings of
6.1% for 1009 and 10.4% for the alpha ramp. The icon bypassed the index.
The mixed timings near the cutoff warrant more measurements on other
machines. A separate three-round run on the six photos saved 61.3%.

```sh
for run in 13 14
do
  ROUNDS=12 taskset -c 3 node benchmark/png/dither.ts "$dir/base" "$dir/green" "$run" threshold >"$dir/$run.jsonl"
done
taskset -c 3 node benchmark/png/dither.ts "$dir/base" "$dir/green" 15 1009,1030,1221,kodak,galaxy,nebula >"$dir/15.jsonl"
```

### Setup cost and footprint

A separate instrumented run captured the actual queries and replayed them
in order against a populated index and a full scan. The following medians
are from three warm repetitions. Build time sums lazy cell construction.
Candidate statistics count each populated cell once. Timings include probe
overhead and should not be added to the end-to-end measurements.

| Input | Palette ms | Build ms | Cells | Mean / max candidates | Replay full / indexed ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1009 | 27.4 | 5.6 | 389 | 22.9 / 69 | 196 / 74 |
| 1030 | 19.6 | 1.8 | 265 | 26.5 / 72 | 409 / 144 |
| 1221 | 17.6 | 2.0 | 351 | 23.9 / 58 | 365 / 96 |
| Tux | 101.6 | 1.6 | 268 | 22.8 / 73 | 181 / 80 |
| Noise | 210.5 | 23.2 | 1024 | 5.8 / 12 | 290 / 52 |
| Alpha ramp | 87.7 | 1.0 | 211 | 11.8 / 29 | 358 / 314 |
| APNG | 54.7 | 41.1 | 927 | 7.5 / 22 | 1346 / 857 |

On the alpha ramp, 118,055 of 146,415 nontransparent queries fell outside
the grid. The full scan limits the gain there. The index still helps on
partially transparent images, so the fourth coordinate is included.

For separate peak RSS samples, pass the same source directory in all
three positions, e.g. `ROUNDS=1 node benchmark/png/dither.ts . . 1 1009 .`.
Across three fresh processes per implementation the median peak was
109,212 KiB for main and 113,168 KiB for the index. The ranges overlapped
(104,656–116,044 and 105,252–114,124 KiB). RSS includes the runtime,
input loader, garbage collection and outputs. The 18 KiB allocation cap
above measures the additional algorithm storage directly.

The generated Core + PNG bundle grew 1,199 bytes minified, 494 bytes
gzip and 290 bytes Brotli. The unpacked package grew 4,218 bytes. There
are no new runtime dependencies.

### Alternatives and other codecs

* Halving the green resolution, preparing all opaque cells up front,
  adding a second reference, splitting dense cells along green, widening
  alpha cells and removing the single-winner shortcut gave mixed results.
  The fixed grid with lazy lists keeps the setup bounded. A specialized
  RGB loop helped on some photos but left partial alpha on the full scan.
* Packing cannot shrink the already allocated histogram table. The supplied
  packers passed their 5,127-family cross-check. Their extra scratch and
  graph construction give no allocation benefit here.
* Rebuilding an index for every PNG refinement pass helped some high-bin
  inputs. It would change setup costs even for nondithered images, and
  the final pass needs the lookup table for its original purpose.
* GIF uses unweighted RGB, a green-sorted search with a different tie
  order, and a cache shared by lookups within a mapping pass. A trial
  kept the cache and used the sorted search on ties. With dithering,
  median mapping time went from 17.6 to 22.6 ms on 1009, 17.5 to 16.0
  on 1221, 13.9 to 15.3 on the header and 110.1 to 39.7 on noise.
  The mixed results argue against changing GIF mapping or animation.
* WebP lossless uses an exact color map. PNG's exact and nondithered
  paths already use direct mappings. The search found no general
  indexed-color conversion that justifies a shared abstraction.

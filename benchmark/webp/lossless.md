# Adaptive match selection in lossless WebP

At effort 4, the encoder saved 201,040 bytes across the ten original images.
This closes 48% of the gap from `5331995d` to libwebp 1.6.0 on that set.
The six documentation graphics account for most of the gain. On nine separate
inputs, savings fell to 4.19%. Neither set predicts the result for every upload.

## What changes

Use adaptive matching at efforts 4 and 5, including the default of 4. At 6,
also probe the next pixel before taking a copy of 2 to 64 pixels. Only defer
for a longer match, and never inside a run. The run bound determines how
much token storage to allocate. Leave efforts 0 to 3, auxiliary streams,
compressed ALPH and streams below 4,096 transformed pixels on the existing
match rule. Apply the threshold after palette packing.

The [sliding window idea](https://arxiv.org/abs/2610.06530) suggests spending
more on a longer match. Here the budget also depends on what the copy replaces.

* Count symbols in the transformed image as if each pixel were written
  individually. A copy populates the direct-mapped cache with the same colors
  in the same order, so the cache simulation is independent of the parse.
* Estimate each symbol at `log2(total / count)` bits. Green and cache hits
  share the pixel total. Red, blue and alpha use the number of cache misses.
  Give each pixel at least one bit.
* Keep the left and above candidates. Charge a longer hash match
  `11 + floor(log2(distanceCode))` bits using the actual VP8L plane mapping.
  When replacing a copy, deduct `5 + floor(log2(oldDistanceCode))` and count
  only the newly covered pixels. Accept lengths of 32 or more unconditionally.
  These constants are empirical. Final Huffman tables still depend on the parse.
* Reuse histogram storage for prices. Fill a 512-entry ring up to 256 pixels
  ahead when fewer than 32 prices remain. Replay cache inserts across skipped
  regions. At ten cache bits the extra typed arrays occupy 14 KiB per active
  budget, independent of dimensions. No second encode is needed for this rule.

Two further changes reduce the work per search. A longer match must agree
at the first pixel past the current match, and the two highest bits of a
zero-based length or distance identify its prefix directly. Predictor search
can stop costing a mode as soon as a row brings its total up to the best
score. Remaining costs are nonnegative and earlier modes win ties.

## Measurements

Node 24.22.3 on a shared Xeon Platinum 8573C, Linux, one logical CPU per
benchmark process. The input is straight RGBA8, without metadata, acceleration
or near-lossless quantization. Sizes include the entire RIFF file. Native
encoding uses libwebp 1.6.0 with lossless, exact, quality 100 and matching
effort numbers. Effort scales differ across encoders.

Unless stated otherwise, comparisons alternate order, discard one warmup
per image and use the median of three timed iterations per image. Rates divide total megapixels
by the sum of those medians. Encoder timing includes writing and collecting
the output. Decode rates use PureJsImage for every stream. Disk I/O, hashing
and the independent decode are outside the timers. The runner checks every
measured hash against warmup and checks decoded RGBA against the input.
Concurrent workloads and JIT warmup make times directional.

### Reproducing the experiment

The supplied research patches match the original WebP sources on `5331995d`.
The ten original holdouts total 8.94 MP. The first four rows are from a
separate encode-only run of the lab. The research variants apply to all
streams, including auxiliary images.

| Effort 4 | Bytes | Saved | Median saving | Smaller / same / larger | Encode time |
| --- | ---: | ---: | ---: | ---: | ---: |
| Baseline | 2,720,304 | 0% | 0% | 0 / 10 / 0 | 6.82 s |
| Fixed distance limits | 2,542,410 | 6.54% | 6.79% | 9 / 0 / 1 | 7.07 s |
| Adaptive | 2,517,102 | 7.47% | 6.93% | 10 / 0 / 0 | 7.76 s |
| Adaptive with lookahead | 2,504,520 | 7.93% | 7.67% | 10 / 0 / 0 | 7.74 s |
| Native reference | 2,302,624 | 15.35% | 15.06% | 10 / 0 / 0 | See below |

Fixed limits enlarged the plot by 8.05% and the development code screenshot
by 29.83%. The adaptive prototype took 13.9% longer here, above the 10% goal.
Lookahead saved another 0.46 percentage points but can increase the work per
token and grew the code screenshot by 14 bytes. Keep it at maximum effort.
At effort 6 the integrated encoder produced 2,500,838 bytes against 2,714,350
at the same effort on the original set.

### Production results

Across both sets, 18 of 19 files shrank and one was unchanged. Combined
size fell 5.47% from 6,789,812 to 6,418,422 bytes. Median saving was 5.42%.
Native encoded the same pixels in 5,977,438 bytes.

| Set and encoder at effort 4 | Bytes | Saved | Median saving | Encode MP/s | Decode MP/s |
| --- | ---: | ---: | ---: | ---: | ---: |
| Original baseline | 2,720,304 | 0% | 0% | 0.92 | 15.11 |
| Original integrated | 2,519,264 | 7.39% | 6.82% | 1.32 | 15.36 |
| Original native | 2,302,624 | 15.35% | 15.06% | 0.83 | 14.63 |
| Independent baseline | 4,069,508 | 0% | 0% | 0.54 | 7.24 |
| Independent integrated | 3,899,158 | 4.19% | 3.41% | 0.66 | 7.98 |
| Independent native | 3,674,814 | 9.70% | 10.12% | 0.52 | 8.77 |

Total encode time dropped 30.2% on the original set and 19.1% on the
independent set. Savings ranged from 0.50% on the plot to 13.55% on the
JPEG XL graphic in the original set. The independent set includes three
resized corpus photos, a transparent logo, a rose, a viewer screenshot, a
header, a galaxy and a thin-line grid. Eight shrank by 0.68% to 8.79%.
The grid tied. Native produced the smallest total but grew one file by 15.77%.

A longer encode-only check on the original ten used seven timed iterations
after warmup. The baseline took 9.23 s, the baseline with only predictor
pruning took 7.15 s and the full change took 7.54 s. This puts the full
change 18.3% ahead of the baseline, with a 5.4% cost relative to predictor
pruning alone. The JPEG XL graphic took 10.4% longer than baseline, the
plot 9.0% longer and the China photo 7.3% longer. The other seven improved.

The final encoder passed exact RGBA comparisons with PureJsImage and
Pillow using libwebp on all 59 lab inputs at effort 4 and the original ten
at effort 6. The boundary suite includes 16,384 × 1. Sharp rejects a
16,384-pixel side, so separate Pillow checks also covered both 1 × 16,384
and 16,384 × 1 at maximum effort.

### Effort sweep

The eight-image set includes a photo, a resized screenshot, Tux, a gradient,
packed indices, hidden RGB, noise and a 7 × 5 image. Sizes are complete bytes.
The research controls apply at all efforts for comparison.

| Effort | Baseline | Fixed | Adaptive | With lookahead | Integrated | Native |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 0 | 573,316 | 572,332 | 569,616 | 569,338 | 573,316 | 544,960 |
| 1 | 573,312 | 572,280 | 569,570 | 569,240 | 573,312 | 509,070 |
| 2 | 545,876 | 535,054 | 534,274 | 533,528 | 545,876 | 506,888 |
| 3 | 545,752 | 534,892 | 534,112 | 533,366 | 545,752 | 503,698 |
| 4 | 544,996 | 534,112 | 533,162 | 532,408 | 533,408 | 502,308 |
| 5 | 544,996 | 534,112 | 533,162 | 532,408 | 533,408 | 498,370 |
| 6 | 544,536 | 533,150 | 532,272 | 531,524 | 531,944 | 494,658 |

All 32 integrated files at efforts 0 through 3 matched baseline hashes.
At each higher effort four shrank and four tied. At effort 4 savings were
2.13% overall and 1.31% at the median. Encode time rose 0.45% and decode
time rose 3.27%. Short timings varied widely. Even identical effort 2
streams differed by 27% in measured decode time. Efforts 4 and 5 produced
identical files but the measured decode penalty reached 35% at effort 5.

### Large input and memory

The full 4,000 × 3,000 tundra photo is a separate size and memory check.
Each encoder ran twice in fresh processes in reverse order on the second
pass. Each process discarded one warmup. Rates use the median of the four
remaining measurements. Memory is the range of process peaks.

| Effort 4 | Bytes | Encode MP/s | Decode MP/s | Peak RSS MiB |
| --- | ---: | ---: | ---: | ---: |
| Baseline | 15,454,094 | 0.30 | 6.39 | 539–548 |
| Integrated | 14,706,638 | 0.38 | 6.04 | 549–551 |
| Native | 13,970,350 | 0.69 | 6.20 | 847–1,046 |

This photo saved 4.84%. Decoding took 5.75% longer. Process peaks include
the input, independent verification, output and both decoders. They cannot
resolve a 14 KiB allocation or separate garbage collection effects.

The generated Core + WebP bundle went from 243,634 to 244,780 minified
bytes (+1,146), 87,853 to 88,372 gzip bytes (+519) and 73,776 to 74,306
Brotli bytes (+530). The initial core chunk was unchanged.

The pinned 1,200 × 480 logo shrank from 2,188 to 1,918 bytes. The odd RGBA
test grew from 1,846 to 1,860 bytes (+0.76%). A short copy decision can
change later matches and Huffman trees. There is no guarantee against growth.

A separate seeded differential check covered 64 generated images with
varying widths, palette sizes, transparency and repeated spans. Both
decoders reproduced the input pixels on all 448 encodes at efforts 0 to 6. At effort 4, 26
files shrank, 24 tied and 14 grew. The largest relative increase was 0.15%
and the largest absolute increase was 60 bytes. At effort 6 the worst
relative increase was 0.37%.

### Development experiments

The 13 development inputs include text, charts, an interface, photos, maps,
icons, a gradient and 1,037,762 encoded bytes of noise. The integrated path
saved 1.56% overall (1,692,678 to 1,666,342), with 12 smaller files and
unchanged noise. Median saving was 3.77%.

| Same inputs at effort 4 | Bytes | Encode time |
| --- | ---: | ---: |
| Adaptive prototype | 1,665,606 | 2.95 s |
| Adaptive with direct prefix calculation | 1,665,606 | 3.02 s |
| Adaptive with candidate pruning | 1,665,606 | 2.93 s |
| Adaptive with both changes | 1,665,606 | 2.81 s |
| Prototype charging length extra bits | 1,665,380 | 3.15 s |
| Prototype restricted to multi-candidate buckets | 1,666,870 | 3.03 s |

The extra length calculation saved only 226 bytes. In a separate four-way
run the baseline took 2.91 s and stopping predictor search early took 2.43 s.
With adaptive matching, the same change reduced 3.04 s to 2.42 s. Each pair
produced identical files. This accounts for much of the speed improvement.
No constants were tuned on the nine new inputs.

## Repeat the comparison

From the project root with Node 24 and the locked development dependencies
installed, create a separate baseline and prepare the repository corpus.

```sh
base=$(mktemp -d)
git archive 5331995d | tar -x -C "$base"
npm run fixtures:prepare -- webp-lossless-tux-386x395 transparent-logo-1200x480 tundra-4000x3000 old-faithful-6000x4000 portrait-2400x3000 webp-lossless-rose-400x301
for set in matrix graphics holdout; do
  node benchmark/webp/lossless.ts "$base" "$set" > "$base/$set.jsonl"
done
for name in base current native native current base; do
  ONLY=$name ROUNDS=2 node benchmark/webp/lossless.ts "$base" large >> "$base/large.jsonl"
done
```

The driver prints summaries on stderr and raw measurements on stdout.
`EFFORTS=4,6` overrides the set defaults. `ONLY` isolates a single encoder
for process peak RSS. Each fresh process includes imports, input preparation,
encoding, verification and decoding. Peak RSS in a mixed run is cumulative.
On Linux, prefix the node command with `taskset -c 2` to pin to CPU 2 if available.

To repeat the prototype controls, extract the supplied `webp-compression-lab.zip`
in a fresh directory outside the checkout. The lab uses Python, Pillow with
WebP, scikit-learn and DejaVu Sans and Sans Mono. Run the following with
`lab` pointing to the extracted directory and `base` as above.

```sh
(
  cd "$lab"
  python3 build.py "$base"
  python3 fixtures.py "$base"
  python3 holdout.py "$base"
  python3 edge.py "$base"
  for set in holdout index edges; do
    SET=$set RUNS=4 node bench.mjs base window combo fixed > "$set.json"
  done
  python3 verify.py holdout.json index.json edges.json
  python3 reference.py > native.json
)
node benchmark/webp/lossless.ts "$lab" original > "$lab/original.jsonl"
node benchmark/webp/lossless.ts "$lab" matrix "$lab/src/codecs/fixed.ts" "$lab/src/codecs/window.ts" "$lab/src/codecs/combo.ts" > "$lab/matrix.jsonl"
```

The original set adds the two scikit-learn photos to `graphics`. Generate
the development code screenshot from the baseline because it renders lines
from the encoder. Compare the generated pixel hashes in `samples` with the
lab's recorded manifests.

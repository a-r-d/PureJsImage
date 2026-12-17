# PNG and JPEG decode measurements

[Raw timings and SHA-256 hashes](data) · [Commands and inputs](reproduce.md) · [Measurement code](run.ts) · [Figure source](figures.ts)

Compare [718e5b98](https://github.com/PureJsImage/PureJsImage/commit/718e5b98d37abd3050246a9d3c5333a2a22bf05d) with [c14ef7ad](https://github.com/PureJsImage/PureJsImage/commit/c14ef7ad9038e0343495ab663ee0533839999d3c). Each checkout registers the same two pure JavaScript codecs. The timer starts before `await library.open(buffer)` and stops after `await image.toRaw()`. It includes lazy module loads on first use, color conversion, the normal Node PNG inflater and materializing the output. Registration, file I/O and hashing are outside the timer. Each iteration checks layout and raw SHA-256.

![Public API times and speedup by group](decode.svg)

## Reading the numbers

The host was a shared Linux x86-64 VM with a Xeon Platinum 8573C, five visible CPUs and a four-CPU quota. Node 24.22.3 used V8 13.6.233.17-node.63 and zlib 1.3.2.1-motley-285e94b. We pinned the mixed process to CPU 0 and the separate processes to CPU 2. Builds, tests and other measurements shared the machine. Wall times include scheduling delays. Small differences deserve caution. Browser tests checked correctness only.

Each file has three warmups and eight measurements per implementation. The first implementation alternates on each round. A fresh process reverses the input order and starting implementation. The CSVs contain the samples, median and unscaled median absolute deviation (MAD) in milliseconds. Each table cell sums the file medians and averages the two process totals. Speedup divides the before time by the after time. Throughput divides the number of output pixels by group time. Source reuse precludes a meaningful pooled speedup. The four [#79 charts](../decompression) share a distinctive layout and are shown separately.

The four charts were 2.38× faster in the mixed processes and 2.15× faster on their own. RGB PNGs went from 2.18× mixed to 1.51× in isolation. All 138 inputs matched across both orders. The median per-file relative MAD across both revisions and orders was 15.5%. Read small differences as uncertain.

| Group | Files | Before ms | After ms | Speedup | Forward / reverse × | Before / after MP/s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| PNG · #79 charts | 4 | 1905.24 | 801.34 | 2.38× | 2.57 / 2.12 | 8.6 / 20.3 |
| PNG · 256 colors | 8 | 714.18 | 304.52 | 2.35× | 2.16 / 2.82 | 8.1 / 18.9 |
| PNG · indexed + alpha | 8 | 759.20 | 354.98 | 2.14× | 2.08 / 2.25 | 7.6 / 16.2 |
| PNG · 64 colors | 8 | 462.06 | 225.08 | 2.05× | 1.77 / 2.84 | 11.2 / 23.0 |
| PNG · RGB | 10 | 1621.06 | 742.81 | 2.18× | 1.98 / 2.55 | 3.4 / 7.5 |
| PNG · gray | 8 | 597.14 | 299.76 | 1.99× | 2.19 / 1.64 | 9.7 / 19.2 |
| PNG · varying alpha | 8 | 1192.54 | 775.40 | 1.54× | 1.49 / 1.65 | 4.8 / 7.4 |
| PNG · original RGBA | 2 | 281.27 | 248.98 | 1.13× | 1.19 / 1.04 | 13.1 / 14.8 |
| PNG · added sRGB | 10 | 2288.01 | 1183.56 | 1.93× | 2.12 / 1.64 | 2.4 / 4.7 |
| PNG · web screenshots | 3 | 2771.09 | 2829.71 | 0.98× | 1.03 / 0.93 | 3.9 / 3.9 |
| PNG · icons | 8 | 32.45 | 26.66 | 1.22× | 0.91 / 1.51 | 1.3 / 1.6 |
| JPEG · baseline | 12 | 1947.48 | 1767.03 | 1.10× | 1.11 / 1.10 | 4.8 / 5.2 |
| JPEG · progressive | 8 | 1887.58 | 1761.96 | 1.07× | 1.08 / 1.06 | 3.1 / 3.3 |
| JPEG · 4:4:4 | 8 | 1628.58 | 1558.28 | 1.05× | 1.06 / 1.02 | 3.5 / 3.7 |
| JPEG · added sRGB | 10 | 1848.74 | 1398.13 | 1.32× | 1.35 / 1.25 | 3.0 / 4.0 |
| JPEG · tagged photos | 2 | 409.51 | 313.34 | 1.31× | 1.42 / 1.17 | 1.3 / 1.7 |
| JPEG · other tagged | 2 | 754.61 | 728.54 | 1.04× | 1.05 / 1.00 | 2.7 / 2.8 |
| JPEG · cameras | 3 | 30557.43 | 24822.28 | 1.23× | 1.22 / 1.24 | 1.4 / 1.7 |
| png-dev | 6 | 932.58 | 523.17 | 1.78× | 1.68 / 2.08 | 4.1 / 7.2 |
| jpg-dev | 4 | 567.49 | 533.53 | 1.06× | 1.09 / 0.99 | 5.7 / 6.1 |
| jpg-dark | 1 | 276.48 | 262.05 | 1.06× | 0.95 / 1.19 | 2.8 / 3.0 |
| png-dark | 1 | 335.06 | 168.80 | 1.98× | 2.47 / 1.67 | 2.3 / 4.7 |
| jpg-tiny | 1 | 6.17 | 6.04 | 1.02× | 0.63 / 2.43 | 0.2 / 0.2 |
| png-tiny | 1 | 12.68 | 13.43 | 0.94× | 0.79 / 1.09 | 0.1 / 0.1 |
| jpg-p3 | 1 | 660.79 | 584.73 | 1.13× | 1.10 / 1.16 | 1.2 / 1.3 |
| png-p3 | 1 | 195.17 | 222.66 | 0.88× | 0.75 / 1.09 | 4.0 / 3.5 |

### Single-group runs and sensitivity checks

The first three rows each ran alone in fresh processes. The remaining rows share a separate pair of processes for weaker cases. Two original RGBA PNGs reached only 0.75× in the repeat versus 1.13× in the main run. The three screenshots were close to even in both sets. Two of those are RGBA with an LG monitor profile and mostly Sub rows. The scalar matrix path avoids testing three cutoffs per pixel for ineligible profiles. The single dark, thumbnail and Display P3 files are synthetic stress cases. Their results fluctuate, especially for sub-10 ms decodes.

| Group | Files | Before ms | After ms | Speedup | Forward / reverse × | Before / after MP/s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| png-chart only | 4 | 1818.00 | 844.27 | 2.15× | 2.10 / 2.19 | 9.0 / 19.3 |
| png-rgb only | 10 | 1630.35 | 1077.05 | 1.51× | 1.72 / 1.35 | 3.4 / 5.2 |
| jpg-hold only | 12 | 2065.17 | 1955.13 | 1.06× | 1.04 / 1.07 | 4.5 / 4.7 |
| jpg-444 repeat | 8 | 1487.17 | 1492.92 | 1.00× | 1.02 / 0.96 | 3.9 / 3.9 |
| png-alpha repeat | 8 | 1662.93 | 1210.91 | 1.37× | 1.29 / 1.48 | 3.5 / 4.8 |
| png-rgba repeat | 2 | 223.57 | 297.57 | 0.75× | 0.67 / 1.04 | 16.5 / 12.4 |
| png-web repeat | 3 | 2791.99 | 2767.79 | 1.01× | 1.05 / 0.97 | 3.9 / 3.9 |
| png-icons repeat | 8 | 34.29 | 25.80 | 1.33× | 1.31 / 1.35 | 1.2 / 1.6 |
| jpg-dark repeat | 1 | 266.89 | 247.72 | 1.08× | 1.03 / 1.13 | 2.9 / 3.2 |
| png-dark repeat | 1 | 209.39 | 158.60 | 1.32× | 0.98 / 1.68 | 3.8 / 5.0 |
| jpg-tiny repeat | 1 | 8.55 | 4.84 | 1.77× | 1.90 / 1.72 | 0.1 / 0.2 |
| png-tiny repeat | 1 | 12.08 | 9.21 | 1.31× | 2.76 / 1.01 | 0.1 / 0.1 |
| jpg-p3 repeat | 1 | 621.57 | 623.23 | 1.00× | 1.13 / 0.91 | 1.3 / 1.3 |
| png-p3 repeat | 1 | 217.49 | 159.18 | 1.37× | 1.90 / 0.94 | 3.6 / 4.9 |

## Where the gains come from

![Palette controls against the same baseline](packing.svg)

The palette experiment uses four implementations rotated through all four positions. The only change from `718e5b98` to `df1ae204` is expansion of noninterlaced 8-bit indexed rows. The single-pixel and byte-store controls change the RGB stores in that commit. They use the same packed table and checked tail. The three word stores explicitly use little-endian order. A group with an out-of-range index resumes scalar checking at its first pixel, preserving error order. Small index depths and Adam7 keep their prior paths.

On the charts, packing four lookups into three words saved a further 61.59 ms compared with twelve byte stores. The two grouped methods were close for 256 colors. Byte stores won on the 64-color set. All three controls improved on the original expansion. The absolute times come from a separate run with a different host load.

| Group | Files | Before ms | After ms | Speedup | Forward / reverse × | Before / after MP/s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| #79 charts · single | 4 | 624.67 | 399.24 | 1.56× | 1.66 / 1.47 | 26.1 / 40.8 |
| #79 charts · 12 bytes | 4 | 624.67 | 322.06 | 1.94× | 2.31 / 1.66 | 26.1 / 50.6 |
| #79 charts · 3 words | 4 | 624.67 | 260.47 | 2.40× | 2.47 / 2.32 | 26.1 / 62.6 |
| 256 colors · single | 8 | 354.45 | 195.05 | 1.82× | 1.90 / 1.70 | 16.3 / 29.6 |
| 256 colors · 12 bytes | 8 | 354.45 | 162.73 | 2.18× | 1.88 / 2.86 | 16.3 / 35.4 |
| 256 colors · 3 words | 8 | 354.45 | 161.03 | 2.20× | 1.84 / 3.15 | 16.3 / 35.8 |
| 64 colors · single | 8 | 238.00 | 135.75 | 1.75× | 2.11 / 1.48 | 21.7 / 38.1 |
| 64 colors · 12 bytes | 8 | 238.00 | 129.50 | 1.84× | 1.81 / 1.87 | 21.7 / 40.0 |
| 64 colors · 3 words | 8 | 238.00 | 154.81 | 1.54× | 1.56 / 1.52 | 21.7 / 33.4 |

### Separate decoder controls

[These measurements](data/components.csv) include direct decoder construction and assembly of the decoded blocks. They use independent research variants, one process per format and three warmups with six PNG or eight JPEG repetitions. Compare columns within each table. The figures above use the public API.

| PNG inputs | Files | Base ms | Copy only ms | Copy + Up + Paeth ms |
| --- | ---: | ---: | ---: | ---: |
| RGB and original RGBA | 12 | 829.79 | 644.77 | 509.46 |
| Varying alpha | 8 | 734.00 | 714.54 | 506.76 |
| Grayscale | 8 | 343.22 | 185.12 | 184.79 |

| JPEG inputs | Files | Base ms | Integer only ms | Peel only ms | Both ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Baseline | 12 | 798.75 | 688.84 | 748.25 | 643.10 |
| Progressive | 8 | 900.95 | 880.31 | 886.87 | 839.41 |
| 4:4:4 | 8 | 763.41 | 737.60 | 800.24 | 738.18 |

Peeling the edge pixels helped baseline more than progressive and duplicated the odd-crop logic. The branch keeps the original half-width loop. It shares the integer conversion across YCbCr sampling layouts and factors out the repeated two-dimensional interpolation for less common sampling ratios. Entropy and IDCT are unchanged.

## First use and memory

Median of five [fresh-process observations](data/cold.csv) for each revision and file. These measurements include lazy loads after registration. Retained ArrayBuffer bytes and V8 heap changes compare four forced collections before decoding with four more after dropping the output. Peak RSS covers the process lifetime, including imports and hashing. Heap and RSS reflect allocator and scheduling noise. Each warm CSV reports a cumulative high-water mark shared by all variants in its process.

| First decode | Before / after ms | Peak RSS KiB | Retained ArrayBuffer bytes | Heap delta bytes |
| --- | ---: | ---: | ---: | ---: |
| decode.png, indexed | 993 / 826 | 105,156 / 106,228 | 5,264 / 5,264 | 1,065,544 / 1,083,480 |
| logo.png, RGB with Paeth | 1,000 / 878 | 93,736 / 94,356 | 13,456 / 275,088 | 1,066,792 / 1,097,656 |
| logo-lino.jpg, added sRGB | 1,115 / 1,278 | 99,632 / 104,992 | 9,428 / 9,428 | 1,096,440 / 1,113,912 |

Only the RGB PNG retained the extra 261,632 bytes. The tagged JPEG was 14.6% slower on first use. The first-use timings are too variable to predict startup on other systems.

- The packed palette uses at most 1,024 bytes per decode and a DataView per allocated output block. Releasing a block permits reuse. A retained block gets a fresh successor and view. Two DataViews cover the existing noninterlaced row buffers for Sub and Up. No extra image-sized storage is needed.
- The encoder and decoder share one 511 × 512 byte Paeth table per module instance. Separate worker isolates can each retain 261,632 bytes. Decoding initializes it only on a noninterlaced Paeth row of at least 192 bytes with three or four bytes per pixel. The encoder requests it when its module loads. First calls to `getPaethOffsets()` in seven fresh processes took 0.654, 0.429, 0.414, 48.634, 36.190, 0.445 and 0.415 ms (median 0.445 ms). Two large scheduling outliers illustrate the host noise. Repeated calls returned the same array.
- A decoder-owned RGB matrix transform gets one weak cache entry. At 2,048 pixels or more, a block is sampled every 257 bytes. A sample of 32 or higher allows certification. Blocks that look dark use the scalar loop. Each transform stores three cutoffs on success, or leaves the cache permanently on failure. The threshold of 80 for the last uncertified byte limits work on unlike profiles. These are performance choices. Arbitrary caller-owned tables, unknown encoding tables, nonfinite contributions, deep samples and LUT profiles retain scalar or existing specialized behavior.

[Package metrics](../generated/package-metrics.json) in bytes. All existing ceilings are unchanged.

| Bundle | Before minified | After minified | Change | Gzip change | Brotli change |
| --- | ---: | ---: | ---: | ---: | ---: |
| Initial core | 25,301 | 25,301 | 0 | 0 | 0 |
| Core + PNG | 199,734 | 202,698 | +2,964 | +1,136 | +1,078 |
| Core + JPEG | 225,737 | 226,251 | +514 | +361 | +283 |

## Byte checks

- The tests compare all 16,777,216 Paeth triples modulo 256 and all 16,777,216 YCbCr triples using the production helpers. For centered chroma the largest numerator is below 2³⁰. Given a target floor `k`, the coefficient search constrained each integer numerator `p` to `k·2ˢ ≤ p ≤ (k+1)·2ˢ − 1`. The exhaustive test checks the complete old floating expression, including clipping and Uint8 truncation.
- For each fixed channel byte, bound the other two channels by their actual contribution extrema. Add R, G and B left to right at both bounds. Finite floating addition and the library's sRGB encode table are monotone. If both endpoints return the fixed byte, every intermediate combination does too. Values at or below the last exception still go through the original expression. This preserves the existing byte conversion even with nonmonotone input curves.
- [verify.ts](verify.ts) compared every RGB triple against the old implementation for each of two sRGB profiles. All matched. The original transform changed 326,992 triples for Lino and 145,904 for LittleCMS. Skipping either profile wholesale would lose those changes.
- [Verification hashes](data/verification.txt) cover 32 re-encodes of eight inputs, with and without palette selection at levels 5 and 6. All compressed streams matched byte for byte. 31 whole files matched. The one difference at level 6 with palette selection disabled came from IDAT framing. Repeating the baseline alone on `1009-lino.png` produced 44 files of 130,087 bytes and one of 130,099 bytes. The last 15,161-byte IDAT split into two chunks of 7,171 and 7,990 bytes. All had identical compressed and inflated streams. The verifier checks the full level-5 file and records whole-file equality at level 6 while checking every other chunk and the exact compressed bytes at both levels.
- All 118 lab outputs matched the recorded hashes, including independent Pillow references for 62 untagged PNGs. An external comparison with the lab edge fixtures covered 800 PNG requests, 896 JPEG requests, nine malformed palettes and eight profile-preservation settings. These include widths 1–69, row tails, crops, final blocks, scaled output at denominators 1/2/4/8, sequential and progressive files, restart markers and 4:1:1, 4:4:0, 4:2:0, 4:2:2 and 4:4:4 sampling.

## Related work

[Arm's palette expansion example](https://developer.arm.com/documentation/101964/latest/) covers earlier image-specific work. Isaacs et al., [FastPair](https://arxiv.org/abs/2609.15034) (September 2026), study contiguous GPU writes after dictionary lookups. We found the paper after the first packed prototype. It motivated separating lookup grouping from write width. Lemire's [Base64 work](https://arxiv.org/abs/2610.17406) (October 2026) gives a parallel for handling clean blocks and exceptional data. The PNG code uses ordinary JavaScript word stores. The [PNG specification](https://www.w3.org/TR/png-3/#9Filters) defines the predictors. The [PureJsImage encoder](https://github.com/PureJsImage/PureJsImage/commit/2e8befb0960fe65d1adc9fec05cfa0618495af1d) already used the Paeth offset identity.

Zhang et al., [Certunda](https://arxiv.org/abs/2612.12468) (December 2026), discuss bounding uncertainty and recomputing ambiguous outputs in inference. The ICC observation was independent. Its interval covers other color channels. Park and Nagarakatte, [Fast Trigonometric Functions using the RLIBM Approach](https://arxiv.org/abs/2510.13426) (2025), give context for deriving coefficients from output intervals. The reference here is PureJsImage's prior byte conversion. The performance results are local measurements of this implementation.

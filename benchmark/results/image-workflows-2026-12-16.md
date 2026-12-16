# Image benchmarks on December 16, 2026

PureJsImage in JavaScript finished both Fox AVIF thumbnails faster than
ImageScript 4.4.1. ImageScript finished the full PNG conversion faster.
PureJsImage had lower peak RSS on all five AVIF workflows. The
[separate AVIF study](avif-imagescript-2026-12-16.md) compares cold decode
and encoding at similar file sizes with one thread per library.

## Complete profiles

The four runs used [cb079dea](https://github.com/a-r-d/PureJsImage/commit/cb079dea6340bd3a6719eb26d3ab1c93a48a8af8),
which includes the JPEG graphics encoding fix. All 24 inputs passed their
pinned checks. Each report includes the startup measurements, engine
versions and individual workflow status. Some workflows appear in more
than one profile.

| Profile | Workflows | Passed | Unsupported | Errors or invalid outputs |
| --- | ---: | ---: | ---: | ---: |
| [Web codecs][web] | 21 | 143 | 25 | 0 |
| [Broader comparison][broad] | 14 | 92 | 20 | 0 |
| [GIF][gif] | 7 | 37 | 5 | 0 |
| [Full Jimp profile][full] | 35 | 33 | 2 | 0 |

The host ran Node 26.15.0 on Linux x64 with an AMD EPYC 9V74 and a four-CPU
quota. Each sample ran in a fresh process. Most jobs used three samples with
one warmup per process. The 100 MP downscale and 100-thumbnail batch used
two samples without warmup. The timers exclude file reads, warmup and output
checks. RSS includes the runtime. See the [benchmark guide](../README.md#web-codecs-and-other-image-workflows)
for the full method.

## AVIF with default settings

Median time in milliseconds and median absolute peak RSS in MiB. The
thumbnail jobs write JPEG. PureJsImage and Sharp use Lanczos 3 for resize.
ImageScript uses bilinear and can use worker threads for AVIF. Each
column measures the whole workflow.

| Workflow | PureJsImage | With WASM | ImageScript | Sharp | jSquash |
| --- | ---: | ---: | ---: | ---: | ---: |
| Fox metadata | 0.4 / 94 | 0.4 / 94 | 0.2 / 97 | 0.5 / 101 | Unsupported |
| Fox to full PNG | 424 / 124 | 260 / 114 | 322 / 149 | 88 / 139 | 137 / 143 |
| Fox resize | 226 / 122 | 76 / 111 | 281 / 142 | 55 / 143 | 288 / 177 |
| Fox crop and resize | 189 / 115 | 48 / 105 | 258 / 138 | 50 / 138 | Unsupported |
| 12 MP JPEG to 800 × 600 AVIF | 587 / 121 | 476 / 120 | 2,533 / 406 | 2,170 / 174 | 1,210 / 571 |

### File size and image quality on Tundra

For a separate quality check, each web engine repeated its
`jpeg-to-avif` workflow. Sharp decoded the 800 × 600 outputs. The reference
was the original JPEG resized once with Sharp Lanczos 3. This measures
the combined resize and encode. The quality charts use the same pixels
for every encoder to isolate compression.

| Library | AVIF bytes | RGB PSNR in dB | Luma SSIM | SSIMULACRA2 |
| --- | ---: | ---: | ---: | ---: |
| PureJsImage on main | 98,688 | 30.64 | 0.9494 | 71.94 |
| PureJsImage on PR #93 | 118,405 | 32.88 | 0.9662 | 70.55 |
| ImageScript 4.4.1 | 123,610 | 31.16 | 0.9457 | 68.85 |
| Sharp 0.35.5 | 63,837 | 28.85 | 0.9208 | 60.89 |
| jSquash | 96,234 | 28.23 | 0.9365 | 48.97 |

On this input the PR produced a file 4.2% smaller than ImageScript with
higher scores on all three measures. Compared with main, the file grew
20% and gained 2.24 dB in PSNR. Luma SSIM rose and SSIMULACRA2 fell by
1.39 points. The JavaScript and WASM configurations produced byte-identical
AVIF files on each revision. See the [metric definitions](../README.md#encoder-file-size-and-visual-quality)
and the [single-thread study](avif-imagescript-2026-12-16.md) for other
images and quality settings.

### AVIF compression at matched visual quality

The [full sweep](../../docs-astro/src/data/quality-curves.json) includes
1,545 measurements across JPEG, WebP, AVIF and JPEG XL. Each encoder got
the same pixels. The table shows estimated bytes at SSIMULACRA2 70,
interpolated between tested settings. The logo has a white background.

| Image | PureJsImage | ImageScript | jSquash | Sharp |
| --- | ---: | ---: | ---: | ---: |
| Tundra | 112,460 | 113,804 | 106,448 | 86,718 |
| Fox | 23,232 | 24,081 | 21,612 | 19,037 |
| Kodak 03 | 12,816 | 12,655 | 11,011 | 9,712 |
| Logo | 1,114 | 1,360 | 1,052 | Outside sweep |
| Workbench screenshot | 19,723 | 22,134 | 17,094 | 14,073 |

At 70, PureJsImage needed fewer bytes than ImageScript on four of five
images. jSquash used fewer bytes than PureJsImage on all five. At 90,
PureJsImage stayed slightly ahead of ImageScript on Tundra and Fox. It
needed 55% more bytes on Kodak 03 and 23% more on the screenshot.
The PureJsImage logo sweep did not reach 90.

## Speed checks

The speed gate flagged 30 of 110 web comparisons and 19 of 73 broader
comparisons. It checks for a slowdown above 10% when the previous median
was at least 50 ms. The December 13 baseline used an Intel Core i7-10700,
Node 24.16.0, Jimp 1.7.0 and ImageScript 4.0.0. The December 16 profiles use
Jimp 2.3.1 and ImageScript 4.4.1. The timings across hosts cannot isolate
a code change.

### PR #93 and main on the same host

For each row, five pairs of isolated workers ran on this machine. The order
alternated between [main](https://github.com/a-r-d/PureJsImage/commit/64c240e5a5ec65dfb08494779fc693303bc99cc3)
and the PR. Each worker warmed up once. Both builds used the same benchmark
worker, Node version and inputs. All 80 outputs passed validation. The
[raw trials](public/paired-workflows-2026-12-16.json) include CPU time,
output size and peak RSS.

| Job | Engine | Main ms | PR ms | Main peak MiB | PR peak MiB |
| --- | --- | ---: | ---: | ---: | ---: |
| 24 MP photo pipeline | JavaScript | 1,011 | 1,001 | 126.5 | 125.8 |
| 24 MP photo pipeline | With WASM | 567 | 599 | 121.8 | 122.2 |
| Fox to full PNG | JavaScript | 435 | 404 | 128.7 | 129.2 |
| Fox to full PNG | With WASM | 262 | 263 | 113.5 | 114.0 |
| Fox resize | JavaScript | 256 | 236 | 125.5 | 116.0 |
| Fox crop and resize | JavaScript | 217 | 191 | 125.4 | 116.5 |
| JPEG to AVIF | JavaScript | 564 | 574 | 122.7 | 121.7 |
| JPEG to AVIF | With WASM | 420 | 450 | 121.0 | 119.9 |

The JavaScript crop and resize took 12% less time and about 9 MiB less
memory. Encoding AVIF took 2% longer in JavaScript and 7% longer with
WASM. None of these eight medians exceeded the 10% slowdown threshold.
Small differences can reflect run variation.

### Jimp 1.7.0 and 2.3.1 on the same host

The Jimp comparison used three alternating pairs per job with one warmup
per process. The worker used the lockfile and Jimp adapter from
[24e715a3](https://github.com/a-r-d/PureJsImage/commit/24e715a372caaa71685d8a54ead250a7c51902a0)
for 1.7.0 and the current branch for 2.3.1. All 30 outputs passed the same
checks. Each cell lists 1.7.0 first and 2.3.1 second.

| Workflow | Median ms | Median peak MiB | Output bytes | PSNR in dB |
| --- | ---: | ---: | ---: | ---: |
| 24 MP photo pipeline | 3,929 / 1,641 | 1,136 / 381 | 223,327 / 186,238 | Unscored |
| JPEG to 1,200 pixels | 1,465 / 740 | 521 / 242 | 401,933 / 333,362 | 32.60 / 31.54 |
| JPEG crop and resize | 2,931 / 1,439 | 1,119 / 333 | 63,944 / 55,764 | 37.81 / 37.16 |
| PNG to 1,000 pixels | 933 / 661 | 312 / 404 | 775,919 / 1,177,687 | 76.83 / 57.57 |
| PNG to JPEG | 232 / 166 | 158 / 113 | 30,239 / 15,390 | 43.96 / 40.38 |

Jimp 2.3.1 finished all five workflows faster. On the 24 MP photo it used
58% less time and 66% less memory. The PNG resize needed 30% more peak
memory and produced a 52% larger file. All four scored outputs had lower
PSNR against the exact-area reference.

To repeat the comparisons, build each revision with the same Node version
and use the [web runner](../README.md#web-codecs-and-other-image-workflows)
with `--workflow`, `--runs 1` and one engine per invocation. Alternate which
build runs first. For the measurements here, a local driver called the
runner's `runSample` loop directly, without the separate startup phase.
The PureJsImage comparison selected each build with `PUREJSIMAGE_ENTRY`.

## Earlier measurements

The [partial runs and JPEG encoder checks](image-workflows-partial-2026-12-16.md)
cover the first attempt, when eight downloads were unavailable. The public
charts use the complete runs above.

[web]: 2026-12-16T14-28-28-436Z-purejsimage-purejsimage-wasm-jimp-sharp-sharp-single-thread-image-js-imagescript-jsquash-web-codecs.md
[broad]: 2026-12-16T14-35-58-148Z-purejsimage-purejsimage-wasm-jimp-sharp-sharp-single-thread-image-js-imagescript-jsquash-competitors.md
[gif]: 2026-12-16T14-38-43-985Z-purejsimage-purejsimage-wasm-jimp-sharp-sharp-single-thread-imagescript-gif.md
[full]: 2026-12-16T14-50-03-037Z-jimp-full.md

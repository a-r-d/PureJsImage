# Image benchmarks with the locally available inputs

These measurements cover part of each standard image profile. The [complete December 16 runs](image-workflows-2026-12-16.md) supersede this partial report. The newer comparisons below used the pinned Jimp 2.3.1 and ImageScript 4.4.1 packages, Sharp 0.35.5, image-js 1.7.0 and jSquash.

On the Fox AVIF, PureJsImage in JavaScript was faster than ImageScript for both JPEG thumbnail workflows. ImageScript was faster at reading metadata and writing a full PNG. PureJsImage used less peak RSS on all four. Sharp was fastest on both thumbnail workflows.

## Method

- Measured commit [a07016a2](https://github.com/a-r-d/PureJsImage/commit/a07016a2f9a1da6736c5fdde3483eea61410c0bb) on Linux x64 with Node 26.15.0 and an AMD EPYC 9V74. The December 13 run used Node 24 on an Intel CPU. Comparing library versions across those hosts would mix software and hardware changes.
- The original host policy blocked eight downloads. The progressive JPEG and animated photo also depend on one of those files. The independent startup worker needs Old Faithful and Tundra, so there are no package startup measurements here.
- The run used the fixture verification and measured worker loop in `benchmark/run.ts` with a temporary selection of all workflows whose inputs were available. It omitted the separate startup and package measurement stage. The raw records include all samples, checks, engine options, omitted workflow IDs and source revision. These partial runs are excluded from headline selection.
- Each engine and workflow used three fresh processes with one warmup per process unless the workflow specified otherwise. The 100 MP downscale ran twice without warmup. Timings exclude input reads, warmup, quality scoring and validation. RSS is the median absolute peak in MiB. The dash means the engine could not express the requested workflow.
- Engine defaults differ. PureJsImage and Sharp resize with Lanczos 3. ImageScript and Jimp use bilinear. ImageScript can use multiple threads for AVIF in these workflows. See the [separate single-thread AVIF study](avif-imagescript-2026-12-16.md) for startup and equal-size quality comparisons.
- To reproduce an individual measured row with the full fixture set, run `npm run fixtures:prepare`, `npm run build`, then `node benchmark/run.ts --profile web-codecs --workflow avif-fox-full-png --engines purejsimage,imagescript`. Use the profile, engines and workflow ID in each raw file to select other jobs.

## JPEG encoder follow-up

After the optional WASM encoders adopted the graphics Huffman tables from
main, I repeated all available WASM jobs on [b91816f1](https://github.com/a-r-d/PureJsImage/commit/b91816f11f8d991c3a5b2c833a3a15a9ee496f8f).
All 10 web jobs and seven broader comparisons passed. Only `png-to-jpeg`
changed size. Both runs produced 15,694 bytes, down from 20,129 bytes
(22% smaller), at the same 40.38 dB PSNR. The tables below keep the
original multi-engine runs together.

| Profile | PNG to JPEG median ms | Median peak RSS in MiB |
| --- | ---: | ---: |
| Web codecs | 7.7 | 87.3 |
| Broader comparison | 7.0 | 87.4 |

In a separate encode of the Imazen CMYK logo at quality 80 with 4:2:0,
the scalar and SIMD modules each reduced output from 51,285 to 44,133 bytes.
Both preserved their previous decoded pixels. Each used 512 KiB of linear
memory. Warm median encode time changed from 16.70 to 16.45 ms for scalar
and from 4.00 to 4.05 ms for SIMD. The corresponding peak RSS measurements
were 105.8 to 107.8 MiB and 107.5 to 107.9 MiB. The timings include seven
calls per process after four warmups. Each module ran in a fresh process.

Rerunning the [AVIF comparison](avif-imagescript-2026-12-16.md) reproduced
all 14 quality-72 results exactly. A three-process repeat of import plus
first RGBA8 decode took 267 ms for PureJsImage and 397 ms for ImageScript
on Fox, and 341 ms and 475 ms on Plum. All output hashes matched.

## Web codecs

[Raw measurements](2026-12-16-partial-web-codecs.json) cover 10 of 21 workflows. 66 cases passed and 14 were unsupported. No outputs failed validation.

### Median time in ms

| Workflow | PureJsImage | With WASM | Jimp | Sharp | Sharp 1 thread | image-js | ImageScript | jSquash |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `png-resize-1000` | 236.1 | 210.3 | 620.0 | 270.4 | 278.0 | 848.8 | 404.0 | 629.7 |
| `png-alpha-resize` | 26.6 | 12.6 | 50.4 | 11.5 | 13.2 | 72.7 | 39.0 | 50.5 |
| `png-to-jpeg` | 14.3 | 7.2 | 163.0 | 6.9 | 6.6 | – | 45.3 | – |
| `auto-orient-6` | 109.2 | 38.1 | 417.6 | 31.2 | 33.9 | – | 154.1 | 407.9 |
| `avif-fox-metadata` | 0.5 | 0.4 | – | 0.4 | 0.4 | – | 0.1 | – |
| `avif-fox-full-png` | 402.6 | 253.1 | – | 77.7 | 82.7 | – | 336.0 | 136.9 |
| `avif-fox-resize-jpeg` | 210.5 | 74.5 | – | 47.9 | 48.4 | – | 246.2 | 288.9 |
| `avif-fox-crop-resize-jpeg` | 170.3 | 47.2 | – | 43.8 | 44.4 | – | 246.4 | – |
| `tiff-large-resize-jpeg` | 57.1 | 29.1 | 424.4 | 31.4 | 34.5 | 172.1 | 177.3 | – |
| `stress-100mp-downscale` | 753.9 | 639.8 | 1561.3 | 619.7 | 706.8 | 3123.2 | 973.6 | 8774.5 |

### Median peak RSS in MiB

| Workflow | PureJsImage | With WASM | Jimp | Sharp | Sharp 1 thread | image-js | ImageScript | jSquash |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `png-resize-1000` | 111.6 | 112.4 | 395.8 | 177.0 | 176.1 | 273.4 | 194.6 | 506.0 |
| `png-alpha-resize` | 93.7 | 91.2 | 116.7 | 106.4 | 107.3 | 121.5 | 103.0 | 121.3 |
| `png-to-jpeg` | 86.8 | 87.5 | 106.6 | 101.6 | 104.2 | – | 99.1 | – |
| `auto-orient-6` | 103.0 | 97.8 | 130.2 | 126.1 | 126.4 | – | 126.7 | 165.2 |
| `avif-fox-metadata` | 84.4 | 84.3 | – | 91.2 | 90.1 | – | 88.4 | – |
| `avif-fox-full-png` | 115.6 | 104.0 | – | 129.0 | 129.4 | – | 138.4 | 149.8 |
| `avif-fox-resize-jpeg` | 117.5 | 100.1 | – | 132.3 | 132.2 | – | 129.7 | 174.0 |
| `avif-fox-crop-resize-jpeg` | 114.8 | 95.2 | – | 128.0 | 127.7 | – | 129.2 | – |
| `tiff-large-resize-jpeg` | 123.0 | 124.0 | 255.0 | 180.5 | 181.0 | 214.4 | 198.6 | – |
| `stress-100mp-downscale` | 124.3 | 126.5 | 1027.9 | 190.0 | 189.7 | 1265.9 | 571.4 | 2993.5 |

## Broader comparison

[Raw measurements](2026-12-16-partial-competitors.json) cover 7 of 14 workflows. 49 cases passed and 7 were unsupported. No outputs failed validation.

### Median time in ms

| Workflow | PureJsImage | With WASM | Jimp | Sharp | Sharp 1 thread | image-js | ImageScript | jSquash |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `png-resize-1000` | 248.9 | 198.3 | 581.5 | 276.8 | 269.4 | 808.4 | 426.1 | 605.7 |
| `png-alpha-resize` | 28.8 | 14.1 | 53.3 | 11.5 | 12.0 | 76.1 | 38.5 | 50.5 |
| `png-to-jpeg` | 14.6 | 6.9 | 165.1 | 7.3 | 6.5 | – | 38.7 | – |
| `auto-orient-6` | 103.0 | 38.4 | 411.2 | 32.1 | 34.1 | – | 140.3 | 401.3 |
| `bmp-large-resize-jpeg` | 77.6 | 56.4 | 655.6 | – | – | 212.5 | 175.5 | – |
| `tiff-large-resize-jpeg` | 56.9 | 29.8 | 443.2 | 30.8 | 33.7 | 172.9 | 181.5 | – |
| `stress-100mp-downscale` | 1016.9 | 582.5 | 1607.6 | 643.5 | 879.3 | 2693.7 | 897.7 | 9352.8 |

## GIF

[Raw measurements](2026-12-16-partial-gif.json) cover 2 of 7 workflows. 11 cases passed and 1 was unsupported. No outputs failed validation.

### Median time in ms

| Workflow | PureJsImage | With WASM | Jimp | Sharp | Sharp 1 thread | ImageScript |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `gif-sticker-resize` | 68.5 | 67.6 | – | 66.7 | 66.2 | 71.4 |
| `logo-to-gif` | 21.5 | 21.5 | 87.6 | 38.9 | 39.9 | 20.2 |

## Full Jimp profile

[Raw measurements](2026-12-16-partial-full.json) cover 18 of 35 workflows. 17 cases passed and 1 were unsupported. No outputs failed validation.

### Median time in ms

| Workflow | Jimp |
| --- | ---: |
| `png-resize-1000` | 593.6 |
| `png-alpha-resize` | 52.9 |
| `png-to-jpeg` | 172.0 |
| `auto-orient-6-lossless` | – |
| `auto-orient-6` | 414.7 |
| `png-palette-roundtrip` | 1.8 |
| `png-crop-roundtrip` | 23.1 |
| `png-crop-resize-roundtrip` | 358.9 |
| `png-gray16-to-jpeg` | 2.7 |
| `lambda-user-upload-png-2048` | 1713.9 |
| `lambda-twilio-mms-gif-no-enlarge` | 80.4 |
| `lambda-logo-png` | 45.2 |
| `odd-dimensions-resize` | 21.5 |
| `tiny-transparent-convert` | 1.4 |
| `high-entropy-png-to-jpeg` | 706.8 |
| `transform-arbitrary-angle-jpeg` | 348.7 |
| `transform-flip-flop-jpeg` | 56.3 |
| `stress-100mp-downscale` | 1760.0 |

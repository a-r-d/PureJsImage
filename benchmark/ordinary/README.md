# Image jobs in Node.js and the browser

## Quick answer

- Sharp was fastest on all three Node jobs. PureJsImage used the least
  peak memory on the six-file upload and the size-limited JPEG.
- PureJsImage wrote the smallest lossless screenshot at 1,608,884 bytes.
  Sharp finished in 116 ms and PureJsImage took 736 ms. A
  [follow-up fix](#screenshot-regression) brought PureJsImage down to 633 ms.
- Moving the thumbnail to a Web Worker reduced the median longest gap
  in the page timer from 190.5 to 4.1 ms. The JPEG was identical.
- WebP effort 6 saved about 7% on Tundra at the same visual score.
  Sharp and jSquash still wrote smaller files on Tundra and the logo.

[Raw Node trials](../results/public/ordinary-jobs.json) ·
[Browser trials](../results/public/browser-thumbnail.json) ·
[WebP quality curves](../results/public/webp-quality.json) ·
[Dithered PNG, Zstd and lossless WebP](codec-changes.md)

The [December 2026 Node.js JPEG study](jpeg-2026/) runs five published
libraries on two encodings of one 12 MP photo. It measures first and third
resizes in separate processes. Its package versions and inputs differ from
the jobs below.

## Reproduce the measurements

Run from the repository root with Node 24, the locked development packages
and the pinned [fixtures](../README.md#corpus). The browser test needs
Chrome and `ps` on Linux. For WebP, build the
[libjxl metric tools](../README.md#encoder-file-size-and-visual-quality)
and set `QUALITY_METRICS_DIR` to the directory containing `ssimulacra2`.

```sh
npm ci
npm run fixtures:prepare
npm run bench:ordinary
npm run bench:browser-thumbnail
npm run bench:webp-quality
```

These commands replace the three local reports linked above. They record
versions, hashes and individual trials. PureJsImage ran from the local checkout at
`24e715a3`. The December 13 measurements used
Node 24.16.0 on Linux 7.0.0-44-generic with an Intel Core i7-10700.
The machine ran the jobs one at a time. The results describe this host.
Lambda concurrency, memory tiers and cost need a separate run.

## Node jobs

- **Upload** uses a 4000 × 3000 Tundra JPEG. Make a JPEG and a lossy WebP
  at each of 320, 640 and 1280 pixels wide, all at quality 80.
  PureJsImage uses `variants()`. The other engines reuse each resized
  frame for both encoders. Jimp and image-js lack the required WebP encoder.
- **Attachment** uses the same photo. Write a 1600 × 1200 JPEG under a
  450,000-byte ceiling. Try quality 90 first, then 40 if needed, then
  search between them. Each engine gets up to ten attempts including
  checks above the best fit. PureJsImage uses `encodeToSize()`.
- **Screenshot** tiles the pinned workbench screenshot three times along
  each axis and adds transparent edges. Decode and re-encode the
  3840 × 2880 PNG. All 44,236,800 RGBA bytes must match.

| Job | Library | Cold ms | Warm ms (range) | Jobs/s | Peak MiB | Output bytes |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Upload | PureJsImage | 767 | 647 (641 to 654) | 1.55 | 134 | 987,532 |
| Upload | Sharp | 413 | 357 (351 to 358) | 2.80 | 192 | 952,857 |
| Upload | ImageScript | 1260 | 1226 (1130 to 1281) | 0.82 | 312 | 845,703 |
| Upload | jSquash | 2601 | 2178 (2163 to 2185) | 0.46 | 618 | 933,196 |
| Attachment | PureJsImage | 921 | 859 (847 to 862) | 1.16 | 142 | 446,039 |
| Attachment | Sharp | 347 | 292 (285 to 293) | 3.43 | 266 | 446,481 |
| Attachment | Jimp | 5127 | 4819 (4779 to 4851) | 0.21 | 667 | 449,077 |
| Attachment | image-js | 2568 | 2234 (2200 to 2235) | 0.45 | 639 | 446,935 |
| Attachment | ImageScript | 1364 | 1164 (1150 to 1168) | 0.86 | 256 | 447,378 |
| Attachment | jSquash | 5476 | 5049 (5034 to 5057) | 0.20 | 640 | 440,140 |
| Screenshot | PureJsImage | 817 | 736 (729 to 749) | 1.36 | 152 | 1,608,884 |
| Screenshot | Sharp | 158 | 116 (113 to 118) | 8.64 | 145 | 2,368,911 |
| Screenshot | Jimp | 1193 | 1048 (1047 to 1053) | 0.95 | 419 | 5,860,708 |
| Screenshot | image-js | 1168 | 872 (861 to 929) | 1.15 | 338 | 2,532,491 |
| Screenshot | ImageScript | 613 | 508 (507 to 524) | 1.97 | 262 | 2,500,877 |
| Screenshot | jSquash | 381 | 258 (256 to 259) | 3.88 | 229 | 9,041,423 |

Each engine and job gets a fresh Node process with the input in memory.
Cold time includes loading the library and running the first job.
Warm times cover three more jobs. The process requests garbage collection
before each job, outside the timer. Throughput is the reciprocal of median
warm time. Peak RSS is the highest process high-water mark through the last
encode. It includes startup and earlier trials. Linux uses `VmHWM`.

File I/O and validation run outside the timer. Sharp checks every output's
format, dimensions and decoded pixels. For photos the report gives RGB
PSNR against a Sharp Lanczos3 resize. The 18 dB floor catches gross errors.
Different resizers and quality scales can produce different-looking photos.
For a matched-quality comparison, use the WebP table below. A failed run,
wrong output or change of output hash between trials fails the command.

### Screenshot regression

The screenshot took 626 ms in the December 12 run and 736 ms on December 13.
We repeated the screenshot worker with builds of `4baf57a0` and `24e715a3`,
alternating their order across four pairs of fresh processes. Each process
ran one cold and three warm jobs. The medians of the 12 warm jobs per build
were 628 and 736 ms, respectively. Every PNG had the same SHA-256 hash.
This job re-encodes RGBA pixels without the palette or dithering used in
the [indexed PNG test](codec-changes.md).

The CPU profile pointed to adaptive row scoring. We removed the encoder's
wrapper around the shared Paeth predictor and repeated the same test against
`0a12e0b9`. In five alternating pairs of processes, cold job time fell
from 803 to 706 ms. All 15 paired warm jobs ran faster. Median warm time
fell from 736 to 633 ms and median warm peak RSS went from 151 to 153 MiB.
The 1,608,884-byte output matched exactly. The table above keeps the
original measurements. See [PNG-434](../optimization-log.md#transparent-screenshot-december-13-2026)
for the follow-up across both builds.

## Browser thumbnail

Resize the same JPEG to 800 × 600 with Lanczos3 and encode JPEG at quality
80. The [worker](../../docs/browser-support.md#run-a-thumbnail-in-a-web-worker)
receives a transferred buffer and returns the same bytes as the main thread.
Pica uses browser JPEG decoding and Canvas encoding. jSquash loads its
JPEG and resize WASM modules. Each method runs in a fresh browser.

| Method | Cold ms | Warm ms (range) | Warm timer gap ms | Peak MiB | Bundle bytes | JPEG bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Page | 257.2 | 190.5 (189.4 to 217.1) | 190.5 | 1073 | 218,566 | 144,481 |
| Worker | 260.3 | 206.4 (194.8 to 209.8) | 4.1 | 1088 | 232,179 | 144,481 |
| Pica | 275.9 | 196.0 (188.6 to 203.1) | 31.9 | 1404 | 54,068 | 147,030 |
| jSquash | 1187.9 | 588.1 (579.3 to 590.9) | 588.1 | 1702 | 501,461 | 129,540 |

Chrome 158.0.8127.107 reported the first worker progress message after
27.7 ms on the first job and a median of 0.3 ms on reuse. The worker
took 15.9 ms longer overall on the median warm run.

The first job includes module loading and worker startup. Five more jobs
reuse the page. A 4 ms page timer measures the longest gap between ticks,
including the final partial interval. This shows how long JavaScript had
to wait to run. The worker reports progress when it starts opening the
image. Only the worker provides progress in this comparison.

Bundle bytes include the minified scripts and WASM files used by the demo.
They exclude browser code. The timer starts after the input fetch and ends
when the page has the output bytes. A separate check decodes each JPEG
and compares it with a Sharp resize. Peak RSS sums the Chrome process
tree approximately every 30 ms, including input fetch and validation.
It can miss short peaks and count shared pages several times. It cannot be
compared directly with Node process RSS.

## WebP quality

Estimated bytes at SSIMULACRA2 70, except for the line pattern at 55.
No tested setting reached 70 on the lines. Smaller files are better at
each stated score. Low uses `lowMemory: true`.

| Input | Default | Default low | Effort 6 | Effort 6 low | Sharp | jSquash |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Tundra | 122,599 | 122,665 | 114,296 | 114,363 | 110,615 | 110,615 |
| Old Faithful | 57,994 | 57,994 | 52,760 | 52,760 | 52,734 | 52,734 |
| Portrait | 124,672 | 124,674 | 113,352 | 113,352 | 119,376 | 119,376 |
| Transparent logo | 7,554 | 7,611 | 7,190 | 7,248 | 5,947 | 5,945 |
| Workbench text | 20,652 | 20,658 | 19,962 | 19,968 | 20,780 | 20,780 |
| Thin lines at 55 | 3,997 | 4,064 | 3,263 | 3,331 | 4,010 | 4,010 |

Each encoder gets the same RGBA pixels. We warm once at quality 80 and
measure three encodes at each of 20, 40, 50, 60, 75, 80, 90, 95 and 100.
Sharp decodes every setting. Alpha matched exactly in all 324 cases.
The score compares each image with its input over white. We interpolate
log bytes between adjacent settings that bracket the target score and
take the smallest estimate. These are estimates, so a difference of a few
bytes carries little weight.

The next table shows median milliseconds at quality 80 and peak MiB
through the full sweep, separated by a slash. The timings describe the
same numeric setting. The visual scores at that setting can differ.

| Input | Default | Default low | Effort 6 | Effort 6 low | Sharp | jSquash |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Tundra | 54.3 / 124 | 54.5 / 122 | 57.3 / 123 | 56.6 / 122 | 54.8 / 130 | 113.6 / 102 |
| Old Faithful | 39.2 / 125 | 38.5 / 121 | 47.3 / 126 | 40.9 / 121 | 41.7 / 115 | 88.2 / 104 |
| Portrait | 60.5 / 135 | 61.4 / 129 | 61.0 / 130 | 61.7 / 127 | 74.4 / 132 | 159.5 / 115 |
| Transparent logo | 8.0 / 127 | 8.2 / 127 | 7.6 / 126 | 7.8 / 127 | 20.3 / 104 | 27.9 / 100 |
| Workbench text | 18.9 / 124 | 19.1 / 121 | 18.7 / 122 | 18.7 / 124 | 23.3 / 102 | 46.3 / 101 |
| Thin lines | 6.2 / 118 | 6.4 / 118 | 6.1 / 121 | 6.1 / 121 | 9.1 / 94 | 18.1 / 95 |

The raw report records all timings, output hashes and the process RSS
high-water mark through each setting. Each image and encoder starts in
a fresh process. The process includes the input and runtime. A smaller
YUV buffer may have little effect on total RSS for a small image.

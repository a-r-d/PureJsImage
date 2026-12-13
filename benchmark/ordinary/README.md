# Image jobs in Node.js and the browser

## Quick answer

- Sharp was fastest on all three Node jobs. PureJsImage used the least
  peak memory on the six-file upload and the size-limited JPEG.
- PureJsImage wrote the smallest lossless screenshot at 1,608,884 bytes.
  Sharp finished in 113 ms and PureJsImage took 626 ms.
- Moving the thumbnail to a Web Worker reduced the median longest gap
  in the page timer from 192.0 to 4.2 ms. The JPEG was identical.
- WebP effort 6 saved about 7% on Tundra at the same visual score.
  Sharp and jSquash still wrote smaller files on Tundra and the logo.

[Raw Node trials](../results/public/ordinary-jobs.json) ·
[Browser trials](../results/public/browser-thumbnail.json) ·
[WebP quality curves](../results/public/webp-quality.json)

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
versions, hashes and individual trials. PureJsImage ran from the local checkout. The December 12 measurements used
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
| Upload | PureJsImage | 778 | 673 (655 to 692) | 1.49 | 136 | 987,532 |
| Upload | Sharp | 410 | 351 (351 to 353) | 2.85 | 190 | 952,857 |
| Upload | ImageScript | 1317 | 1140 (1099 to 1267) | 0.88 | 289 | 845,703 |
| Upload | jSquash | 2604 | 2173 (2167 to 2178) | 0.46 | 607 | 933,196 |
| Attachment | PureJsImage | 925 | 872 (865 to 876) | 1.15 | 140 | 446,039 |
| Attachment | Sharp | 350 | 290 (289 to 295) | 3.45 | 275 | 446,481 |
| Attachment | Jimp | 5153 | 4914 (4910 to 4918) | 0.20 | 672 | 449,077 |
| Attachment | image-js | 2573 | 2234 (2231 to 2290) | 0.45 | 639 | 446,935 |
| Attachment | ImageScript | 1342 | 1145 (1136 to 1210) | 0.87 | 262 | 447,378 |
| Attachment | jSquash | 5615 | 5172 (5156 to 5179) | 0.19 | 640 | 440,140 |
| Screenshot | PureJsImage | 711 | 626 (621 to 628) | 1.60 | 150 | 1,608,884 |
| Screenshot | Sharp | 160 | 113 (113 to 115) | 8.86 | 144 | 2,368,911 |
| Screenshot | Jimp | 1220 | 1056 (1048 to 1105) | 0.95 | 419 | 5,860,708 |
| Screenshot | image-js | 1153 | 894 (890 to 916) | 1.12 | 362 | 2,532,491 |
| Screenshot | ImageScript | 627 | 521 (507 to 549) | 1.92 | 262 | 2,500,877 |
| Screenshot | jSquash | 382 | 259 (257 to 276) | 3.86 | 228 | 9,041,423 |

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

## Browser thumbnail

Resize the same JPEG to 800 × 600 with Lanczos3 and encode JPEG at quality
80. The [worker](../../docs/browser-support.md#run-a-thumbnail-in-a-web-worker)
receives a transferred buffer and returns the same bytes as the main thread.
Pica uses browser JPEG decoding and Canvas encoding. jSquash loads its
JPEG and resize WASM modules. Each method runs in a fresh browser.

| Method | Cold ms | Warm ms (range) | Warm timer gap ms | Peak MiB | Bundle bytes | JPEG bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Page | 262.6 | 192.0 (191.3 to 219.2) | 192.0 | 1070 | 218,241 | 144,481 |
| Worker | 268.3 | 195.4 (192.8 to 209.0) | 4.2 | 1082 | 225,779 | 144,481 |
| Pica | 264.9 | 206.1 (193.3 to 223.7) | 35.1 | 1392 | 54,068 | 147,030 |
| jSquash | 1181.1 | 584.0 (582.3 to 588.0) | 584.0 | 1702 | 501,461 | 129,540 |

Chrome 158.0.8127.107 reported the first worker progress message after
27.4 ms on the first job and a median of 0.3 ms on reuse. The worker
took 3.4 ms longer overall on the median warm run.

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
| Tundra | 52.7 / 123 | 52.4 / 125 | 56.6 / 122 | 56.8 / 123 | 55.6 / 128 | 113.6 / 111 |
| Old Faithful | 38.3 / 123 | 38.5 / 121 | 41.8 / 123 | 42.7 / 122 | 42.6 / 116 | 87.6 / 100 |
| Portrait | 60.6 / 131 | 59.8 / 125 | 61.4 / 130 | 62.4 / 126 | 73.5 / 127 | 159.6 / 115 |
| Transparent logo | 8.7 / 126 | 8.6 / 125 | 8.5 / 124 | 8.8 / 124 | 19.9 / 104 | 27.6 / 101 |
| Workbench text | 18.4 / 121 | 18.8 / 123 | 18.7 / 123 | 18.7 / 122 | 23.1 / 101 | 46.2 / 98 |
| Thin lines | 8.0 / 120 | 6.7 / 119 | 6.0 / 119 | 6.3 / 119 | 9.2 / 94 | 18.1 / 98 |

The raw report records all timings, output hashes and the process RSS
high-water mark through each setting. Each image and encoder starts in
a fresh process. The process includes the input and runtime. A smaller
YUV buffer may have little effect on total RSS for a small image.

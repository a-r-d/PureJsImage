# JPEG thumbnails in Node.js, December 2026

## Quick Answer

[The measured results](results.json) cover one 12-megapixel photograph, two input
encodings and five libraries. Each library makes a 1200 × 900 JPEG at its own
quality 80. The report includes all 100 trials, output hashes, byte counts,
chroma subsampling and a pixel comparison.

## Repeat the study

Use Linux and Node.js 24. From the repository root, run the following commands.
The second installation pins the published libraries independently of the main
benchmark suite. It includes the npm build of PureJsImage 0.21.0.

```sh
npm ci
npm run fixtures:prepare -- tundra-4000x3000 tundra-4000x3000-progressive
npm ci --ignore-scripts --prefix benchmark/ordinary/jpeg-2026
node benchmark/ordinary/jpeg-2026/run.ts > my-results.json
```

Choose a quiet machine. Progress goes to standard error. Append `--smoke` to the
Node command for a single validation round. Use all five rounds for comparisons.

## Measurements

- **Input.** The [original photo](https://commons.wikimedia.org/wiki/File:Tundra_Landscape_(31354285547).jpg)
  is by Janet Prevey, USDA Forest Service, public domain. Both files have
  4000 × 3000 pixels. The [fixture script](../../scripts/prepare-corpus.ts)
  re-encodes the original with Sharp at quality 80 and 4:2:0 to create the
  progressive input. File size and decoded pixels also change. The difference
  between rows cannot isolate the cost of progressive scans.
- **Work.** Start with a file in memory. Decode, resize and collect one JPEG.
  Use each library's default resize and encoder settings apart from size and
  quality. PureJsImage loads the JPEG codec. jSquash uses its JPEG and resize
  WASM packages. The [worker](worker.ts) shows the complete calls.
- **Cold.** Time library imports, initialization, including WASM compilation,
  and the first job. Process launch, reading the photo, checking the output
  and sending results to the parent run outside the timer.
- **Warm.** Start a new process and run the same job twice before timing the
  third. Request major garbage collection after each warmup, outside the timer.
  Reject a change in retained ArrayBuffer bytes over 8 KiB between warmups.
- **Memory.** Read Linux `VmHWM` immediately after encoding. It measures the
  entire process from launch, including Node, input, library imports, any
  warmup and native or WASM storage. The warm peak can come from a warmup.
- **Trials.** For each input, run five rounds in series. Rotate the starting
  library so each takes every position once. Run each cold and warm sample in
  a fresh process. Report median wall time and median peak memory separately.

## Checks and interpretation

The [runner](run.ts) checks each input against the
[corpus SHA-256](../../corpus/manifest.json). Each library must return identical
JPEG bytes in all ten trials per input. The shared
[workflow checks](../../workflows.ts) verify the format, dimensions and three
pixel samples. A strict JPEG decode and an 18 dB floor catch large errors.

The [quality reference](../../lib/quality.ts) decodes the input with jpeg-js
and uses an exact area average for every output pixel. PSNR compares all
premultiplied RGBA channels, including the fully opaque alpha channel. A higher
score means closer agreement with that reference. A sharper filter can score
lower. Quality 80 varies across encoders, so compare file sizes alongside the
scores. These trials do not measure matched visual quality, browser performance
or cloud costs.

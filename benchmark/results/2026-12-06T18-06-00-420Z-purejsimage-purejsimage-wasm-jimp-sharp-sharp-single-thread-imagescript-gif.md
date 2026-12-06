# Benchmark result

Created: 2026-12-06T18:06:00.420Z

Profile: `gif`

Environment: Linux 7.0.0-44-generic, x64, Node v24.16.0, Intel(R) Core(TM) i7-10700 CPU @ 2.90GHz, 16 logical CPUs

## Engine versions

| Engine | Version | Implementation |
| --- | --- | --- |
| purejsimage | 0.19.0 (workspace) | pure-javascript |
| purejsimage-wasm | 0.19.0 (workspace WASM) | webassembly |
| jimp | 1.7.0 | pure-javascript |
| sharp | 0.35.5 | native |
| sharp-single-thread | 0.35.5 | native-single-thread |
| imagescript | 4.0.0 | pure-javascript |

Resize workflows use each engine’s public default kernel. PureJsImage and Sharp use Lanczos 3; Jimp uses bilinear. Cross-kernel timings are default-experience comparisons, not matched-quality comparisons.

## Compatibility

| Engine | Workflow | Status | Detail |
| --- | --- | --- | --- |
| purejsimage | gif-animated-resize | pass | - |
| purejsimage | gif-animated-roundtrip | pass | - |
| purejsimage | gif-sticker-resize | pass | - |
| purejsimage | gif-cc0-resize | pass | - |
| purejsimage | gif-last-frame-png | pass | - |
| purejsimage | jpeg-to-gif | pass | - |
| purejsimage | logo-to-gif | pass | - |
| purejsimage-wasm | gif-animated-resize | pass | - |
| purejsimage-wasm | gif-animated-roundtrip | pass | - |
| purejsimage-wasm | gif-sticker-resize | pass | - |
| purejsimage-wasm | gif-cc0-resize | pass | - |
| purejsimage-wasm | gif-last-frame-png | pass | - |
| purejsimage-wasm | jpeg-to-gif | pass | - |
| purejsimage-wasm | logo-to-gif | pass | - |
| jimp | gif-animated-resize | unsupported | Jimp 1.7.0 decodes only the first GIF frame |
| jimp | gif-animated-roundtrip | unsupported | Jimp 1.7.0 decodes only the first GIF frame |
| jimp | gif-sticker-resize | unsupported | Jimp 1.7.0 decodes only the first GIF frame |
| jimp | gif-cc0-resize | unsupported | Jimp 1.7.0 decodes only the first GIF frame |
| jimp | gif-last-frame-png | unsupported | Jimp 1.7.0 decodes only the first GIF frame |
| jimp | jpeg-to-gif | pass | - |
| jimp | logo-to-gif | pass | - |
| sharp | gif-animated-resize | pass | - |
| sharp | gif-animated-roundtrip | pass | - |
| sharp | gif-sticker-resize | pass | - |
| sharp | gif-cc0-resize | pass | - |
| sharp | gif-last-frame-png | pass | - |
| sharp | jpeg-to-gif | pass | - |
| sharp | logo-to-gif | pass | - |
| sharp-single-thread | gif-animated-resize | pass | - |
| sharp-single-thread | gif-animated-roundtrip | pass | - |
| sharp-single-thread | gif-sticker-resize | pass | - |
| sharp-single-thread | gif-cc0-resize | pass | - |
| sharp-single-thread | gif-last-frame-png | pass | - |
| sharp-single-thread | jpeg-to-gif | pass | - |
| sharp-single-thread | logo-to-gif | pass | - |
| imagescript | gif-animated-resize | pass | - |
| imagescript | gif-animated-roundtrip | pass | - |
| imagescript | gif-sticker-resize | pass | - |
| imagescript | gif-cc0-resize | pass | - |
| imagescript | gif-last-frame-png | pass | - |
| imagescript | jpeg-to-gif | pass | - |
| imagescript | logo-to-gif | pass | - |

## Performance on workflows supported by every selected engine

| Engine | Workflow | Median wall | p95 wall | Median CPU | Peak RSS | Peak RSS delta | External | ArrayBuffer | Source read | Max decoded block | Quality | Output |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| purejsimage | jpeg-to-gif | 450.6 ms | 462.5 ms | 601.1 ms | 120.3 MiB | 11.2 MiB | 30.2 MiB | 20.7 MiB | - MiB | - MiB | - | 0.5 MiB |
| purejsimage | logo-to-gif | 18.3 ms | 18.6 ms | 35.9 ms | 98.7 MiB | 2.6 MiB | 22.4 MiB | 12.9 MiB | - MiB | - MiB | - | 0.1 MiB |
| purejsimage-wasm | jpeg-to-gif | 239.2 ms | 244.5 ms | 307.1 ms | 113.1 MiB | 7.1 MiB | 31.1 MiB | 20.9 MiB | - MiB | - MiB | - | 0.5 MiB |
| purejsimage-wasm | logo-to-gif | 17.1 ms | 17.2 ms | 34.0 ms | 97.2 MiB | 2.4 MiB | 20.6 MiB | 10.8 MiB | - MiB | - MiB | - | 0.1 MiB |
| jimp | jpeg-to-gif | 5668.8 ms | 5953.7 ms | 6291.6 ms | 659.4 MiB | 397.7 MiB | 27.4 MiB | 16.5 MiB | - MiB | - MiB | - | 0.6 MiB |
| jimp | logo-to-gif | 2174.1 ms | 2186.6 ms | 2344.3 ms | 361.7 MiB | 247.5 MiB | 19.5 MiB | 9.7 MiB | - MiB | - MiB | - | 0.0 MiB |
| sharp | jpeg-to-gif | 944.4 ms | 955.2 ms | 945.5 ms | 147.6 MiB | 28.2 MiB | 15.0 MiB | 4.4 MiB | - MiB | - MiB | - | 0.5 MiB |
| sharp | logo-to-gif | 38.8 ms | 38.9 ms | 39.2 ms | 124.1 MiB | 19.2 MiB | 9.8 MiB | 0.1 MiB | - MiB | - MiB | - | 0.1 MiB |
| sharp-single-thread | jpeg-to-gif | 945.7 ms | 952.0 ms | 946.8 ms | 147.8 MiB | 27.7 MiB | 15.0 MiB | 4.4 MiB | - MiB | - MiB | - | 0.5 MiB |
| sharp-single-thread | logo-to-gif | 38.9 ms | 39.1 ms | 39.3 ms | 124.1 MiB | 19.0 MiB | 9.8 MiB | 0.1 MiB | - MiB | - MiB | - | 0.1 MiB |
| imagescript | jpeg-to-gif | 554.4 ms | 554.8 ms | 707.2 ms | 156.6 MiB | 37.1 MiB | 53.3 MiB | 43.6 MiB | - MiB | - MiB | - | 0.4 MiB |
| imagescript | logo-to-gif | 21.0 ms | 21.4 ms | 40.9 ms | 103.1 MiB | 3.2 MiB | 22.4 MiB | 12.7 MiB | - MiB | - MiB | - | 0.1 MiB |

## Startup and npm package size

| Engine | Import | RSS after import | First JPEG metadata | First JPEG resize | npm package (unpacked) | Production packages |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| purejsimage | 26.7 ms | 94.7 MiB | 1.8 ms (pass) | 375.2 ms (pass) | 10.1 MiB | 1 |
| purejsimage-wasm | 34.7 ms | 94.6 MiB | 1.9 ms (pass) | 133.2 ms (pass) | 10.1 MiB | 1 |
| jimp | 89.1 ms | 99.4 MiB | 2340.7 ms (pass) | 1309.6 ms (pass) | 31.2 MiB | 64 |
| sharp | 25.9 ms | 95.4 MiB | 1.7 ms (pass) | 65.9 ms (pass) | 19.4 MiB | 6 |
| sharp-single-thread | 26.0 ms | 95.9 MiB | 1.7 ms (pass) | 67.0 ms (pass) | 19.4 MiB | 6 |
| imagescript | 81.5 ms | 95.9 MiB | 990.6 ms (pass) | 570.6 ms (pass) | 2.5 MiB | 1 |

The `npm package (unpacked)` value is the byte size after npm extracts what it publishes, not the compressed `.tgz` download size. It includes every package required by an engine and the production dependencies present for this platform, including jSquash codec/resize packages and Sharp platform packages. Exact package lists are recorded in JSON; run `npm pack --dry-run --json` for tarball size.

A timing only counts when output validation passes. Input file reads, worker startup, warmups, output validation, and quality measurement are outside warm workflow timings. Startup measurements use a separate fresh process for each engine.

Quality is premultiplied-RGBA PSNR against an independently decoded exact-area reference. `exact` means every compared channel matched. Resize timings use the engine-default kernels identified above, so cross-kernel rows are default-experience rather than matched-quality comparisons. Lossy encoder quality scales are not calibrated; the quality column makes that difference visible but does not by itself turn equal API quality settings into a matched-quality size study.

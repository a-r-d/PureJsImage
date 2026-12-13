# Benchmark result

Created: 2026-12-13T22:29:31.171Z

Profile: `gif`

Environment: Linux 7.0.0-44-generic, x64, Node v24.16.0, Intel(R) Core(TM) i7-10700 CPU @ 2.90GHz, 16 logical CPUs

## Engine versions

| Engine | Version | Implementation |
| --- | --- | --- |
| purejsimage | 0.22.0 (workspace) | pure-javascript |
| purejsimage-wasm | 0.22.0 (workspace WASM) | webassembly |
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
| purejsimage | jpeg-to-gif | 443.6 ms | 458.7 ms | 601.3 ms | 122.2 MiB | 10.5 MiB | 30.1 MiB | 20.6 MiB | - MiB | - MiB | - | 0.5 MiB |
| purejsimage | logo-to-gif | 18.6 ms | 19.8 ms | 35.8 ms | 95.3 MiB | 4.2 MiB | 20.3 MiB | 10.8 MiB | - MiB | - MiB | - | 0.1 MiB |
| purejsimage-wasm | jpeg-to-gif | 232.9 ms | 237.1 ms | 299.3 ms | 118.0 MiB | 10.4 MiB | 31.0 MiB | 20.8 MiB | - MiB | - MiB | - | 0.5 MiB |
| purejsimage-wasm | logo-to-gif | 17.7 ms | 18.1 ms | 35.1 ms | 97.2 MiB | 2.2 MiB | 20.6 MiB | 10.8 MiB | - MiB | - MiB | - | 0.1 MiB |
| jimp | jpeg-to-gif | 5831.0 ms | 5863.1 ms | 6441.2 ms | 661.2 MiB | 400.0 MiB | 26.8 MiB | 17.0 MiB | - MiB | - MiB | - | 0.6 MiB |
| jimp | logo-to-gif | 2213.1 ms | 2253.5 ms | 2451.5 ms | 363.5 MiB | 247.7 MiB | 19.5 MiB | 7.3 MiB | - MiB | - MiB | - | 0.0 MiB |
| sharp | jpeg-to-gif | 971.8 ms | 982.4 ms | 972.9 ms | 151.4 MiB | 32.8 MiB | 15.0 MiB | 4.4 MiB | - MiB | - MiB | - | 0.5 MiB |
| sharp | logo-to-gif | 39.4 ms | 39.6 ms | 40.0 ms | 124.0 MiB | 19.0 MiB | 9.8 MiB | 0.1 MiB | - MiB | - MiB | - | 0.1 MiB |
| sharp-single-thread | jpeg-to-gif | 973.5 ms | 1069.5 ms | 974.9 ms | 150.8 MiB | 27.9 MiB | 15.0 MiB | 4.4 MiB | - MiB | - MiB | - | 0.5 MiB |
| sharp-single-thread | logo-to-gif | 39.7 ms | 39.9 ms | 40.3 ms | 123.8 MiB | 19.2 MiB | 9.8 MiB | 0.1 MiB | - MiB | - MiB | - | 0.1 MiB |
| imagescript | jpeg-to-gif | 564.2 ms | 568.1 ms | 703.7 ms | 176.0 MiB | 56.8 MiB | 71.8 MiB | 62.0 MiB | - MiB | - MiB | - | 0.4 MiB |
| imagescript | logo-to-gif | 24.0 ms | 24.1 ms | 46.1 ms | 103.4 MiB | 3.4 MiB | 22.4 MiB | 12.7 MiB | - MiB | - MiB | - | 0.1 MiB |

## Startup and npm package size

| Engine | Import | RSS after import | First JPEG metadata | First JPEG resize | npm package (unpacked) | Production packages |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| purejsimage | 32.0 ms | 94.5 MiB | 2.0 ms (pass) | 388.1 ms (pass) | 11.0 MiB | 1 |
| purejsimage-wasm | 38.0 ms | 95.9 MiB | 1.9 ms (pass) | 126.6 ms (pass) | 11.0 MiB | 1 |
| jimp | 92.4 ms | 98.9 MiB | 2430.0 ms (pass) | 1356.2 ms (pass) | 31.2 MiB | 64 |
| sharp | 26.8 ms | 95.8 MiB | 1.8 ms (pass) | 69.5 ms (pass) | 19.4 MiB | 6 |
| sharp-single-thread | 28.2 ms | 95.5 MiB | 1.9 ms (pass) | 69.1 ms (pass) | 19.4 MiB | 6 |
| imagescript | 83.5 ms | 96.0 MiB | 1018.3 ms (pass) | 576.6 ms (pass) | 2.5 MiB | 1 |

The `npm package (unpacked)` value is the byte size after npm extracts what it publishes, not the compressed `.tgz` download size. It includes every package required by an engine and the production dependencies present for this platform, including jSquash codec/resize packages and Sharp platform packages. Exact package lists are recorded in JSON; run `npm pack --dry-run --json` for tarball size.

A timing only counts when output validation passes. Input file reads, worker startup, warmups, output validation, and quality measurement are outside warm workflow timings. Startup measurements use a separate fresh process for each engine.

Quality is premultiplied-RGBA PSNR against an independently decoded exact-area reference. `exact` means every compared channel matched. Resize timings use the engine-default kernels identified above, so cross-kernel rows are default-experience rather than matched-quality comparisons. Lossy encoder quality scales are not calibrated; the quality column makes that difference visible but does not by itself turn equal API quality settings into a matched-quality size study.

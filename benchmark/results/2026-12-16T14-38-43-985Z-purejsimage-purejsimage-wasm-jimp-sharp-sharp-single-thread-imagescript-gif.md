# Benchmark result

Created: 2026-12-16T14:38:43.985Z

Profile: `gif`

Environment: Linux 6.18.64, x64, Node v26.15.0, AMD EPYC 9V74 80-Core Processor, 5 logical CPUs

## Engine versions

| Engine | Version | Implementation |
| --- | --- | --- |
| purejsimage | 0.24.0 (workspace) | pure-javascript |
| purejsimage-wasm | 0.24.0 (workspace WASM) | webassembly |
| jimp | 2.3.1 | pure-javascript |
| sharp | 0.35.5 | native |
| sharp-single-thread | 0.35.5 | native-single-thread |
| imagescript | 4.4.1 | pure-javascript |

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
| jimp | gif-animated-resize | unsupported | The Jimp benchmark adapter reads only the first frame |
| jimp | gif-animated-roundtrip | unsupported | The Jimp benchmark adapter reads only the first frame |
| jimp | gif-sticker-resize | unsupported | The Jimp benchmark adapter reads only the first frame |
| jimp | gif-cc0-resize | unsupported | The Jimp benchmark adapter reads only the first frame |
| jimp | gif-last-frame-png | unsupported | The Jimp benchmark adapter reads only the first frame |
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
| purejsimage | jpeg-to-gif | 382.5 ms | 400.3 ms | 526.7 ms | 126.5 MiB | 11.5 MiB | 27.8 MiB | 20.8 MiB | - MiB | - MiB | - | 0.5 MiB |
| purejsimage | logo-to-gif | 21.6 ms | 22.3 ms | 41.4 ms | 103.6 MiB | 4.1 MiB | 16.5 MiB | 9.5 MiB | - MiB | - MiB | - | 0.1 MiB |
| purejsimage-wasm | jpeg-to-gif | 249.9 ms | 251.9 ms | 327.3 ms | 126.1 MiB | 14.9 MiB | 27.6 MiB | 20.6 MiB | - MiB | - MiB | - | 0.5 MiB |
| purejsimage-wasm | logo-to-gif | 21.1 ms | 22.3 ms | 42.1 ms | 104.7 MiB | 3.0 MiB | 16.8 MiB | 9.8 MiB | - MiB | - MiB | - | 0.1 MiB |
| jimp | jpeg-to-gif | 819.4 ms | 819.6 ms | 1013.3 ms | 206.9 MiB | 77.0 MiB | 32.5 MiB | 25.4 MiB | - MiB | - MiB | - | 0.5 MiB |
| jimp | logo-to-gif | 92.4 ms | 92.5 ms | 126.3 ms | 122.7 MiB | 20.4 MiB | 17.9 MiB | 10.8 MiB | - MiB | - MiB | - | 0.1 MiB |
| sharp | jpeg-to-gif | 1130.6 ms | 1161.3 ms | 1131.5 ms | 149.1 MiB | 31.3 MiB | 12.7 MiB | 4.6 MiB | - MiB | - MiB | - | 0.5 MiB |
| sharp | logo-to-gif | 39.5 ms | 42.4 ms | 40.2 ms | 130.1 MiB | 18.7 MiB | 7.5 MiB | 0.3 MiB | - MiB | - MiB | - | 0.1 MiB |
| sharp-single-thread | jpeg-to-gif | 1190.8 ms | 1217.3 ms | 1182.5 ms | 147.5 MiB | 28.0 MiB | 12.7 MiB | 4.6 MiB | - MiB | - MiB | - | 0.5 MiB |
| sharp-single-thread | logo-to-gif | 40.9 ms | 41.7 ms | 41.4 ms | 129.7 MiB | 19.9 MiB | 7.5 MiB | 0.3 MiB | - MiB | - MiB | - | 0.1 MiB |
| imagescript | jpeg-to-gif | 535.0 ms | 540.8 ms | 680.5 ms | 187.7 MiB | 78.1 MiB | 69.3 MiB | 62.3 MiB | - MiB | - MiB | - | 0.4 MiB |
| imagescript | logo-to-gif | 20.2 ms | 20.5 ms | 33.7 ms | 106.2 MiB | 2.9 MiB | 15.6 MiB | 8.5 MiB | - MiB | - MiB | - | 0.1 MiB |

## Startup and npm package size

| Engine | Import | RSS after import | First JPEG metadata | First JPEG resize | npm package (unpacked) | Production packages |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| purejsimage | 26.5 ms | 98.4 MiB | 1.9 ms (pass) | 426.0 ms (pass) | 11.8 MiB | 1 |
| purejsimage-wasm | 30.5 ms | 98.3 MiB | 2.3 ms (pass) | 189.8 ms (pass) | 11.8 MiB | 1 |
| jimp | 135.9 ms | 111.9 MiB | 1219.6 ms (pass) | 846.4 ms (pass) | 17.1 MiB | 60 |
| sharp | 28.5 ms | 103.9 MiB | 2.5 ms (pass) | 73.6 ms (pass) | 19.4 MiB | 6 |
| sharp-single-thread | 26.4 ms | 104.2 MiB | 2.1 ms (pass) | 71.6 ms (pass) | 19.4 MiB | 6 |
| imagescript | 85.4 ms | 105.9 MiB | 0.6 ms (pass) | 521.7 ms (pass) | 2.6 MiB | 1 |

The `npm package (unpacked)` value is the byte size after npm extracts what it publishes, not the compressed `.tgz` download size. It includes every package required by an engine and the production dependencies present for this platform, including jSquash codec/resize packages and Sharp platform packages. Exact package lists are recorded in JSON; run `npm pack --dry-run --json` for tarball size.

A timing only counts when output validation passes. Input file reads, worker startup, warmups, output validation, and quality measurement are outside warm workflow timings. Startup measurements use a separate fresh process for each engine.

Quality is premultiplied-RGBA PSNR against an independently decoded exact-area reference. `exact` means every compared channel matched. Resize timings use the engine-default kernels identified above, so cross-kernel rows are default-experience rather than matched-quality comparisons. Lossy encoder quality scales are not calibrated; the quality column makes that difference visible but does not by itself turn equal API quality settings into a matched-quality size study.

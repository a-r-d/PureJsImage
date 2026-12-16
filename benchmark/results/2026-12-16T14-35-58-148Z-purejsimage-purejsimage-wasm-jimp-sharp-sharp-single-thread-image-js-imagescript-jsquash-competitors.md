# Benchmark result

Created: 2026-12-16T14:35:58.148Z

Profile: `competitors`

Environment: Linux 6.18.64, x64, Node v26.15.0, AMD EPYC 9V74 80-Core Processor, 5 logical CPUs

## Engine versions

| Engine | Version | Implementation |
| --- | --- | --- |
| purejsimage | 0.24.0 (workspace) | pure-javascript |
| purejsimage-wasm | 0.24.0 (workspace WASM) | webassembly |
| jimp | 2.3.1 | pure-javascript |
| sharp | 0.35.5 | native |
| sharp-single-thread | 0.35.5 | native-single-thread |
| image-js | 1.7.0 | pure-javascript |
| imagescript | 4.4.1 | pure-javascript |
| jsquash | avif 2.1.1; jpeg 1.6.0; png 3.1.1; webp 1.5.0; resize 2.1.1 | webassembly |

Resize workflows use each engine’s public default kernel. PureJsImage and Sharp use Lanczos 3; Jimp uses bilinear. Cross-kernel timings are default-experience comparisons, not matched-quality comparisons.

## Compatibility

| Engine | Workflow | Status | Detail |
| --- | --- | --- | --- |
| purejsimage | metadata-jpeg-large | pass | - |
| purejsimage | jpeg-resize-1200 | pass | - |
| purejsimage | northstar-photo-pipeline | pass | - |
| purejsimage | jpeg-crop-resize | pass | - |
| purejsimage | png-resize-1000 | pass | - |
| purejsimage | png-alpha-resize | pass | - |
| purejsimage | jpeg-to-png | pass | - |
| purejsimage | png-to-jpeg | pass | - |
| purejsimage | auto-orient-6 | pass | - |
| purejsimage | heif-iphone-resize-jpeg | unsupported | The default PureJsImage codecs do not include experimental HEIF/HEIC |
| purejsimage | bmp-large-resize-jpeg | pass | - |
| purejsimage | tiff-large-resize-jpeg | pass | - |
| purejsimage | webp-large-resize-jpeg | pass | - |
| purejsimage | stress-100mp-downscale | pass | - |
| purejsimage-wasm | metadata-jpeg-large | pass | - |
| purejsimage-wasm | jpeg-resize-1200 | pass | - |
| purejsimage-wasm | northstar-photo-pipeline | pass | - |
| purejsimage-wasm | jpeg-crop-resize | pass | - |
| purejsimage-wasm | png-resize-1000 | pass | - |
| purejsimage-wasm | png-alpha-resize | pass | - |
| purejsimage-wasm | jpeg-to-png | pass | - |
| purejsimage-wasm | png-to-jpeg | pass | - |
| purejsimage-wasm | auto-orient-6 | pass | - |
| purejsimage-wasm | heif-iphone-resize-jpeg | unsupported | The default PureJsImage codecs do not include experimental HEIF/HEIC |
| purejsimage-wasm | bmp-large-resize-jpeg | pass | - |
| purejsimage-wasm | tiff-large-resize-jpeg | pass | - |
| purejsimage-wasm | webp-large-resize-jpeg | pass | - |
| purejsimage-wasm | stress-100mp-downscale | pass | - |
| jimp | metadata-jpeg-large | pass | - |
| jimp | jpeg-resize-1200 | pass | - |
| jimp | northstar-photo-pipeline | pass | - |
| jimp | jpeg-crop-resize | pass | - |
| jimp | png-resize-1000 | pass | - |
| jimp | png-alpha-resize | pass | - |
| jimp | jpeg-to-png | pass | - |
| jimp | png-to-jpeg | pass | - |
| jimp | auto-orient-6 | pass | - |
| jimp | heif-iphone-resize-jpeg | unsupported | The default Jimp build has no HEIC decoder |
| jimp | bmp-large-resize-jpeg | pass | - |
| jimp | tiff-large-resize-jpeg | pass | - |
| jimp | webp-large-resize-jpeg | unsupported | The default Jimp build has no WebP decoder |
| jimp | stress-100mp-downscale | pass | - |
| sharp | metadata-jpeg-large | pass | - |
| sharp | jpeg-resize-1200 | pass | - |
| sharp | northstar-photo-pipeline | pass | - |
| sharp | jpeg-crop-resize | pass | - |
| sharp | png-resize-1000 | pass | - |
| sharp | png-alpha-resize | pass | - |
| sharp | jpeg-to-png | pass | - |
| sharp | png-to-jpeg | pass | - |
| sharp | auto-orient-6 | pass | - |
| sharp | heif-iphone-resize-jpeg | unsupported | The installed Sharp/libvips build cannot decode the pinned iPhone HEIC fixture |
| sharp | bmp-large-resize-jpeg | unsupported | The installed Sharp/libvips build has no BMP input support |
| sharp | tiff-large-resize-jpeg | pass | - |
| sharp | webp-large-resize-jpeg | pass | - |
| sharp | stress-100mp-downscale | pass | - |
| sharp-single-thread | metadata-jpeg-large | pass | - |
| sharp-single-thread | jpeg-resize-1200 | pass | - |
| sharp-single-thread | northstar-photo-pipeline | pass | - |
| sharp-single-thread | jpeg-crop-resize | pass | - |
| sharp-single-thread | png-resize-1000 | pass | - |
| sharp-single-thread | png-alpha-resize | pass | - |
| sharp-single-thread | jpeg-to-png | pass | - |
| sharp-single-thread | png-to-jpeg | pass | - |
| sharp-single-thread | auto-orient-6 | pass | - |
| sharp-single-thread | heif-iphone-resize-jpeg | unsupported | The installed Sharp/libvips build cannot decode the pinned iPhone HEIC fixture |
| sharp-single-thread | bmp-large-resize-jpeg | unsupported | The installed Sharp/libvips build has no BMP input support |
| sharp-single-thread | tiff-large-resize-jpeg | pass | - |
| sharp-single-thread | webp-large-resize-jpeg | pass | - |
| sharp-single-thread | stress-100mp-downscale | pass | - |
| image-js | metadata-jpeg-large | pass | - |
| image-js | jpeg-resize-1200 | pass | - |
| image-js | northstar-photo-pipeline | pass | - |
| image-js | jpeg-crop-resize | pass | - |
| image-js | png-resize-1000 | pass | - |
| image-js | png-alpha-resize | pass | - |
| image-js | jpeg-to-png | pass | - |
| image-js | png-to-jpeg | unsupported | image-js cannot flatten transparent pixels onto an explicit background through its image API |
| image-js | auto-orient-6 | unsupported | image-js does not expose EXIF auto-orientation through its image API |
| image-js | heif-iphone-resize-jpeg | unsupported | image-js has no HEIC decoder |
| image-js | bmp-large-resize-jpeg | pass | - |
| image-js | tiff-large-resize-jpeg | pass | - |
| image-js | webp-large-resize-jpeg | unsupported | image-js has no WebP decoder |
| image-js | stress-100mp-downscale | pass | - |
| imagescript | metadata-jpeg-large | pass | - |
| imagescript | jpeg-resize-1200 | pass | - |
| imagescript | northstar-photo-pipeline | pass | - |
| imagescript | jpeg-crop-resize | pass | - |
| imagescript | png-resize-1000 | pass | - |
| imagescript | png-alpha-resize | pass | - |
| imagescript | jpeg-to-png | pass | - |
| imagescript | png-to-jpeg | pass | - |
| imagescript | auto-orient-6 | pass | - |
| imagescript | heif-iphone-resize-jpeg | unsupported | ImageScript has no HEIC decoder |
| imagescript | bmp-large-resize-jpeg | pass | - |
| imagescript | tiff-large-resize-jpeg | pass | - |
| imagescript | webp-large-resize-jpeg | pass | - |
| imagescript | stress-100mp-downscale | pass | - |
| jsquash | metadata-jpeg-large | unsupported | jSquash has no metadata inspection API; decoding all pixels would not be equivalent |
| jsquash | jpeg-resize-1200 | pass | - |
| jsquash | northstar-photo-pipeline | unsupported | jSquash has no public operation for the workflow's exact crop coordinates |
| jsquash | jpeg-crop-resize | unsupported | jSquash has no public operation for the workflow's exact crop coordinates |
| jsquash | png-resize-1000 | pass | - |
| jsquash | png-alpha-resize | pass | - |
| jsquash | jpeg-to-png | pass | - |
| jsquash | png-to-jpeg | unsupported | jSquash has no public operation for flattening alpha onto an explicit background |
| jsquash | auto-orient-6 | pass | - |
| jsquash | heif-iphone-resize-jpeg | unsupported | jSquash has no HEIC decoder |
| jsquash | bmp-large-resize-jpeg | unsupported | jSquash has no BMP decoder |
| jsquash | tiff-large-resize-jpeg | unsupported | jSquash has no TIFF decoder |
| jsquash | webp-large-resize-jpeg | pass | - |
| jsquash | stress-100mp-downscale | pass | - |

## Performance on workflows supported by every selected engine

| Engine | Workflow | Median wall | p95 wall | Median CPU | Peak RSS | Peak RSS delta | External | ArrayBuffer | Source read | Max decoded block | Quality | Output |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| purejsimage | jpeg-resize-1200 | 408.0 ms | 529.7 ms | 455.1 ms | 112.9 MiB | 4.5 MiB | 15.4 MiB | 8.4 MiB | - MiB | - MiB | 30.16 dB | 0.3 MiB |
| purejsimage | png-resize-1000 | 236.2 ms | 268.4 ms | 342.8 ms | 113.8 MiB | 2.6 MiB | 21.2 MiB | 14.2 MiB | - MiB | - MiB | exact | 0.0 MiB |
| purejsimage | png-alpha-resize | 29.7 ms | 37.4 ms | 42.8 ms | 100.6 MiB | 2.8 MiB | 9.8 MiB | 2.7 MiB | - MiB | - MiB | 48.39 dB | 0.0 MiB |
| purejsimage | jpeg-to-png | 140.4 ms | 141.0 ms | 216.1 ms | 111.9 MiB | 8.8 MiB | 16.0 MiB | 8.7 MiB | - MiB | - MiB | 56.21 dB | 1.6 MiB |
| purejsimage | stress-100mp-downscale | 683.8 ms | 882.7 ms | 912.5 ms | 135.9 MiB | 24.8 MiB | 40.0 MiB | 33.0 MiB | - MiB | - MiB | 57.84 dB | 0.0 MiB |
| purejsimage-wasm | jpeg-resize-1200 | 160.2 ms | 229.2 ms | 165.9 ms | 110.6 MiB | 2.5 MiB | 13.8 MiB | 6.7 MiB | - MiB | - MiB | 30.16 dB | 0.3 MiB |
| purejsimage-wasm | png-resize-1000 | 265.0 ms | 285.6 ms | 349.8 ms | 141.4 MiB | 2.5 MiB | 20.9 MiB | 13.9 MiB | - MiB | - MiB | exact | 0.0 MiB |
| purejsimage-wasm | png-alpha-resize | 13.8 ms | 14.4 ms | 24.9 ms | 101.6 MiB | 1.6 MiB | 9.0 MiB | 1.9 MiB | - MiB | - MiB | 48.39 dB | 0.0 MiB |
| purejsimage-wasm | jpeg-to-png | 69.5 ms | 73.6 ms | 102.8 ms | 107.7 MiB | 5.1 MiB | 16.4 MiB | 9.1 MiB | - MiB | - MiB | 56.21 dB | 1.6 MiB |
| purejsimage-wasm | stress-100mp-downscale | 741.4 ms | 799.9 ms | 993.6 ms | 134.5 MiB | 21.6 MiB | 26.6 MiB | 19.6 MiB | - MiB | - MiB | 57.84 dB | 0.0 MiB |
| jimp | jpeg-resize-1200 | 747.2 ms | 813.7 ms | 920.9 ms | 244.5 MiB | 124.3 MiB | 23.5 MiB | 16.4 MiB | - MiB | - MiB | 31.54 dB | 0.3 MiB |
| jimp | png-resize-1000 | 627.7 ms | 634.0 ms | 710.8 ms | 404.9 MiB | 279.0 MiB | 304.2 MiB | 297.1 MiB | - MiB | - MiB | 57.57 dB | 1.1 MiB |
| jimp | png-alpha-resize | 54.1 ms | 56.0 ms | 99.5 ms | 125.8 MiB | 17.0 MiB | 26.9 MiB | 19.8 MiB | - MiB | - MiB | 66.18 dB | 0.0 MiB |
| jimp | jpeg-to-png | 425.7 ms | 470.9 ms | 511.9 ms | 178.9 MiB | 63.5 MiB | 74.7 MiB | 67.4 MiB | - MiB | - MiB | 55.05 dB | 1.6 MiB |
| jimp | stress-100mp-downscale | 1598.0 ms | 3498.0 ms | 1779.8 ms | 885.3 MiB | 767.1 MiB | 573.8 MiB | 566.7 MiB | - MiB | - MiB | exact | 0.3 MiB |
| sharp | jpeg-resize-1200 | 67.1 ms | 67.5 ms | 76.5 ms | 135.4 MiB | 16.1 MiB | 12.5 MiB | 4.8 MiB | - MiB | - MiB | 30.15 dB | 0.3 MiB |
| sharp | png-resize-1000 | 269.7 ms | 285.7 ms | 314.8 ms | 186.8 MiB | 38.9 MiB | 21.3 MiB | 9.2 MiB | - MiB | - MiB | 41.11 dB | 2.5 MiB |
| sharp | png-alpha-resize | 12.0 ms | 15.0 ms | 13.0 ms | 116.5 MiB | 8.4 MiB | 7.4 MiB | 0.3 MiB | - MiB | - MiB | 47.43 dB | 0.0 MiB |
| sharp | jpeg-to-png | 68.9 ms | 77.6 ms | 79.9 ms | 122.9 MiB | 11.6 MiB | 12.3 MiB | 0.3 MiB | - MiB | - MiB | 55.05 dB | 2.3 MiB |
| sharp | stress-100mp-downscale | 671.6 ms | 780.6 ms | 707.7 ms | 199.1 MiB | 83.4 MiB | 26.5 MiB | 18.0 MiB | - MiB | - MiB | 54.63 dB | 1.5 MiB |
| sharp-single-thread | jpeg-resize-1200 | 69.9 ms | 75.1 ms | 80.4 ms | 136.9 MiB | 16.4 MiB | 12.5 MiB | 4.8 MiB | - MiB | - MiB | 30.15 dB | 0.3 MiB |
| sharp-single-thread | png-resize-1000 | 275.9 ms | 296.1 ms | 325.3 ms | 186.4 MiB | 39.0 MiB | 21.3 MiB | 9.2 MiB | - MiB | - MiB | 41.11 dB | 2.5 MiB |
| sharp-single-thread | png-alpha-resize | 12.1 ms | 12.3 ms | 13.3 ms | 116.8 MiB | 8.5 MiB | 7.4 MiB | 0.3 MiB | - MiB | - MiB | 47.43 dB | 0.0 MiB |
| sharp-single-thread | jpeg-to-png | 71.0 ms | 93.6 ms | 77.5 ms | 123.9 MiB | 11.5 MiB | 12.3 MiB | 0.3 MiB | - MiB | - MiB | 55.05 dB | 2.3 MiB |
| sharp-single-thread | stress-100mp-downscale | 709.9 ms | 726.2 ms | 731.5 ms | 200.0 MiB | 83.2 MiB | 26.5 MiB | 18.0 MiB | - MiB | - MiB | 54.63 dB | 1.5 MiB |
| image-js | jpeg-resize-1200 | 1008.0 ms | 1015.8 ms | 1287.0 ms | 528.1 MiB | 217.3 MiB | 124.4 MiB | 117.4 MiB | - MiB | - MiB | 20.36 dB | 0.4 MiB |
| image-js | png-resize-1000 | 825.7 ms | 878.7 ms | 999.4 ms | 293.1 MiB | 164.0 MiB | 33.4 MiB | 26.4 MiB | - MiB | - MiB | 23.46 dB | 1.6 MiB |
| image-js | png-alpha-resize | 90.6 ms | 92.4 ms | 159.6 ms | 130.9 MiB | 18.9 MiB | 22.1 MiB | 15.1 MiB | - MiB | - MiB | 31.94 dB | 0.0 MiB |
| image-js | jpeg-to-png | 790.0 ms | 791.0 ms | 942.5 ms | 301.3 MiB | 128.3 MiB | 93.7 MiB | 86.3 MiB | - MiB | - MiB | exact | 2.4 MiB |
| image-js | stress-100mp-downscale | 3029.1 ms | 4640.6 ms | 3358.5 ms | 1276.0 MiB | 1154.7 MiB | 43.0 MiB | 36.0 MiB | - MiB | - MiB | 31.63 dB | 1.2 MiB |
| imagescript | jpeg-resize-1200 | 501.1 ms | 560.7 ms | 613.7 ms | 186.0 MiB | 79.7 MiB | 68.4 MiB | 61.4 MiB | - MiB | - MiB | 30.19 dB | 0.3 MiB |
| imagescript | png-resize-1000 | 430.3 ms | 473.6 ms | 498.8 ms | 204.3 MiB | 89.8 MiB | 70.0 MiB | 63.0 MiB | - MiB | - MiB | 34.54 dB | 0.1 MiB |
| imagescript | png-alpha-resize | 38.7 ms | 41.8 ms | 69.9 ms | 112.2 MiB | 5.3 MiB | 12.6 MiB | 5.6 MiB | - MiB | - MiB | 47.19 dB | 0.0 MiB |
| imagescript | jpeg-to-png | 323.9 ms | 425.7 ms | 612.6 ms | 173.7 MiB | 29.1 MiB | 78.4 MiB | 71.1 MiB | - MiB | - MiB | 55.05 dB | 1.6 MiB |
| imagescript | stress-100mp-downscale | 891.6 ms | 1550.0 ms | 984.6 ms | 580.2 MiB | 464.5 MiB | 418.4 MiB | 411.4 MiB | - MiB | - MiB | 53.28 dB | 0.0 MiB |
| jsquash | jpeg-resize-1200 | 921.8 ms | 942.8 ms | 952.2 ms | 581.9 MiB | 53.0 MiB | 112.6 MiB | 105.6 MiB | - MiB | - MiB | 28.65 dB | 0.3 MiB |
| jsquash | png-resize-1000 | 619.8 ms | 636.3 ms | 628.2 ms | 510.3 MiB | 47.3 MiB | 76.7 MiB | 69.7 MiB | - MiB | - MiB | 36.67 dB | 1.4 MiB |
| jsquash | png-alpha-resize | 47.8 ms | 51.4 ms | 62.0 ms | 124.7 MiB | 1.5 MiB | 10.8 MiB | 3.8 MiB | - MiB | - MiB | 47.73 dB | 0.2 MiB |
| jsquash | jpeg-to-png | 99.0 ms | 104.7 ms | 100.5 ms | 199.2 MiB | 24.8 MiB | 56.5 MiB | 49.2 MiB | - MiB | - MiB | 55.05 dB | 2.3 MiB |
| jsquash | stress-100mp-downscale | 8896.4 ms | 10274.5 ms | 8965.4 ms | 2996.7 MiB | 2869.8 MiB | 429.2 MiB | 422.1 MiB | - MiB | - MiB | 40.26 dB | 1.1 MiB |

## Startup and npm package size

| Engine | Import | RSS after import | First JPEG metadata | First JPEG resize | npm package (unpacked) | Production packages |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| purejsimage | 25.5 ms | 98.4 MiB | 1.7 ms (pass) | 399.3 ms (pass) | 11.8 MiB | 1 |
| purejsimage-wasm | 29.3 ms | 99.3 MiB | 1.8 ms (pass) | 187.9 ms (pass) | 11.8 MiB | 1 |
| jimp | 125.1 ms | 112.8 MiB | 1258.1 ms (pass) | 675.0 ms (pass) | 17.1 MiB | 60 |
| sharp | 30.3 ms | 103.3 MiB | 2.3 ms (pass) | 68.7 ms (pass) | 19.4 MiB | 6 |
| sharp-single-thread | 26.8 ms | 104.3 MiB | 5.0 ms (pass) | 67.1 ms (pass) | 19.4 MiB | 6 |
| image-js | 150.8 ms | 115.9 MiB | 2882.0 ms (pass) | 968.3 ms (pass) | 17.0 MiB | 46 |
| imagescript | 84.7 ms | 104.6 MiB | 0.6 ms (pass) | 510.8 ms (pass) | 2.6 MiB | 1 |
| jsquash | 13.4 ms | 95.4 MiB | - ms (unsupported) | 1786.6 ms (pass) | 9.8 MiB | 6 |

The `npm package (unpacked)` value is the byte size after npm extracts what it publishes, not the compressed `.tgz` download size. It includes every package required by an engine and the production dependencies present for this platform, including jSquash codec/resize packages and Sharp platform packages. Exact package lists are recorded in JSON; run `npm pack --dry-run --json` for tarball size.

A timing only counts when output validation passes. Input file reads, worker startup, warmups, output validation, and quality measurement are outside warm workflow timings. Startup measurements use a separate fresh process for each engine.

Quality is premultiplied-RGBA PSNR against an independently decoded exact-area reference. `exact` means every compared channel matched. Resize timings use the engine-default kernels identified above, so cross-kernel rows are default-experience rather than matched-quality comparisons. Lossy encoder quality scales are not calibrated; the quality column makes that difference visible but does not by itself turn equal API quality settings into a matched-quality size study.

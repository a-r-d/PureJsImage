# Benchmark result

Created: 2026-12-16T14:28:28.436Z

Profile: `web-codecs`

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
| purejsimage | lambda-twilio-mms-jpeg-1024 | pass | - |
| purejsimage | avif-fox-metadata | pass | - |
| purejsimage | avif-fox-full-png | pass | - |
| purejsimage | avif-fox-resize-jpeg | pass | - |
| purejsimage | avif-fox-crop-resize-jpeg | pass | - |
| purejsimage | jpeg-to-avif | pass | - |
| purejsimage | jpeg-progressive-resize-1200 | pass | - |
| purejsimage | tiff-large-resize-jpeg | pass | - |
| purejsimage | webp-large-resize-jpeg | pass | - |
| purejsimage | webp-lossless-alpha-png | pass | - |
| purejsimage | jpeg-to-webp-lossy | pass | - |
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
| purejsimage-wasm | lambda-twilio-mms-jpeg-1024 | pass | - |
| purejsimage-wasm | avif-fox-metadata | pass | - |
| purejsimage-wasm | avif-fox-full-png | pass | - |
| purejsimage-wasm | avif-fox-resize-jpeg | pass | - |
| purejsimage-wasm | avif-fox-crop-resize-jpeg | pass | - |
| purejsimage-wasm | jpeg-to-avif | pass | - |
| purejsimage-wasm | jpeg-progressive-resize-1200 | pass | - |
| purejsimage-wasm | tiff-large-resize-jpeg | pass | - |
| purejsimage-wasm | webp-large-resize-jpeg | pass | - |
| purejsimage-wasm | webp-lossless-alpha-png | pass | - |
| purejsimage-wasm | jpeg-to-webp-lossy | pass | - |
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
| jimp | lambda-twilio-mms-jpeg-1024 | pass | - |
| jimp | avif-fox-metadata | unsupported | The default Jimp build has no AVIF decoder |
| jimp | avif-fox-full-png | unsupported | The default Jimp build has no AVIF decoder |
| jimp | avif-fox-resize-jpeg | unsupported | The default Jimp build has no AVIF decoder |
| jimp | avif-fox-crop-resize-jpeg | unsupported | The default Jimp build has no AVIF decoder |
| jimp | jpeg-to-avif | unsupported | The default Jimp build has no AVIF encoder |
| jimp | jpeg-progressive-resize-1200 | pass | - |
| jimp | tiff-large-resize-jpeg | pass | - |
| jimp | webp-large-resize-jpeg | unsupported | The default Jimp build has no WebP decoder |
| jimp | webp-lossless-alpha-png | unsupported | The default Jimp build has no WebP decoder |
| jimp | jpeg-to-webp-lossy | unsupported | The default Jimp build has no WebP encoder |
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
| sharp | lambda-twilio-mms-jpeg-1024 | pass | - |
| sharp | avif-fox-metadata | pass | - |
| sharp | avif-fox-full-png | pass | - |
| sharp | avif-fox-resize-jpeg | pass | - |
| sharp | avif-fox-crop-resize-jpeg | pass | - |
| sharp | jpeg-to-avif | pass | - |
| sharp | jpeg-progressive-resize-1200 | pass | - |
| sharp | tiff-large-resize-jpeg | pass | - |
| sharp | webp-large-resize-jpeg | pass | - |
| sharp | webp-lossless-alpha-png | pass | - |
| sharp | jpeg-to-webp-lossy | pass | - |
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
| sharp-single-thread | lambda-twilio-mms-jpeg-1024 | pass | - |
| sharp-single-thread | avif-fox-metadata | pass | - |
| sharp-single-thread | avif-fox-full-png | pass | - |
| sharp-single-thread | avif-fox-resize-jpeg | pass | - |
| sharp-single-thread | avif-fox-crop-resize-jpeg | pass | - |
| sharp-single-thread | jpeg-to-avif | pass | - |
| sharp-single-thread | jpeg-progressive-resize-1200 | pass | - |
| sharp-single-thread | tiff-large-resize-jpeg | pass | - |
| sharp-single-thread | webp-large-resize-jpeg | pass | - |
| sharp-single-thread | webp-lossless-alpha-png | pass | - |
| sharp-single-thread | jpeg-to-webp-lossy | pass | - |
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
| image-js | lambda-twilio-mms-jpeg-1024 | pass | - |
| image-js | avif-fox-metadata | unsupported | image-js 1.7.0 has no AVIF decoder |
| image-js | avif-fox-full-png | unsupported | image-js 1.7.0 has no AVIF decoder |
| image-js | avif-fox-resize-jpeg | unsupported | image-js 1.7.0 has no AVIF decoder |
| image-js | avif-fox-crop-resize-jpeg | unsupported | image-js 1.7.0 has no AVIF decoder |
| image-js | jpeg-to-avif | unsupported | image-js 1.7.0 has no AVIF encoder |
| image-js | jpeg-progressive-resize-1200 | pass | - |
| image-js | tiff-large-resize-jpeg | pass | - |
| image-js | webp-large-resize-jpeg | unsupported | image-js has no WebP decoder |
| image-js | webp-lossless-alpha-png | unsupported | image-js has no WebP decoder |
| image-js | jpeg-to-webp-lossy | unsupported | image-js has no WebP encoder |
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
| imagescript | lambda-twilio-mms-jpeg-1024 | pass | - |
| imagescript | avif-fox-metadata | pass | - |
| imagescript | avif-fox-full-png | pass | - |
| imagescript | avif-fox-resize-jpeg | pass | - |
| imagescript | avif-fox-crop-resize-jpeg | pass | - |
| imagescript | jpeg-to-avif | pass | - |
| imagescript | jpeg-progressive-resize-1200 | pass | - |
| imagescript | tiff-large-resize-jpeg | pass | - |
| imagescript | webp-large-resize-jpeg | pass | - |
| imagescript | webp-lossless-alpha-png | pass | - |
| imagescript | jpeg-to-webp-lossy | pass | - |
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
| jsquash | lambda-twilio-mms-jpeg-1024 | pass | - |
| jsquash | avif-fox-metadata | unsupported | jSquash has no metadata inspection API; decoding all AVIF pixels would not be equivalent |
| jsquash | avif-fox-full-png | pass | - |
| jsquash | avif-fox-resize-jpeg | pass | - |
| jsquash | avif-fox-crop-resize-jpeg | unsupported | jSquash has no public operation for the workflow's exact crop coordinates |
| jsquash | jpeg-to-avif | pass | - |
| jsquash | jpeg-progressive-resize-1200 | pass | - |
| jsquash | tiff-large-resize-jpeg | unsupported | jSquash has no TIFF decoder |
| jsquash | webp-large-resize-jpeg | pass | - |
| jsquash | webp-lossless-alpha-png | pass | - |
| jsquash | jpeg-to-webp-lossy | pass | - |
| jsquash | stress-100mp-downscale | pass | - |

## Performance on workflows supported by every selected engine

| Engine | Workflow | Median wall | p95 wall | Median CPU | Peak RSS | Peak RSS delta | External | ArrayBuffer | Source read | Max decoded block | Quality | Output |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| purejsimage | jpeg-resize-1200 | 404.5 ms | 418.8 ms | 457.1 ms | 114.1 MiB | 4.7 MiB | 15.0 MiB | 8.0 MiB | - MiB | - MiB | 30.16 dB | 0.3 MiB |
| purejsimage | png-resize-1000 | 248.0 ms | 260.2 ms | 370.1 ms | 120.6 MiB | 2.7 MiB | 20.3 MiB | 13.3 MiB | - MiB | - MiB | exact | 0.0 MiB |
| purejsimage | png-alpha-resize | 29.9 ms | 32.0 ms | 41.8 ms | 101.4 MiB | 2.7 MiB | 10.2 MiB | 3.1 MiB | - MiB | - MiB | 48.39 dB | 0.0 MiB |
| purejsimage | jpeg-to-png | 124.2 ms | 127.5 ms | 209.2 ms | 112.0 MiB | 6.4 MiB | 16.0 MiB | 8.7 MiB | - MiB | - MiB | 56.21 dB | 1.6 MiB |
| purejsimage | lambda-twilio-mms-jpeg-1024 | 401.2 ms | 584.3 ms | 458.1 ms | 113.8 MiB | 6.0 MiB | 14.8 MiB | 7.8 MiB | - MiB | - MiB | - | 0.2 MiB |
| purejsimage | jpeg-progressive-resize-1200 | 563.2 ms | 590.8 ms | 668.3 ms | 147.1 MiB | 40.6 MiB | 48.1 MiB | 41.0 MiB | - MiB | - MiB | 30.30 dB | 0.3 MiB |
| purejsimage | stress-100mp-downscale | 750.1 ms | 772.8 ms | 1004.9 ms | 146.6 MiB | 36.2 MiB | 48.9 MiB | 41.9 MiB | - MiB | - MiB | 57.84 dB | 0.0 MiB |
| purejsimage-wasm | jpeg-resize-1200 | 162.7 ms | 193.0 ms | 167.5 ms | 109.0 MiB | 2.5 MiB | 13.9 MiB | 6.9 MiB | - MiB | - MiB | 30.16 dB | 0.3 MiB |
| purejsimage-wasm | png-resize-1000 | 206.5 ms | 212.2 ms | 277.3 ms | 149.0 MiB | 2.7 MiB | 20.6 MiB | 13.6 MiB | - MiB | - MiB | exact | 0.0 MiB |
| purejsimage-wasm | png-alpha-resize | 13.5 ms | 14.4 ms | 24.8 ms | 101.7 MiB | 1.8 MiB | 9.0 MiB | 1.9 MiB | - MiB | - MiB | 48.39 dB | 0.0 MiB |
| purejsimage-wasm | jpeg-to-png | 64.8 ms | 76.6 ms | 95.9 ms | 108.0 MiB | 4.8 MiB | 16.4 MiB | 9.1 MiB | - MiB | - MiB | 56.21 dB | 1.6 MiB |
| purejsimage-wasm | lambda-twilio-mms-jpeg-1024 | 166.7 ms | 236.9 ms | 171.1 ms | 109.2 MiB | 2.6 MiB | 13.6 MiB | 6.5 MiB | - MiB | - MiB | - | 0.2 MiB |
| purejsimage-wasm | jpeg-progressive-resize-1200 | 241.7 ms | 259.4 ms | 262.0 ms | 144.6 MiB | 39.1 MiB | 46.4 MiB | 39.3 MiB | - MiB | - MiB | 30.30 dB | 0.3 MiB |
| purejsimage-wasm | stress-100mp-downscale | 620.6 ms | 1074.3 ms | 840.6 ms | 135.9 MiB | 23.6 MiB | 32.4 MiB | 25.4 MiB | - MiB | - MiB | 57.84 dB | 0.0 MiB |
| jimp | jpeg-resize-1200 | 739.8 ms | 741.3 ms | 930.1 ms | 244.2 MiB | 125.6 MiB | 23.2 MiB | 16.1 MiB | - MiB | - MiB | 31.54 dB | 0.3 MiB |
| jimp | png-resize-1000 | 629.5 ms | 676.7 ms | 758.1 ms | 404.7 MiB | 279.1 MiB | 304.2 MiB | 297.1 MiB | - MiB | - MiB | 57.57 dB | 1.1 MiB |
| jimp | png-alpha-resize | 57.3 ms | 60.9 ms | 111.0 ms | 126.7 MiB | 17.3 MiB | 26.9 MiB | 19.8 MiB | - MiB | - MiB | 66.18 dB | 0.0 MiB |
| jimp | jpeg-to-png | 467.1 ms | 502.9 ms | 586.8 ms | 177.5 MiB | 63.3 MiB | 77.6 MiB | 70.2 MiB | - MiB | - MiB | 55.05 dB | 1.6 MiB |
| jimp | lambda-twilio-mms-jpeg-1024 | 939.7 ms | 958.2 ms | 1158.7 ms | 237.4 MiB | 114.1 MiB | 23.3 MiB | 16.2 MiB | - MiB | - MiB | - | 0.2 MiB |
| jimp | jpeg-progressive-resize-1200 | 920.9 ms | 929.4 ms | 1119.7 ms | 265.7 MiB | 143.8 MiB | 21.8 MiB | 14.7 MiB | - MiB | - MiB | 31.71 dB | 0.3 MiB |
| jimp | stress-100mp-downscale | 1833.2 ms | 2992.9 ms | 2035.3 ms | 885.8 MiB | 767.3 MiB | 573.8 MiB | 566.7 MiB | - MiB | - MiB | exact | 0.3 MiB |
| sharp | jpeg-resize-1200 | 68.0 ms | 72.9 ms | 77.6 ms | 137.0 MiB | 16.2 MiB | 12.5 MiB | 4.8 MiB | - MiB | - MiB | 30.15 dB | 0.3 MiB |
| sharp | png-resize-1000 | 287.6 ms | 367.6 ms | 341.0 ms | 185.5 MiB | 39.0 MiB | 21.3 MiB | 9.2 MiB | - MiB | - MiB | 41.11 dB | 2.5 MiB |
| sharp | png-alpha-resize | 11.8 ms | 12.2 ms | 13.1 ms | 116.2 MiB | 8.6 MiB | 7.4 MiB | 0.3 MiB | - MiB | - MiB | 47.43 dB | 0.0 MiB |
| sharp | jpeg-to-png | 70.1 ms | 70.5 ms | 77.9 ms | 123.3 MiB | 11.4 MiB | 12.3 MiB | 0.3 MiB | - MiB | - MiB | 55.05 dB | 2.3 MiB |
| sharp | lambda-twilio-mms-jpeg-1024 | 64.0 ms | 64.4 ms | 70.5 ms | 132.7 MiB | 14.4 MiB | 12.3 MiB | 4.8 MiB | - MiB | - MiB | - | 0.2 MiB |
| sharp | jpeg-progressive-resize-1200 | 175.9 ms | 178.3 ms | 182.5 ms | 203.0 MiB | 50.5 MiB | 10.7 MiB | 3.0 MiB | - MiB | - MiB | 30.29 dB | 0.3 MiB |
| sharp | stress-100mp-downscale | 716.1 ms | 736.7 ms | 743.9 ms | 199.7 MiB | 83.4 MiB | 26.5 MiB | 18.0 MiB | - MiB | - MiB | 54.63 dB | 1.5 MiB |
| sharp-single-thread | jpeg-resize-1200 | 68.6 ms | 78.3 ms | 79.0 ms | 137.3 MiB | 16.2 MiB | 12.5 MiB | 4.8 MiB | - MiB | - MiB | 30.15 dB | 0.3 MiB |
| sharp-single-thread | png-resize-1000 | 284.5 ms | 285.3 ms | 333.9 ms | 186.0 MiB | 38.9 MiB | 21.3 MiB | 9.2 MiB | - MiB | - MiB | 41.11 dB | 2.5 MiB |
| sharp-single-thread | png-alpha-resize | 15.7 ms | 25.9 ms | 17.1 ms | 118.2 MiB | 8.4 MiB | 7.4 MiB | 0.3 MiB | - MiB | - MiB | 47.43 dB | 0.0 MiB |
| sharp-single-thread | jpeg-to-png | 77.0 ms | 83.2 ms | 86.8 ms | 124.4 MiB | 11.4 MiB | 12.3 MiB | 0.3 MiB | - MiB | - MiB | 55.05 dB | 2.3 MiB |
| sharp-single-thread | lambda-twilio-mms-jpeg-1024 | 65.1 ms | 67.3 ms | 71.6 ms | 133.0 MiB | 14.4 MiB | 12.3 MiB | 4.8 MiB | - MiB | - MiB | - | 0.2 MiB |
| sharp-single-thread | jpeg-progressive-resize-1200 | 163.8 ms | 172.4 ms | 174.3 ms | 202.5 MiB | 50.6 MiB | 10.7 MiB | 3.0 MiB | - MiB | - MiB | 30.29 dB | 0.3 MiB |
| sharp-single-thread | stress-100mp-downscale | 681.1 ms | 747.2 ms | 719.1 ms | 200.1 MiB | 83.4 MiB | 26.5 MiB | 18.0 MiB | - MiB | - MiB | 54.63 dB | 1.5 MiB |
| image-js | jpeg-resize-1200 | 1071.4 ms | 1103.2 ms | 1387.1 ms | 529.4 MiB | 218.6 MiB | 124.4 MiB | 117.4 MiB | - MiB | - MiB | 20.36 dB | 0.4 MiB |
| image-js | png-resize-1000 | 800.8 ms | 1046.0 ms | 993.4 ms | 282.0 MiB | 150.6 MiB | 33.4 MiB | 26.4 MiB | - MiB | - MiB | 23.46 dB | 1.6 MiB |
| image-js | png-alpha-resize | 81.7 ms | 83.5 ms | 167.7 ms | 131.9 MiB | 19.7 MiB | 22.1 MiB | 15.1 MiB | - MiB | - MiB | 31.94 dB | 0.0 MiB |
| image-js | jpeg-to-png | 686.8 ms | 691.2 ms | 858.2 ms | 300.6 MiB | 126.5 MiB | 117.7 MiB | 110.4 MiB | - MiB | - MiB | exact | 2.4 MiB |
| image-js | lambda-twilio-mms-jpeg-1024 | 984.5 ms | 1052.1 ms | 1280.3 ms | 502.4 MiB | 208.4 MiB | 123.2 MiB | 116.2 MiB | - MiB | - MiB | - | 0.3 MiB |
| image-js | jpeg-progressive-resize-1200 | 1216.9 ms | 1360.2 ms | 1486.0 ms | 410.0 MiB | 143.6 MiB | 115.1 MiB | 108.0 MiB | - MiB | - MiB | 20.34 dB | 0.4 MiB |
| image-js | stress-100mp-downscale | 3242.2 ms | 4313.0 ms | 3562.2 ms | 1277.7 MiB | 1155.2 MiB | 43.0 MiB | 36.0 MiB | - MiB | - MiB | 31.63 dB | 1.2 MiB |
| imagescript | jpeg-resize-1200 | 510.9 ms | 526.4 ms | 634.5 ms | 209.0 MiB | 98.4 MiB | 68.4 MiB | 61.4 MiB | - MiB | - MiB | 30.19 dB | 0.3 MiB |
| imagescript | png-resize-1000 | 439.8 ms | 499.1 ms | 502.2 ms | 210.4 MiB | 96.2 MiB | 70.0 MiB | 63.0 MiB | - MiB | - MiB | 34.54 dB | 0.1 MiB |
| imagescript | png-alpha-resize | 44.0 ms | 44.4 ms | 80.2 ms | 111.6 MiB | 5.4 MiB | 12.6 MiB | 5.6 MiB | - MiB | - MiB | 47.19 dB | 0.0 MiB |
| imagescript | jpeg-to-png | 318.0 ms | 351.7 ms | 598.6 ms | 177.2 MiB | 29.8 MiB | 78.4 MiB | 71.1 MiB | - MiB | - MiB | 55.05 dB | 1.6 MiB |
| imagescript | lambda-twilio-mms-jpeg-1024 | 468.8 ms | 471.3 ms | 585.6 ms | 185.5 MiB | 73.7 MiB | 65.5 MiB | 58.5 MiB | - MiB | - MiB | - | 0.2 MiB |
| imagescript | jpeg-progressive-resize-1200 | 656.8 ms | 699.0 ms | 843.5 ms | 242.7 MiB | 129.2 MiB | 94.2 MiB | 87.2 MiB | - MiB | - MiB | 30.24 dB | 0.3 MiB |
| imagescript | stress-100mp-downscale | 888.0 ms | 1648.7 ms | 965.0 ms | 579.8 MiB | 464.6 MiB | 418.4 MiB | 29.1 MiB | - MiB | - MiB | 53.28 dB | 0.0 MiB |
| jsquash | jpeg-resize-1200 | 894.8 ms | 945.3 ms | 920.0 ms | 581.1 MiB | 52.2 MiB | 112.6 MiB | 105.6 MiB | - MiB | - MiB | 28.65 dB | 0.3 MiB |
| jsquash | png-resize-1000 | 614.6 ms | 619.8 ms | 615.3 ms | 510.2 MiB | 47.3 MiB | 76.7 MiB | 69.7 MiB | - MiB | - MiB | 36.67 dB | 1.4 MiB |
| jsquash | png-alpha-resize | 54.3 ms | 57.6 ms | 67.2 ms | 124.9 MiB | 0.6 MiB | 10.8 MiB | 3.8 MiB | - MiB | - MiB | 47.73 dB | 0.2 MiB |
| jsquash | jpeg-to-png | 104.2 ms | 106.8 ms | 105.8 ms | 198.3 MiB | 24.5 MiB | 56.5 MiB | 49.2 MiB | - MiB | - MiB | 55.05 dB | 2.3 MiB |
| jsquash | lambda-twilio-mms-jpeg-1024 | 814.5 ms | 825.5 ms | 828.8 ms | 558.9 MiB | 46.4 MiB | 111.4 MiB | 104.3 MiB | - MiB | - MiB | - | 0.2 MiB |
| jsquash | jpeg-progressive-resize-1200 | 986.7 ms | 999.6 ms | 1002.3 ms | 606.2 MiB | 50.8 MiB | 109.0 MiB | 102.0 MiB | - MiB | - MiB | 28.71 dB | 0.3 MiB |
| jsquash | stress-100mp-downscale | 9143.8 ms | 10922.4 ms | 9213.9 ms | 2995.9 MiB | 2869.6 MiB | 429.2 MiB | 422.1 MiB | - MiB | - MiB | 40.26 dB | 1.1 MiB |

## Startup and npm package size

| Engine | Import | RSS after import | First JPEG metadata | First JPEG resize | npm package (unpacked) | Production packages |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| purejsimage | 33.0 ms | 97.8 MiB | 1.9 ms (pass) | 417.5 ms (pass) | 11.8 MiB | 1 |
| purejsimage-wasm | 32.7 ms | 98.5 MiB | 2.0 ms (pass) | 304.9 ms (pass) | 11.8 MiB | 1 |
| jimp | 134.1 ms | 113.4 MiB | 1080.8 ms (pass) | 888.7 ms (pass) | 17.1 MiB | 60 |
| sharp | 25.4 ms | 104.0 MiB | 2.1 ms (pass) | 72.5 ms (pass) | 19.4 MiB | 6 |
| sharp-single-thread | 26.9 ms | 103.7 MiB | 5.1 ms (pass) | 69.0 ms (pass) | 19.4 MiB | 6 |
| image-js | 145.0 ms | 114.6 MiB | 3384.8 ms (pass) | 970.2 ms (pass) | 17.0 MiB | 46 |
| imagescript | 234.8 ms | 105.6 MiB | 0.6 ms (pass) | 559.6 ms (pass) | 2.6 MiB | 1 |
| jsquash | 13.6 ms | 94.8 MiB | - ms (unsupported) | 1765.8 ms (pass) | 9.8 MiB | 6 |

The `npm package (unpacked)` value is the byte size after npm extracts what it publishes, not the compressed `.tgz` download size. It includes every package required by an engine and the production dependencies present for this platform, including jSquash codec/resize packages and Sharp platform packages. Exact package lists are recorded in JSON; run `npm pack --dry-run --json` for tarball size.

A timing only counts when output validation passes. Input file reads, worker startup, warmups, output validation, and quality measurement are outside warm workflow timings. Startup measurements use a separate fresh process for each engine.

Quality is premultiplied-RGBA PSNR against an independently decoded exact-area reference. `exact` means every compared channel matched. Resize timings use the engine-default kernels identified above, so cross-kernel rows are default-experience rather than matched-quality comparisons. Lossy encoder quality scales are not calibrated; the quality column makes that difference visible but does not by itself turn equal API quality settings into a matched-quality size study.

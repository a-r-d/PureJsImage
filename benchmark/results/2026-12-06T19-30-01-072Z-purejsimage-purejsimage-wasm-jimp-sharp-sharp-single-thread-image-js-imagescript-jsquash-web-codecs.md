# Benchmark result

Created: 2026-12-06T19:30:01.072Z

Profile: `web-codecs`

Environment: Linux 7.0.0-44-generic, x64, Node v24.16.0, Intel(R) Core(TM) i7-10700 CPU @ 2.90GHz, 16 logical CPUs

## Engine versions

| Engine | Version | Implementation |
| --- | --- | --- |
| purejsimage | 0.19.0 (workspace) | pure-javascript |
| purejsimage-wasm | 0.19.0 (workspace WASM) | webassembly |
| jimp | 1.7.0 | pure-javascript |
| sharp | 0.35.5 | native |
| sharp-single-thread | 0.35.5 | native-single-thread |
| image-js | 1.7.0 | pure-javascript |
| imagescript | 4.0.0 | pure-javascript |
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
| jimp | avif-fox-metadata | unsupported | Jimp 1.7.0 has no AVIF decoder |
| jimp | avif-fox-full-png | unsupported | Jimp 1.7.0 has no AVIF decoder |
| jimp | avif-fox-resize-jpeg | unsupported | Jimp 1.7.0 has no AVIF decoder |
| jimp | avif-fox-crop-resize-jpeg | unsupported | Jimp 1.7.0 has no AVIF decoder |
| jimp | jpeg-to-avif | unsupported | Jimp 1.7.0 has no AVIF encoder |
| jimp | jpeg-progressive-resize-1200 | pass | - |
| jimp | tiff-large-resize-jpeg | pass | - |
| jimp | webp-large-resize-jpeg | unsupported | Jimp 1.7.0 has no WebP decoder |
| jimp | webp-lossless-alpha-png | unsupported | Jimp 1.7.0 has no WebP decoder |
| jimp | jpeg-to-webp-lossy | unsupported | Jimp 1.7.0 has no WebP encoder |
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
| purejsimage | jpeg-resize-1200 | 342.2 ms | 342.5 ms | 450.4 ms | 107.8 MiB | 7.2 MiB | 16.5 MiB | 6.9 MiB | - MiB | - MiB | 30.02 dB | 0.3 MiB |
| purejsimage | png-resize-1000 | 272.5 ms | 276.2 ms | 430.4 ms | 143.8 MiB | 3.1 MiB | 20.1 MiB | 10.6 MiB | - MiB | - MiB | exact | 0.0 MiB |
| purejsimage | png-alpha-resize | 40.8 ms | 41.4 ms | 76.3 ms | 103.0 MiB | 9.4 MiB | 13.4 MiB | 3.9 MiB | - MiB | - MiB | 48.39 dB | 0.0 MiB |
| purejsimage | jpeg-to-png | 185.2 ms | 203.5 ms | 273.8 ms | 104.7 MiB | 9.8 MiB | 17.3 MiB | 7.8 MiB | - MiB | - MiB | 56.21 dB | 1.6 MiB |
| purejsimage | lambda-twilio-mms-jpeg-1024 | 334.9 ms | 346.6 ms | 447.0 ms | 107.4 MiB | 7.7 MiB | 16.3 MiB | 6.8 MiB | - MiB | - MiB | - | 0.2 MiB |
| purejsimage | jpeg-progressive-resize-1200 | 476.8 ms | 489.7 ms | 621.8 ms | 139.8 MiB | 43.0 MiB | 48.8 MiB | 39.2 MiB | - MiB | - MiB | 30.18 dB | 0.3 MiB |
| purejsimage | stress-100mp-downscale | 905.3 ms | 937.1 ms | 1416.5 ms | 170.4 MiB | 63.3 MiB | 36.0 MiB | 26.5 MiB | - MiB | - MiB | 57.84 dB | 0.0 MiB |
| purejsimage-wasm | jpeg-resize-1200 | 104.4 ms | 104.4 ms | 106.3 ms | 101.0 MiB | 3.6 MiB | 19.7 MiB | 8.8 MiB | - MiB | - MiB | 30.02 dB | 0.3 MiB |
| purejsimage-wasm | png-resize-1000 | 192.9 ms | 193.5 ms | 282.5 ms | 130.1 MiB | 3.8 MiB | 21.0 MiB | 10.5 MiB | - MiB | - MiB | exact | 0.0 MiB |
| purejsimage-wasm | png-alpha-resize | 11.0 ms | 11.2 ms | 18.3 ms | 93.4 MiB | 1.8 MiB | 12.2 MiB | 1.7 MiB | - MiB | - MiB | 48.39 dB | 0.0 MiB |
| purejsimage-wasm | jpeg-to-png | 89.6 ms | 92.0 ms | 131.8 ms | 114.1 MiB | 3.4 MiB | 17.7 MiB | 6.9 MiB | - MiB | - MiB | 56.21 dB | 1.6 MiB |
| purejsimage-wasm | lambda-twilio-mms-jpeg-1024 | 100.2 ms | 100.9 ms | 101.9 ms | 99.8 MiB | 3.7 MiB | 18.7 MiB | 7.9 MiB | - MiB | - MiB | - | 0.2 MiB |
| purejsimage-wasm | jpeg-progressive-resize-1200 | 179.0 ms | 179.3 ms | 191.4 ms | 134.1 MiB | 38.6 MiB | 51.1 MiB | 40.1 MiB | - MiB | - MiB | 30.18 dB | 0.3 MiB |
| purejsimage-wasm | stress-100mp-downscale | 628.0 ms | 639.6 ms | 1001.7 ms | 142.6 MiB | 35.3 MiB | 31.8 MiB | 21.1 MiB | - MiB | - MiB | 57.84 dB | 0.0 MiB |
| jimp | jpeg-resize-1200 | 1340.9 ms | 1348.9 ms | 1650.3 ms | 569.3 MiB | 270.2 MiB | 27.6 MiB | 17.8 MiB | - MiB | - MiB | 32.60 dB | 0.4 MiB |
| jimp | png-resize-1000 | 872.0 ms | 876.7 ms | 981.1 ms | 301.2 MiB | 152.9 MiB | 124.9 MiB | 115.1 MiB | - MiB | - MiB | 76.83 dB | 0.7 MiB |
| jimp | png-alpha-resize | 64.7 ms | 70.0 ms | 117.8 ms | 118.3 MiB | 9.3 MiB | 22.0 MiB | 12.2 MiB | - MiB | - MiB | 98.86 dB | 0.0 MiB |
| jimp | jpeg-to-png | 662.1 ms | 669.6 ms | 783.8 ms | 259.7 MiB | 77.9 MiB | 109.1 MiB | 99.3 MiB | - MiB | - MiB | exact | 2.0 MiB |
| jimp | lambda-twilio-mms-jpeg-1024 | 1407.5 ms | 1415.5 ms | 1734.3 ms | 584.4 MiB | 301.1 MiB | 131.2 MiB | 121.5 MiB | - MiB | - MiB | - | 0.3 MiB |
| jimp | jpeg-progressive-resize-1200 | 1528.4 ms | 1546.0 ms | 1809.4 ms | 496.7 MiB | 243.1 MiB | 21.2 MiB | 11.4 MiB | - MiB | - MiB | 32.76 dB | 0.4 MiB |
| jimp | stress-100mp-downscale | 3712.7 ms | 3726.5 ms | 3859.3 ms | 1264.5 MiB | 1151.8 MiB | 578.4 MiB | 568.6 MiB | - MiB | - MiB | exact | 0.3 MiB |
| sharp | jpeg-resize-1200 | 67.7 ms | 68.3 ms | 76.0 ms | 131.8 MiB | 16.4 MiB | 14.8 MiB | 4.6 MiB | - MiB | - MiB | 30.15 dB | 0.3 MiB |
| sharp | png-resize-1000 | 255.3 ms | 257.0 ms | 297.8 ms | 170.8 MiB | 36.6 MiB | 23.6 MiB | 9.0 MiB | - MiB | - MiB | 41.11 dB | 2.5 MiB |
| sharp | png-alpha-resize | 11.7 ms | 11.8 ms | 12.6 ms | 111.8 MiB | 8.9 MiB | 9.7 MiB | 0.1 MiB | - MiB | - MiB | 47.43 dB | 0.0 MiB |
| sharp | jpeg-to-png | 61.6 ms | 61.8 ms | 69.8 ms | 114.1 MiB | 9.8 MiB | 14.6 MiB | 0.3 MiB | - MiB | - MiB | 55.05 dB | 2.3 MiB |
| sharp | lambda-twilio-mms-jpeg-1024 | 65.0 ms | 65.3 ms | 71.1 ms | 131.1 MiB | 14.7 MiB | 14.6 MiB | 4.6 MiB | - MiB | - MiB | - | 0.2 MiB |
| sharp | jpeg-progressive-resize-1200 | 136.9 ms | 137.3 ms | 144.8 ms | 198.7 MiB | 50.7 MiB | 13.0 MiB | 2.8 MiB | - MiB | - MiB | 30.29 dB | 0.3 MiB |
| sharp | stress-100mp-downscale | 629.2 ms | 633.4 ms | 664.5 ms | 195.3 MiB | 83.7 MiB | 28.8 MiB | 17.7 MiB | - MiB | - MiB | 54.63 dB | 1.5 MiB |
| sharp-single-thread | jpeg-resize-1200 | 67.1 ms | 67.3 ms | 75.3 ms | 134.9 MiB | 16.5 MiB | 14.8 MiB | 4.6 MiB | - MiB | - MiB | 30.15 dB | 0.3 MiB |
| sharp-single-thread | png-resize-1000 | 255.8 ms | 256.3 ms | 298.1 ms | 179.9 MiB | 37.0 MiB | 23.6 MiB | 9.0 MiB | - MiB | - MiB | 41.11 dB | 2.5 MiB |
| sharp-single-thread | png-alpha-resize | 11.8 ms | 11.9 ms | 12.7 ms | 114.5 MiB | 8.4 MiB | 9.7 MiB | 0.1 MiB | - MiB | - MiB | 47.43 dB | 0.0 MiB |
| sharp-single-thread | jpeg-to-png | 60.9 ms | 62.4 ms | 69.2 ms | 114.0 MiB | 9.7 MiB | 14.6 MiB | 0.3 MiB | - MiB | - MiB | 55.05 dB | 2.3 MiB |
| sharp-single-thread | lambda-twilio-mms-jpeg-1024 | 65.0 ms | 65.4 ms | 71.0 ms | 128.0 MiB | 14.9 MiB | 14.6 MiB | 4.6 MiB | - MiB | - MiB | - | 0.2 MiB |
| sharp-single-thread | jpeg-progressive-resize-1200 | 135.5 ms | 137.2 ms | 143.4 ms | 197.9 MiB | 50.6 MiB | 13.0 MiB | 2.8 MiB | - MiB | - MiB | 30.29 dB | 0.3 MiB |
| sharp-single-thread | stress-100mp-downscale | 617.6 ms | 624.9 ms | 651.0 ms | 195.2 MiB | 83.7 MiB | 28.8 MiB | 17.7 MiB | - MiB | - MiB | 54.63 dB | 1.5 MiB |
| image-js | jpeg-resize-1200 | 1025.3 ms | 1025.3 ms | 1329.7 ms | 562.5 MiB | 260.0 MiB | 126.7 MiB | 117.2 MiB | - MiB | - MiB | 20.36 dB | 0.4 MiB |
| image-js | png-resize-1000 | 724.0 ms | 725.7 ms | 865.2 ms | 328.2 MiB | 204.3 MiB | 35.7 MiB | 26.2 MiB | - MiB | - MiB | 23.46 dB | 1.6 MiB |
| image-js | png-alpha-resize | 80.6 ms | 81.3 ms | 132.9 ms | 115.4 MiB | 17.1 MiB | 22.4 MiB | 12.8 MiB | - MiB | - MiB | 31.94 dB | 0.0 MiB |
| image-js | jpeg-to-png | 674.8 ms | 687.9 ms | 828.7 ms | 299.2 MiB | 126.1 MiB | 112.0 MiB | 102.4 MiB | - MiB | - MiB | exact | 2.4 MiB |
| image-js | lambda-twilio-mms-jpeg-1024 | 987.2 ms | 988.2 ms | 1277.7 ms | 556.7 MiB | 271.9 MiB | 125.5 MiB | 115.9 MiB | - MiB | - MiB | - | 0.3 MiB |
| image-js | jpeg-progressive-resize-1200 | 1150.4 ms | 1158.3 ms | 1390.7 ms | 461.6 MiB | 203.7 MiB | 117.4 MiB | 107.8 MiB | - MiB | - MiB | 20.34 dB | 0.4 MiB |
| image-js | stress-100mp-downscale | 1876.0 ms | 1883.9 ms | 2153.0 ms | 1267.3 MiB | 1153.5 MiB | 45.4 MiB | 35.8 MiB | - MiB | - MiB | 31.63 dB | 1.2 MiB |
| imagescript | jpeg-resize-1200 | 524.0 ms | 541.8 ms | 622.0 ms | 202.4 MiB | 99.3 MiB | 98.3 MiB | 88.6 MiB | - MiB | - MiB | 30.19 dB | 0.3 MiB |
| imagescript | png-resize-1000 | 483.2 ms | 487.6 ms | 544.0 ms | 286.1 MiB | 141.2 MiB | 117.6 MiB | 107.8 MiB | - MiB | - MiB | 34.54 dB | 0.1 MiB |
| imagescript | png-alpha-resize | 37.3 ms | 39.5 ms | 66.7 ms | 107.6 MiB | 3.9 MiB | 18.5 MiB | 8.8 MiB | - MiB | - MiB | 47.19 dB | 0.0 MiB |
| imagescript | jpeg-to-png | 482.3 ms | 484.6 ms | 560.7 ms | 161.9 MiB | 25.1 MiB | 76.8 MiB | 67.0 MiB | - MiB | - MiB | 55.05 dB | 1.6 MiB |
| imagescript | lambda-twilio-mms-jpeg-1024 | 495.2 ms | 499.9 ms | 593.6 ms | 195.4 MiB | 92.1 MiB | 67.9 MiB | 58.2 MiB | - MiB | - MiB | - | 0.2 MiB |
| imagescript | jpeg-progressive-resize-1200 | 716.5 ms | 716.9 ms | 825.8 ms | 202.0 MiB | 100.5 MiB | 68.9 MiB | 59.1 MiB | - MiB | - MiB | 30.24 dB | 0.3 MiB |
| imagescript | stress-100mp-downscale | 1197.0 ms | 1247.5 ms | 1363.5 ms | 1263.4 MiB | 1155.5 MiB | 420.1 MiB | 410.3 MiB | - MiB | - MiB | 53.28 dB | 0.0 MiB |
| jsquash | jpeg-resize-1200 | 1084.7 ms | 1091.1 ms | 1094.5 ms | 578.7 MiB | 47.6 MiB | 500.3 MiB | 105.4 MiB | - MiB | - MiB | 28.65 dB | 0.3 MiB |
| jsquash | png-resize-1000 | 809.8 ms | 817.8 ms | 810.2 ms | 510.9 MiB | 47.4 MiB | 426.9 MiB | 69.4 MiB | - MiB | - MiB | 36.67 dB | 1.4 MiB |
| jsquash | png-alpha-resize | 65.5 ms | 65.9 ms | 71.5 ms | 125.1 MiB | 0.8 MiB | 41.1 MiB | 3.6 MiB | - MiB | - MiB | 47.73 dB | 0.2 MiB |
| jsquash | jpeg-to-png | 92.4 ms | 92.6 ms | 93.7 ms | 195.9 MiB | 24.5 MiB | 118.9 MiB | 49.2 MiB | - MiB | - MiB | 55.05 dB | 2.3 MiB |
| jsquash | lambda-twilio-mms-jpeg-1024 | 949.1 ms | 951.5 ms | 961.7 ms | 558.4 MiB | 46.4 MiB | 432.3 MiB | 58.1 MiB | - MiB | - MiB | - | 0.2 MiB |
| jsquash | jpeg-progressive-resize-1200 | 1145.4 ms | 1150.4 ms | 1157.7 ms | 606.1 MiB | 51.0 MiB | 527.4 MiB | 101.7 MiB | - MiB | - MiB | 28.71 dB | 0.3 MiB |
| jsquash | stress-100mp-downscale | 6807.5 ms | 6813.1 ms | 6944.7 ms | 2993.7 MiB | 2869.3 MiB | 2914.2 MiB | 421.9 MiB | - MiB | - MiB | 40.26 dB | 1.1 MiB |

## Startup and npm package size

| Engine | Import | RSS after import | First JPEG metadata | First JPEG resize | npm package (unpacked) | Production packages |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| purejsimage | 27.5 ms | 94.6 MiB | 1.9 ms (pass) | 378.9 ms (pass) | 10.1 MiB | 1 |
| purejsimage-wasm | 33.9 ms | 94.3 MiB | 1.9 ms (pass) | 133.1 ms (pass) | 10.1 MiB | 1 |
| jimp | 89.5 ms | 99.4 MiB | 2322.4 ms (pass) | 1306.3 ms (pass) | 31.2 MiB | 64 |
| sharp | 25.8 ms | 96.0 MiB | 1.8 ms (pass) | 66.6 ms (pass) | 19.4 MiB | 6 |
| sharp-single-thread | 26.5 ms | 96.1 MiB | 1.7 ms (pass) | 67.7 ms (pass) | 19.4 MiB | 6 |
| image-js | 151.5 ms | 107.3 MiB | 2360.2 ms (pass) | 983.6 ms (pass) | 17.0 MiB | 46 |
| imagescript | 78.3 ms | 95.7 MiB | 988.1 ms (pass) | 555.3 ms (pass) | 2.5 MiB | 1 |
| jsquash | 13.1 ms | 87.4 MiB | - ms (unsupported) | 1400.0 ms (pass) | 9.8 MiB | 6 |

The `npm package (unpacked)` value is the byte size after npm extracts what it publishes, not the compressed `.tgz` download size. It includes every package required by an engine and the production dependencies present for this platform, including jSquash codec/resize packages and Sharp platform packages. Exact package lists are recorded in JSON; run `npm pack --dry-run --json` for tarball size.

A timing only counts when output validation passes. Input file reads, worker startup, warmups, output validation, and quality measurement are outside warm workflow timings. Startup measurements use a separate fresh process for each engine.

Quality is premultiplied-RGBA PSNR against an independently decoded exact-area reference. `exact` means every compared channel matched. Resize timings use the engine-default kernels identified above, so cross-kernel rows are default-experience rather than matched-quality comparisons. Lossy encoder quality scales are not calibrated; the quality column makes that difference visible but does not by itself turn equal API quality settings into a matched-quality size study.

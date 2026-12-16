# JPEG XL Modular encode and decode measurements

The baseline is `3bd17277`, which includes the 16-bit multiplier search in
PR #92. These measurements cover the public lossless pipeline in Node.js
26.15.0 on Linux x64. They use two RGB8 images. Different predictors,
group sizes and CPU load can change the results.

Run each command in a fresh process at each revision. Copy
[`measure-modular.ts`](measure-modular.ts) to the same location in the
baseline checkout first.

```sh
node --expose-gc benchmark/jpegxl/measure-modular.ts screen
node --expose-gc benchmark/jpegxl/measure-modular.ts photo
```

The script verifies the source PNG hash and prepares RGB8 before timing.
Encoding starts from borrowed pixels and ends with a Uint8Array. Decoding
includes opening the encoded bytes and reading the full raw image. Every
iteration checks the decoded dimensions, format and pixel hash after timing.
The encoded SHA-256 matched across revisions for both fixtures. FFmpeg
with libjxl also decoded both new streams to the exact source bytes.

## Warm results

Each cell lists the baseline followed by the updated code. Times and
throughput use the median of five trials after two warmups. The script
requests garbage collection twice before each iteration.

| Fixture | Effort | Output bytes | Encode ms | Encode MP/s | Decode ms | Decode MP/s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Workbench screenshot, 1280 × 960 | 1 | 477,252 | 4,305 → 2,838 | 0.29 → 0.43 | 553 → 285 | 2.22 → 4.30 |
| IM26 1030 center crop, 768 × 256 | 3 | 254,876 | 218 → 163 | 0.90 → 1.21 | 128 → 64 | 1.54 → 3.07 |

## First iteration and memory

The first iteration includes lazy JPEG XL module loading. Peak RSS is the
process high-water mark through the first or last round trip. It includes
PNG setup, both codec operations and runtime allocations.

| Fixture | First encode ms | First decode ms | First peak RSS, MiB | Final peak RSS, MiB |
| --- | ---: | ---: | ---: | ---: |
| Workbench screenshot | 4,305 → 2,798 | 599 → 285 | 204 → 174 | 271 → 309 |
| IM26 1030 center crop | 491 → 549 | 153 → 74 | 137 → 134 | 153 → 138 |

The first photo encode took longer and the screenshot's final peak RSS rose
in this run. Separate encoder measurements for the screenshot recorded the
same peak of 60,018,750 bytes in encoder-owned buffers on both revisions.
The process figures vary with garbage collection and allocator reuse.

The [working limit tests](../../tests/jpegxl-multipliers.test.ts) cover
a separate 256 × 192 gray16 input with 12-bit values stored in the upper
bits. At effort 5 the peak tracked by the encoder dropped from 1,958,064 to
1,911,009 bytes. With a 1,920,000-byte limit the output shrank from 101,356
to 78,298 bytes. Both streams preserve all samples. A larger 320 × 256 input
also checks the fallback when the multiplier trial still exceeds the limit.

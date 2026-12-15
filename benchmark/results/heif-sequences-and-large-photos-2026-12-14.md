# HEIC sequences and large phone photos

The [Imazen HEIC run](imazen-heic-conformance.md) uses the CI corpus revision
`28205bbc5cf40364d012c462240ba28143373d67` and the normal 30-second limit,
512 MiB V8 heap and two workers. The decoder passed 148 of 154 valid
files, up from 129 at the start and 144 after the first sequence changes.
C041, C044, MIAF002 and lightning_mini.heif now pass. Four multilayer files,
one Brotli file and one row-compressed file returned structured unsupported
errors. Of the 13 invalid or edge-case files, 12 were rejected
safely. The library recognized `wrong_format.heic` as JPEG and decoded it with
the JPEG codec. There were no timeouts, crashes or invalid outputs.

## Sequence coverage

The corpus runner opens the default image. It can be a still cover or the
first visible frame. All ten files in the Nokia sequence group pass this
check. Full playback has a narrower scope.

| Nokia files | Additional checks |
| --- | --- |
| C026 | All eight decoded YUV frames matched FFmpeg. Resized APNG had eight 20 ms frames. |
| C032 | All eight thumbnail YUV frames matched FFmpeg. Resized thumbnail APNG had eight 100 ms frames. |
| C036, C038 | Playback reported three plays and infinite looping respectively. |
| C037 | APNG contained twelve 100 ms frames. The final four matched the first four. |
| C027, C028 | All 16 frames in each matched FFmpeg. Each APNG frame lasted 20 ms. |
| C041 | A hidden IDR supplies the reference for eight visible P pictures. APNG contains eight 100 ms frames. |
| C046 | The burst uses the IDR cover as the reference. APNG contains four 20 ms frames. |
| MIAF006 | All three frames matched FFmpeg. Each APNG frame lasted 1,000 ms. |
| C029, C030 | Individual samples available. Playback rejects the unsupported edit lists. |

For C026, C032 and C037 we resized to width 96 and compared the RGBA hashes
of APNG frames 0, 1 and 7 with individually selected frames after the same
resize. All matched. Run `npm test -- tests/heif-sequence.test.ts tests/hevc-sequence.test.ts`
for the small, self-contained FFmpeg reference cases. The Nokia photos stay
outside the repository.

## Independent pixel checks

FFmpeg 7.1.5 decoded the original HEVC parameter sets and length-prefixed
samples converted to Annex B, with `-fps_mode passthrough -f rawvideo`.
For C044 the IDR item precedes the predicted primary. For C046 the IDR
cover precedes the four track samples. We compared the cropped Y, U and V
planes in order, including the hidden reference in C041.

All 51 pictures in C027, C028, C041, C044, C046 and MIAF006 matched byte
for byte. MIAF002 also matched all 10-bit YUV samples at 2048 × 2048.
For the five timed files above, we exported APNG at width 96 and compared
the first, second and last frames against direct selection with the same
resize. All 15 RGBA hashes matched. The tests in `tests/heif-sequence.test.ts`
also cover a chain where the third picture depends on the second.

The legacy `lightning_mini.heif` rendered within five RGB levels of FFmpeg
(normalized RGB RMSE 0.00378). libheif 1.23.2 rejected its older header.
With only the dimension and length flags repacked for the current syntax,
libheif rendered the same payload at 0.00224 RMSE against our output.
Our legacy and current header paths returned identical pixels.

## Large-photo pixel accuracy

Adaptive quantization can give neighboring blocks different filter strengths.
The decoder now records the quantizer for each coding block. Earlier blocks
with no residual keep their predicted value. This corrects small differences
in the previous performance measurements. For each photo, we decoded all
primary tiles with FFmpeg and compared the planes before color conversion.

| Input | YUV samples | Differences before | Peak error before | Differences after |
| --- | ---: | ---: | ---: | ---: |
| image1.heic | 18,874,368 | 167,989 | 2 | 0 |
| image2.heic | 13,762,560 | 364,825 | 3 | 0 |
| image3.heic | 21,233,664 | 617,517 | 2 | 0 |
| image4.heic | 499,800 | 1,881 | 2 | 0 |
| iPhone 12 Pro greyhounds | 18,874,368 | 530,370 | 3 | 0 |
| iPhone thumbnail | 115,200 | 3,407 | 3 | 0 |

## Full-resolution decoding

Each row compares the working tree immediately before and after HEVC
scratch-buffer reuse, intra prediction, deblocking and coefficient scan changes.
The earlier tree already had grid crop and embedded thumbnail selection. Input
was read into memory before timing. Each test ran in a fresh Linux x64 process
on Node.js 26.15.0, then repeated after forced GC. Times include color conversion
and hashing. Peak RSS is the whole process high-water mark, including earlier
allocations for the warm row.

| Imazen dsoprea-exif | Run | Earlier | Updated | Earlier peak RSS | Updated peak RSS |
| --- | --- | ---: | ---: | ---: | ---: |
| image1.heic, 3992 × 2992 | Cold | 20.01 s | 14.64 s | 154.6 MiB | 134.3 MiB |
| image1.heic | Warm | 22.70 s | 9.43 s | 174.1 MiB | 159.7 MiB |
| image3.heic, 4242 × 2828 | Cold | 14.32 s | 7.27 s | 160.6 MiB | 130.7 MiB |
| image3.heic | Warm | 19.73 s | 7.14 s | 169.4 MiB | 146.4 MiB |

These are single samples on a shared host. Both photos produced identical
RGBA SHA-256 hashes in this comparison before the later deblocking correction.
We repeated the raw measurement after the correction. For each file, the cold
and warm output hashes matched each other.

| File after correction | Cold | Warm | Cold peak RSS | Warm peak RSS |
| --- | ---: | ---: | ---: | ---: |
| image1.heic | 7.00 s | 8.08 s | 131.6 MiB | 153.7 MiB |
| image3.heic | 6.69 s | 3.48 s | 133.5 MiB | 160.2 MiB |

The full corpus check separately includes PNG encoding, reopening and
re-encoding. The Node PNG writer can overlap
one recyclable input block up to 512 KiB plus 32 filter bytes.

| Full corpus run | image1.heic | image2.heic | image3.heic | image4.heic |
| --- | ---: | ---: | ---: | ---: |
| Before, with 90 s allowed for diagnosis | 43.87 s | 29.96 s | 35.71 s | 1.99 s |
| Updated, 30 s limit | 15.60 s | 9.27 s | 16.45 s | 0.99 s |
| Updated, 30 s limit, baseline verification | 21.67 s | 12.50 s | 23.17 s | 1.70 s |
| After deblocking correction, 30 s limit | 17.08 s | 10.27 s | 29.69 s | 0.87 s |
| After correction, baseline verification | 24.49 s | 17.90 s | 18.42 s | 1.03 s |

The first two updated runs measured the earlier 144-file checkpoint. The
later runs include predicted pictures, Mini and the deblocking correction.
The verification matched all 167 outcomes and diagnostics. Times include worker
startup and varied with concurrent builds. At 29.69 s, image3.heic had little
margin on the first run.
Use the command in the [corpus report](imazen-heic-conformance.md#reproduction)
with a separate output directory and add `--baseline benchmark/results` to
check the outcomes.

To repeat the raw check, save this as `measure.ts` at the repository root and
run `node --expose-gc measure.ts <photo>` once per photo and revision.

```ts
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { experimentalHeicCodec } from './src/codec-entries/experimental/heic.ts'
import { defaultImageLimits } from './src/limits.ts'
import { MemorySource } from './src/source.ts'

const source = new MemorySource(readFileSync(process.argv[2]))
for (const run of ['cold', 'warm']) {
  global.gc?.()
  const start = performance.now()
  const hash = createHash('sha256')
  const decoder = await experimentalHeicCodec.createDecoder?.(source, defaultImageLimits)
  if (!decoder) throw new Error('Missing HEIC decoder')
  for await (const block of decoder.decode()) hash.update(block.data)
  console.log(run, performance.now() - start, process.resourceUsage().maxRSS, hash.digest('hex'))
}
```

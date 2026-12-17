# Image output review, December 2026

The most visible failures were a red JPEG crop turning purple, bright fringes around transparent images, and missing pixels when selecting a GIF frame. These checks use small images with known edges, so a change of one pixel or one row can fail a test. They measure reproducible failure cases. They do not estimate how often customers encounter them.

The review started at [e2e1b153](https://github.com/PureJsImage/PureJsImage/commit/e2e1b153). The fixes below are in the checkout after 0.24.0. The [changelog](../CHANGELOG.md) lists the behavior changes.

The [follow-up comparison](jimp-imagescript-output.md) runs these cases against Jimp 2.3.1 and ImageScript 4.4.1 and covers additional color, palette and TIFF failures.

## Where the recent fixes led

| Starting point | Remaining failure | Test that distinguishes the paths |
| --- | --- | --- |
| [JPEG crop and unchanged axes](https://github.com/PureJsImage/PureJsImage/commit/5a354513) and [scaled decoding](https://github.com/PureJsImage/PureJsImage/commit/c3a96539) | Shrinking both axes could expand the crop. Even an aligned edge could mix in a neighboring color. | [Compare the thumbnail with a full decode followed by the same crop and resize](../tests/jpeg-progressive-crop.test.ts). Test black and white, then red and blue, at different sampling ratios. |
| [EXIF on more formats](https://github.com/PureJsImage/PureJsImage/commit/526d830f) | JPEG could borrow orientation from a later EXIF segment. Files carrying orientation only in XMP stayed sideways. | [Change the order of the metadata](../tests/metadata-preservation.test.ts). [Compare the pixels to an explicit rotation, then save and reopen](../browser-tests/exif-orientation.pw.ts). |
| [PNG and APNG blending](https://github.com/PureJsImage/PureJsImage/commit/2d69e38c), [overlays and masks](https://github.com/PureJsImage/PureJsImage/commit/5320fe59) and [native grayscale](https://github.com/PureJsImage/PureJsImage/commit/a044f806) | A filter could brighten a flat foreground when its calculated alpha exceeded the display range. | [Resize before and after flattening onto the same color](../tests/resize-alpha-output.test.ts). Compare alpha with a separately resized mask. Check [native samples](../tests/native-precision.test.ts) and both WASM builds. |
| [Codec and SVG fixes](https://github.com/PureJsImage/PureJsImage/commit/efd54480) | A cropped row can end exactly at the last pixel. Some writers required an extra gap after it. | [Compare a crop with packed rows](../tests/lossless-output.test.ts) across a decoder block boundary. Check [WebP inside TIFF](../tests/tiff.test.ts) too. |

### JPEG crop quality and cost

For a 32 × 16 JPEG with eight red columns followed by blue, the one-pixel thumbnail of the red region was RGB (150, 23, 150) with 4:2:0 sampling. The full-resolution crop gives (248, 1, 10). At a 16-pixel boundary, the earlier shortcut still produced (228, 6, 38) instead of (251, 1, 5). Reduced chroma interpolation reaches farther across the edge than full-resolution interpolation.

The [planner](../src/executor.ts) preserves the requested rectangle. It uses full-resolution samples for cropped JPEGs with subsampled color or partial 8 × 8 blocks. Baseline decoding still streams rows. Aligned 4:4:4 crops and eligible whole-image thumbnails can still use reduced decoding.

In a separate check, all 144 cropped thumbnails matched a full decode followed by a crop and resize, byte for byte. The check combined eight rectangles, three target sizes, 4:2:0 and 4:2:2 sampling, and three decoder configurations (JavaScript, scalar WASM and SIMD WASM).

On Node 26.15.0, the local 6000 × 4000 Old Faithful fixture was cropped at (333, 0) to 5334 × 4000, resized to 1200 × 900 and encoded at JPEG quality 80. Each version ran once cold and three more times in one process with garbage collection between calls.

| Crop treatment | First call | Median warm | Peak process RSS | JPEG bytes |
| --- | ---: | ---: | ---: | ---: |
| Expanded for reduced decoding | 660 ms | 603 ms | 132.7 MiB | 186,898 |
| Requested rectangle | 1,713 ms | 1,710 ms | 132.4 MiB | 186,059 |

This one unaligned crop took about 2.8 times as long. Whole-image widths of 200, 800 and 1200 still used 1/8, 1/4 and 1/4 decoding. The [benchmark helper](../benchmark/jpeg/scaled-idct.ts) and the public pipeline produced identical RGB bytes at each width.

### Related crop and orientation failures

Reviewing the other decoders that can shrink an image during decoding exposed three more examples. Each row compares a crop resized to one pixel with the same operations applied to the full decode.

| Fixture and crop | Previous RGB | Corrected RGB |
| --- | --- | --- |
| [JPEG-derived JPEG XL](../tests/jpegxl-m5-pipeline.test.ts), 8 × 8 at (152, 120) | (19, 30, 48) | (3, 5, 234) |
| [JPEG 2000](../tests/jpeg2000.test.ts), 4 × 4 at (28, 0) | (159, 255, 255) | (255, 255, 255) |
| [Tiled JPEG 2000](../tests/jpeg2000.test.ts), 4 × 4 at (20, 16) | (164, 177, 90) | (255, 255, 0) |

Both formats now use full-resolution samples for explicit crops. A single-tile JPEG 2000 file can require full component planes. Whole-image resizes can still use reduced decoding.

An XMP-only JPEG with orientation 6 also exposed a difference between the photo and transcode APIs. The original displayed at 23 × 37, while the JPEG XL output displayed at 37 × 23. The [eligibility check and transcode](../tests/jpegxl-jpeg-reconstruction.test.ts) now reject the unsupported display orientation. A primary EXIF orientation of 1 still takes precedence.

### Animation

A GIF frame can cover the entire canvas and still require earlier pixels after it disappears. Seeking past a frame with disposal 3 used to lose the outer red pixels of a red, blue, red row. [Direct selection now matches sequential playback](../tests/animation-output.test.ts). The test also pins the expected pixels so the two readers cannot agree on a blank canvas.

A separate test opens encoded GIFs with Sharp. An opaque frame that clears to transparency with disposal 2 now reserves a transparent palette entry so readers clear it consistently. That leaves up to 255 opaque colors on that frame. Stills keep their existing palette capacity.

## Comparison with Jimp

| Upstream case | PureJsImage result |
| --- | --- |
| [Circle edge opacity, #1584](https://github.com/jimp-dev/jimp/pull/1584) | Same bug in the standalone helper. Half coverage changed alpha 0 and 128 to 127 in both cases. The [rim test](../tests/rgba.test.ts) now requires 0 and 64, then 0 and 32 on a second pass. |
| [Transparent resize edges, #1459](https://github.com/jimp-dev/jimp/pull/1459) | Similar symptom with a different cause. Our resize already weighted RGB by alpha. Clamping coverage before dividing RGB could turn (100, 150, 200) into (112, 168, 224). [JavaScript](../src/resize.ts) and [WASM](../wasm/resize/src/lib.rs) now divide by the original filtered coverage and clamp the stored alpha. |
| [Last row and column, #1433](https://github.com/jimp-dev/jimp/pull/1433) and [rotation center, #1490](https://github.com/jimp-dev/jimp/pull/1490) | Six kernels passed the one-pixel strip checks. [Equivalent geometry tests](../tests/jimp-output.test.ts) found two other errors. A 22 × 11 image scaled to width 15 got height 7 instead of 8. Mirrored rotations of a 7 × 6 image could disagree by a row, shifting the center half a pixel. |
| [TIFF associated alpha, #1585](https://github.com/jimp-dev/jimp/pull/1585) | The [TIFF encoder](../src/codecs/tiff-encode.ts) already marks straight alpha with ExtraSamples value 2. No change to that tag. |

## Comparison with ImageScript

| Upstream case | PureJsImage result |
| --- | --- |
| [EXIF and XMP](https://github.com/imagescript/ImageScript/commit/c2e651c177911a8b61848888d43831c65ee14ae8) | Fixed precedence and missing fallback. Native AVIF transforms win, followed by valid EXIF including identity, then one [bounded XMP packet](../tests/xmp-orientation.test.ts). Tests cover [PNG and WebP](../tests/png-webp-xmp.test.ts) and [still AVIF](../tests/avif-xmp.test.ts). Ambiguous values and thumbnail properties are ignored. |
| [SVG group bounds](https://github.com/imagescript/ImageScript/commit/b782e3f1c167bdf1c55bfe3b4d1ef94a826e3e3d) | An offscreen symbol could make a filter cut off two visible columns. [A group of rectangles and the equivalent nested symbols](../tests/imagescript-output.test.ts) now match. Hidden geometry contributes bounds without allocating a layer. |
| [Gradient stops](https://github.com/imagescript/ImageScript/commit/f4b44b990e6b06e3b4b4fc2468286cb13d0d6763) | The same hard edge at pixel 1.5 changed color between 10% of 15 and 50% of 3. [Linear, radial and SVG tests](../tests/drawing-editing.test.ts) cover this and a narrow stripe. Only lookup intervals containing stops need exact sampling. |
| [Overlapping views](https://github.com/imagescript/ImageScript/commit/d675d9df1fbe86e3a2e57b05a035d341b9d5252f) | [Borrowed and copied overlays](../tests/imagescript-output.test.ts) matched. The input stayed unchanged. |
| [JPEG XL color](https://github.com/imagescript/ImageScript/commit/548e6add9a032932add1d037849c986af3f19b65) | PureJsImage exposes a choice of native samples or explicit conversion. The [JPEG XL tests](../tests/jpegxl-structured-pipeline.test.ts) compare converted colors to independent references. The [overlay test](../tests/color-pipeline.test.ts) checks the actual Display P3 pixels after conversion. The exact upstream image was not replayed. |
| [WebP lossless symbols](https://github.com/imagescript/ImageScript/commit/8d7578aa1492816513b765a5674531e2567b2087) | The [encoder](../src/codecs/webp-lossless-encode.ts) already writes zero bits for a singleton symbol, including values above 255. This conclusion comes from inspecting the code. The exact upstream animation was not replayed. |

The orientation fallback is limited to one standard uncompressed UTF-8 packet up to 64 KiB. The [JPEG](codecs/jpeg-codec-support.md), [PNG](codecs/png-codec-support.md), [WebP](codecs/webp-codec-support.md) and [AVIF](codecs/avif-codec-support.md) pages specify where each format stores it. Applications that explicitly copy XMP after rotating pixels should update or remove the old orientation.

## Additional checks

- A 341 × 263 checkerboard alternated opaque (100, 150, 200) with transparent (231, 22, 77) in 16-pixel squares. After Lanczos resizing to 639 × 489, 34,416 visible pixels previously differed from the foreground color. The count fell to zero in JavaScript, scalar WASM and SIMD WASM.
- The reference run matched all 1,140 saved Imazen corpus outcomes across BMP, GIF, HEIC, JPEG, PNG, TIFF and WebP. For each WASM variant, 439 files decoded with matching output and 216 produced matching errors across JPEG, PNG and WebP. The corpus includes unsupported and intentionally invalid files.
- The new fast coverage includes 41 cases in eight new test files and 13 more in existing files. Cases include both comparisons of equivalent operations and specific expected pixel values.

## Repeat the small checks

From the repository root with the development dependencies installed, run the following fast tests. They use synthetic pixels and the existing development oracles. The large Old Faithful fixture is only needed for the separate timing comparison.

```sh
npm test -- tests/jimp-output.test.ts tests/imagescript-output.test.ts \
  tests/resize-alpha-output.test.ts tests/animation-output.test.ts \
  tests/lossless-output.test.ts tests/jpeg-progressive-crop.test.ts \
  tests/xmp-orientation.test.ts tests/png-webp-xmp.test.ts tests/avif-xmp.test.ts \
  tests/metadata-preservation.test.ts tests/drawing-editing.test.ts tests/rgba.test.ts \
  tests/jpeg2000.test.ts tests/jpegxl-m5-pipeline.test.ts tests/jpegxl-jpeg-reconstruction.test.ts
```

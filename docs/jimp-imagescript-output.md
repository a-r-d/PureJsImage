# What Jimp and ImageScript regressions tell us about pixel output

The most useful check was to run the same operation two ways, then check both against a known pixel. Two implementations can agree and still be wrong. For RGB (30, 153, 162), Jimp and PureJsImage both produced gray 127. Rec. 709 gives exactly 127.5, so rounding to the nearest byte with ties up gives 128. That one level turns a black pixel white at the default threshold.

These are local experiments on Node 26.15.0, December 15, 2026. The starting point was [PureJsImage 9e43256f](https://github.com/PureJsImage/PureJsImage/commit/9e43256f), after the [first image output review](image-output-audit.md). The comparison used separate installs of [Jimp 2.3.1](https://www.npmjs.com/package/jimp/v/2.3.1) and [ImageScript 4.4.1](https://www.npmjs.com/package/imagescript/v/4.4.1). The repository's existing comparisons still use Jimp 1.7.0 and ImageScript 4.0.0. The links below explain which changes prompted the tests. Results describe the published versions tested.

We reviewed the [Jimp changelog](https://github.com/jimp-dev/jimp/blob/1d698dc9e97cbe61748d732854659f36ddd914b5/CHANGELOG.md) and [ImageScript changelog](https://github.com/imagescript/ImageScript/blob/db32a25398a43d6ec34e59cd1a02578565e3d987/CHANGELOG.md) alongside the commits and their tests. Jimp's recent fixes often involve how two operations share state or interpret a pixel. ImageScript's include metadata precedence, SVG bounds and differences between JavaScript engines.

## Which recent fixes exposed problems here?

| Upstream change | Experiment and result in PureJsImage |
| --- | --- |
| Jimp [rounded grayscale and unified two color paths](https://github.com/jimp-dev/jimp/pull/1507). ImageScript [tested neutral adjustments](https://github.com/imagescript/ImageScript/commit/37fd47aa112879525283a1489bdb32a850f0f715). | Half brightness turned (5, 5, 5) into (3, 2, 3). Neither peer tinted the gray. We now apply the gain and offset directly when chroma is unchanged. [Tests compare all 256 grays and a strip of colors](../tests/color-rounding.test.ts). |
| Jimp [corrected thresholding, normalization and posterization](https://github.com/jimp-dev/jimp/pull/1500). | The rounded luma used by our threshold and histogram had the same half-step error as our grayscale output. The [shared calculation](../src/luma.ts) now sums integer weights before dividing. The same correction reaches gray overlays, warp backgrounds and SVG masks. Flat channels survived normalization. All 65,280 input and level combinations for posterization matched a nearest-level reference with ties rounded up. |
| ImageScript [stopped mutating TIFF input](https://github.com/imagescript/ImageScript/commit/37fd47aa112879525283a1489bdb32a850f0f715). | Decoding the same TIFF twice worked in all three libraries. Reusing a single buffer for successive reads exposed a different bug here. A later read overwrote tags, JPEG tables or the first of two tiles. The [TIFF reader](../src/codecs/tiff-read.ts) now copies the bytes it retains. The [seam test](../tests/tiff.test.ts) reads gray 32 then 192, where the faulty cache repeated 192. |
| Jimp [fixed displacement with overlapping inputs](https://github.com/jimp-dev/jimp/pull/1574). ImageScript [fixed overlapping composite views](https://github.com/imagescript/ImageScript/commit/d675d9df1fbe86e3a2e57b05a035d341b9d5252f). | Jimp and PureJsImage both passed 12 displacement comparisons across four offsets and three memory layouts. [Our overlay test](../tests/overlay-alias.test.ts) compares shared storage with independent copies for compositing, masking and displacement. Each library supplies its own reference because the displacement conventions differ. |
| ImageScript [changed palette allocation](https://github.com/imagescript/ImageScript/commit/6a00618d9a5866801b9d5e919fb5fbaa3d0346e4) and [tested scarce translucent colors](https://github.com/imagescript/ImageScript/commit/10df7c61c2dfa68c1bb7b001cce736a78aa48f9f). | Both encoders used all 256 palette entries on noisy opaque pixels with three translucent shades. Reversing the imbalance revealed the two-color case below. |
| ImageScript [fixed orientation fallback and precedence](https://github.com/imagescript/ImageScript/commit/c2e651c177911a8b61848888d43831c65ee14ae8). | With only XMP orientation 6, our auto-oriented metadata and pixels both changed from 3 × 2 to 2 × 3 in JPEG, PNG, WebP and AVIF. ImageScript agreed for the first three. Explicit JPEG EXIF orientation 1 overrode conflicting XMP in all three libraries. |

We checked all 16,777,216 RGB8 triples in 256 batches through the public API. Before the fixes, half brightness differed from direct multiplication and rounding on 3,512,040 colors. Of 3,368 exact luma half steps, 769 rounded down, including eight at 127.5. Jimp grayscale also rounded those 769 down. After the changes, half brightness, grayscale, zero saturation and threshold 128 matched the integer reference on every triple. These counts describe the color space. They do not predict the frequency in photographs.

## Where our earlier fixes still reproduce elsewhere

| Test input | Jimp 2.3.1 | ImageScript 4.4.1 | PureJsImage |
| --- | --- | --- | --- |
| [22 × 11 resized to width 15](../tests/jimp-output.test.ts), exact height 7.5 | Height 7. Inputs 20 × 10 and 24 × 12 both gave 8. [Sizing code](https://github.com/jimp-dev/jimp/blob/1d698dc9e97cbe61748d732854659f36ddd914b5/plugins/plugin-resize/src/index.ts#L197-L207) | Width alone gave 8. Fitting inside 15 × 15 gave 7. | Height 8 both ways. |
| [One transparent pixel and one opaque (100, 150, 200)](../tests/resize-alpha-output.test.ts), enlarged from 2 × 1 to 8 × 1 | Default resize kept the visible color. | [Bicubic](https://github.com/imagescript/ImageScript/blob/b782e3f1c167bdf1c55bfe3b4d1ef94a826e3e3d/src/util/resample.ts#L611) produced (111, 167, 222) at the opaque end. Bilinear is the default. | Bicubic and Lanczos kept (100, 150, 200). |
| [GIF that alternates opaque and clear pixels](image-output-audit.md#animation) | Sharp showed stale red on frames 2 and 4. Chrome cleared both. The opaque frames used disposal 2 without a transparent palette index. | Sharp and Chrome cleared both. | Sharp and Chrome cleared both. |
| [XMP-only orientation 6](../browser-tests/exif-orientation.pw.ts) | JPEG and PNG stayed 3 × 2. JPEG EXIF orientation 6 worked. | AVIF stayed 3 × 2. | Explicit auto-orientation produced 2 × 3 in all four formats. |
| [Linear RGB PNG](../tests/color-pipeline.test.ts), saved and reopened in sRGB | The PNG lost its color signal. Its second pixel displayed as (32, 128, 255). | The same loss and pixel values. | Both truecolor and indexed PNG kept the signal. The pixel displayed as (99, 188, 255). |

The GIF case depends on the decoder. XMP coverage varies by format. Neither finding implies every reader will display the wrong image. The earlier cropped JPEG test also served as a control. All three libraries kept the red crop red.

Jimp forms the scale before multiplying by the other dimension. In JavaScript, `11 * (15 / 22)` lands just below 7.5. ImageScript's bicubic filter can overshoot full opacity. Dividing the filtered color by capped opacity makes it too bright. Our resize code divides by the original filtered opacity and clamps the alpha byte separately.

We checked 2,147,152 width, height and target combinations against integer rounding, including 101,157 exact half steps. PureJsImage agreed for width alone, a nonbinding inside box, the scaled content of a contain box and the transposed height calculation. This checks the planned dimensions. The stripe and edge tests below check the rendered pixels.

The [smart crop planner](../src/smart-crop.ts) still had its own rounding code. Cropping an 11 × 11 image to a 15 × 22 output selected seven columns. Swapping the output axes selected eight rows. The planner now keeps eight samples in either direction. It also uses the histogram's luma calculation. On a four-pixel row, changing one gray 128 to (30, 153, 162) used to move a two-pixel entropy crop from the center to the left edge. [The tests](../tests/smart-crop.test.ts) check the selected rectangle and its rendered pixels.

For PNG we disabled auto-orientation to keep the sample position fixed, inspected the saved chunks and reopened every output through the same sRGB conversion. Both peers preserved the stored samples but dropped the `cICP` or `gAMA` chunk without converting the samples. The same input bytes should look different under different color signals. We also tested a power-of-two gamma curve and Display P3. [The fixtures](../scripts/generate-color-fixtures.ts) have four colors, so the palette can hold every sample exactly.

## More failures found by changing one input at a time

- **Resize symmetry.** Enlarge a black, white, black row from three to six pixels. Jimp's [default enlargement](https://github.com/jimp-dev/jimp/blob/1d698dc9e97cbe61748d732854659f36ddd914b5/plugins/plugin-resize/src/modules/resize.ts#L108-L119) gave gray levels 0, 43, 170, 213, 85, 0. Jimp Lanczos was symmetric. ImageScript default and PureJsImage bilinear both gave 0, 64, 191, 191, 64, 0.
- **Shared storage.** Shift the opaque grays 32, 64, 128, 192 right by one. Jimp self-composite and self-blit repeated 32 across the row. A copied source gave 32, 32, 64, 128. ImageScript handled the ordinary composite, but its recolor operation repeated 32 when the destination started one pixel after the source. Our borrowed and copied inputs agreed.
- **Palette pressure.** With a two-color budget, ImageScript mapped a single opaque red beside black pixels of alpha 8, 16 and 24 to black at alpha 24. Jimp nearest quantization and PureJsImage retained red. With three slots, changing only the hidden color of one transparent pixel made ImageScript merge visible gray 0 and 7 into 4. [Our PNG tests](../tests/png-quantize.test.ts) preserve both shades with dithering off and on. These are specific quality checks. Lossy quantization can still merge visible colors or alpha levels.
- **Thin images.** Jimp's [palette sampler](https://github.com/jimp-dev/jimp/pull/1569) returned no dominant color for a solid red 40,000 × 1 image at default settings. [Our statistics test](../tests/statistics.test.ts) reshapes the same pixels into a row, a column and a square. All three count 40,000 red pixels.

## A behavior to watch in our own pipeline

[Blur near transparent pixels](https://github.com/jimp-dev/jimp/pull/1458) is still worth checking on artwork. Our blur and sharpen filters process the color channels independently and preserve the original alpha. Changing hidden red from 0 to 255 on both sides of an opaque (100, 150, 200) pixel changed its blurred red from 40 to 193. Jimp and ImageScript kept the center color stable and changed its alpha. Our [Gaussian reference tests](../tests/sharpen-composite.test.ts) require the current behavior. For an opaque result, flatten onto the final background before filtering. Transparent output still needs care.

## Cost of the color fixes

We ran a 2048 × 1024 RGBA8 image through each operation and collected raw bytes in Node. Each process ran one warmup and nine timed calls per operation, with garbage collection between calls. These are local medians from one before and after pair. The peak process RSS was about 128 MiB in each run. The brightness path now uses a 256-byte table and thresholding compares against the half step directly.

| Operation | Before | After | Before and after in megapixels per second |
| --- | ---: | ---: | ---: |
| Half brightness | 45.6 ms | 13.1 ms | 46 to 160 |
| Grayscale | 11.7 ms | 12.4 ms | 179 to 169 |
| Threshold 128 | 17.9 ms | 15.2 ms | 118 to 138 |
| Hue rotation by 90 degrees | 42.6 ms | 48.1 ms | 49 to 44 |

Grayscale and hue rotation took longer in this pair. The timed image used a repeating byte pattern. The exhaustive correctness check used separate inputs.

## Tests worth reusing

1. Compare a view with a copy, including a one-pixel offset. In a streaming decoder, also invalidate each view on the next read. This caught the TIFF failure.
2. Try both sides of a budget. Reverse the ratio of opaque to translucent pixels, or change only invisible RGB while keeping the visible palette small enough to fit.
3. Combine equivalent operations with a known answer. The [color tests](../tests/color-rounding.test.ts) include 127.4998, 127.5 and 127.5002 to distinguish a rounding fix from a blanket bias.
4. [ImageScript found a difference between JavaScript engines using seeded dither tests](https://github.com/imagescript/ImageScript/commit/30e01f97ae0aebc782f6b4ca6eb913ba307f30cb). Our [browser test](../browser-tests/png-dither.pw.ts) compares decoded pixels against Node at 17, 240 and 255 colors. This lets the runtimes compress PNG data differently.

The reference decoder run matched the 1,140 saved Imazen outcomes. The corpus includes unsupported and intentionally invalid files. The custom TIFF source test covers a buffer lifetime that a normal file read can miss.

## Repeat the comparisons

This example uses the peer versions above in a separate directory. The first line of output gives heights 8, 7 and 8. The second gives the final pixel (111, 167, 222, 255), brighter than its only visible source color.

```ts
import { Jimp } from 'jimp'
import { Image } from 'imagescript'

const heights = [10, 11, 12].map(
  (height) => new Jimp({ width: height * 2, height }).resize({ w: 15 }).height,
)
console.log(heights)

const image = new Image(2, 1)
image.bitmap.set([231, 22, 77, 0, 100, 150, 200, 255])
console.log([...image.resize(8, 1, { mode: 'bicubic' }).bitmap.slice(-4)])
```

Run the quick checks from the repository root after installing the existing development dependencies.

```sh
npx vitest run tests/color-rounding.test.ts tests/color-pipeline.test.ts tests/jimp-output.test.ts tests/overlay-alias.test.ts tests/png-quantize.test.ts tests/smart-crop.test.ts tests/statistics.test.ts tests/tiff.test.ts
PUREJSIMAGE_BROWSER_FULL=1 npx playwright test browser-tests/color-pipeline.pw.ts browser-tests/codec-reuse.pw.ts browser-tests/parity-editing.pw.ts browser-tests/png-dither.pw.ts --workers=1
```

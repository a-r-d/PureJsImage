# Moving a Jimp application to PureJsImage

PureJsImage 0.21.0 can replace many thumbnail, upload and watermark pipelines.
Start with the [avatar example](../examples/migrations/jimp.ts) and its
[migration guide](https://purejsimage.com/guides/migrate-from-jimp/).
Keep a separate path for features such as perceptual hashes, visual diffs,
bitmap fonts and masks until you have tested a replacement.

For a smaller change, [add WebP to Jimp](https://purejsimage.com/guides/jimp-webp/)
with the [format adapter](../examples/jimp-webp/format.ts). It keeps Jimp’s
plugins and full bitmap in memory. The example uses the published PureJsImage
0.21.0 for still WebP input and output.

This comparison covers the default Jimp package. It uses the
[1.7.0 exports](https://github.com/jimp-dev/jimp/blob/v1.7.0/packages/jimp/src/index.ts)
installed for the repository tests and the
[2.3.0 exports](https://github.com/jimp-dev/jimp/blob/v2.3.0/packages/jimp/src/index.ts)
and [published types](https://www.npmjs.com/package/jimp/v/2.3.0).
Jimp 1.7.0 has 37 methods across 18 default plugins. Jimp 2.3.0 keeps their
names and adds 28 methods across the expanded set of 22 plugins. Both also
have core methods, separate functions and format options. The tables cover
both versions unless marked **2.3**. The
[Jimp v2 migration notes](https://jimp-dev.github.io/jimp/guides/migrate-to-v2/)
explain changes to methods with the same name.

The baseline is [PureJsImage 0.21.0](https://github.com/a-r-d/PureJsImage/tree/v0.21.0).
**Built in** means the public API handles the stated job. **Recipe** needs
application code or a combination of operations. **Partial** means an option,
algorithm or part of the workflow differs. **Gap** means there is no matching
operation. None of these labels promises identical files or pixel values.
[Helpers added in 0.22.0](#helpers-added-in-0220) are listed separately. See also [canvases and output](#canvases-and-output-on-the-development-branch), [statistics and color](#statistics-and-color-on-the-development-branch), [filters](#filters-on-the-development-branch) and [warps](#warps-on-the-development-branch) on the development branch.

Jump to [formats](#formats-frames-and-metadata), [pixels](#bitmap-and-pixel-access),
[geometry](#geometry), [color and effects](#color-and-effects),
[layers and text](#layers-drawing-and-text), [hashes](#hashes-and-comparison)
or [priorities](#which-gaps-to-close-first).

## Reading and writing

Create a library once with the codecs your application uses. For example,
this Node function accepts JPEG or PNG bytes and writes a JPEG thumbnail.

```ts
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { pngCodec } from 'purejsimage/codecs/png'

const images = createImageLibrary([jpegCodec, pngCodec])

export async function thumbnail(input: Uint8Array) {
  const photo = await images.open(input)
  return photo
    .autoOrient()
    .resize({ width: 320, height: 320, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 82, background: '#ffffff' })
    .toUint8Array()
}
```

For browser files, import `createImageLibrary` from `purejsimage/browser`
and pass a `File` or `Blob` to `open`. Keep the returned pipeline at every
step. Jimp typically edits its bitmap in place. Each PureJsImage transform
returns a new pipeline and the pixels are processed on output.

| Jimp API | 0.21.0 | Migration |
| --- | --- | --- |
| `Jimp.read`, `Jimp.fromBuffer` | Built in | `await images.open(input)` accepts encoded bytes, an `ArrayBuffer`, a `Blob`, an `ImageSource` or a Node file path. Convert other views accepted by Jimp 2.3 to a `Uint8Array` using the same byte offset and length. |
| `Jimp.read(url)` | Recipe | Fetch and check the response before passing bytes to `open`. For servers supporting byte ranges, use `HttpRangeSource.open` from `purejsimage/sources/http-range`. A Node string means a local path. |
| `Jimp.fromBitmap`, `new Jimp({ data, width, height })` | Built in | `images.fromRaw(data, { width, height, format: 'rgba8' })` copies by default. Pass the actual byte view. Use `ownership: 'borrow'` only while the bytes stay valid and unchanged through execution. Unpack arrays of integer colors first. |
| `new Jimp({ width, height, color })`, `background` | Recipe | Pass a filled RGBA byte array to `fromRaw`. A new zero-filled array gives transparent black. Choose padding and flattening colors on the individual operations. |
| `width`, `height`, `mime` | Built in | `await image.metadata()` reports planned dimensions, `format` and `mimeType`. Read the original pipeline for input metadata. |
| `clone` | Built in | Branch from one pipeline. Repeated outputs may read the source again. For several sizes, see [variants](../README.md#make-several-sizes-from-one-upload). |
| `getBuffer`, `write` | Built in | Select an encoder such as `.png()`, then `.toUint8Array()`, `.toBuffer()`, `.toBlob()` or Node `.toFile(path)`. Select the format explicitly, even for a filename with an extension. |
| `getBase64` | Recipe | In Node, prefix `Buffer.from(bytes).toString('base64')` with the correct data URL header, such as `data:image/png;base64,`. In a browser, use `FileReader.readAsDataURL` on the output Blob. |
| `formats`, `JimpMime`, `defaultFormats` | Built in | `images.formats()` lists registered format IDs. Use codec exports and the encoder methods below in place of MIME-based dispatch. |
| `defaultPlugins`, custom `createJimp`, **2.3** `apply` | Partial | Register codecs with `createImageLibrary`. Translate edit lists to explicit pipeline calls. Jimp plugins and edit tuples cannot run directly. |
| `inspect`, `toString` | Recipe | Format the fields returned by `metadata()` for logs. |

Set limits on input bytes, dimensions, pixels, decoded bytes and frames
with `open(input, { limits })`. Check [the defaults](../src/limits.ts)
before copying a Jimp megapixel limit. Fetching an entire response into
memory happens before `open` checks it.

### Formats, frames and metadata

Register each named codec from `purejsimage/codecs/<format>`. The linked
checklists give the tested file subsets and unsupported cases. Two BMP MIME
names represent one format. Jimp 2.3 also has two MIME names for ICO.

| Jimp format | PureJsImage path | What to verify |
| --- | --- | --- |
| `image/jpeg` | [`jpegCodec` and `.jpeg()`](codecs/jpeg-codec-support.md) | Apply `.autoOrient()` before setting display coordinates. Set `quality` and the background explicitly. Jimp 1.7 defaults to quality 100 and PureJsImage defaults to 80. |
| `image/png` | [`pngCodec` and `.png()`](codecs/png-codec-support.md) | `PNGColorType` and `PNGFilterType` have no direct mapping. Choose the input pixel format, `compressionLevel`, `optimize` and `palette`. Check bit depth and transparency after decoding. |
| `image/gif` | [`gifCodec` and `.gif()`](codecs/gif-codec-support.md) | Jimp 1.7 reads the first frame. Select `{ frame: 0 }` explicitly or use `{ animated: true }` for the sequence. GIF has one-bit transparency. |
| `image/tiff` | [`tiffCodec` and `.tiff()`](codecs/tiff-codec-support.md) | Select the page with `frame`. Check the compression and pixel format. The ordinary writer uses Deflate. |
| `image/bmp`, `image/x-ms-bmp` | [`bmpCodec` and `.bmp()`](codecs/bmp-codec-support.md) | Check alpha handling, especially on 1.7 inputs. `.bmp({ alpha: true })` is available. Jimp's `BmpCompression` and 2.3 palette writer options have no direct mapping. |
| **2.3** `image/x-icon`, `image/vnd.microsoft.icon` | [`icoCodec` and `.ico({ sizes })`](codecs/ico-codec-support.md) | Reads a selected PNG or DIB icon. Check icon sizes and transparency. CUR is unsupported. |

Jimp 2.3 adds [`Jimp.readFrames`, `Jimp.fromBufferFrames`, `Jimp.encodeFrames`
and `Jimp.writeFrames`](https://github.com/jimp-dev/jimp/blob/v2.3.0/packages/core/src/index.ts).
The equivalent depends on the file.

- For a GIF, use `openGifAnimation` and `encodeGifAnimation` from
  `purejsimage/codecs/gif`. Process each RGBA canvas before requesting the
  next frame or copy it if it must outlive that step. Map the delay to
  `durationMs`. Verify the repeat count, especially for a file that plays once.
- For a TIFF, `openTiffDocument` and `encodeTiffDocument` from `purejsimage/tiff`
  use directories and blocks of pixels per page. Encoding requires a runtime
  and a sink. A list of Jimp objects needs conversion.
- For geometry changes across an existing GIF, APNG or animated WebP, use
  `{ animated: true }` and a compatible encoder. Crop, resize, rotate, flip
  and flop can run on each frame. The development branch also supports
  [row filters, text, overlays and ranges](../README.md#edit-a-range-of-animation-frames)
  for compatible 8-bit frames.
  See [animation tests](../tests/gif-encode.test.ts).

Jimp normally applies EXIF orientation when reading. Omit `autoOrient()`
if you intentionally kept stored coordinates with `exifRotate: false` in 2.3.
For compatible output, opt into `keepExif()` and `keepIcc()` separately.
Review location data before retaining EXIF. Jimp 2.3 can keep ICC profiles
automatically. Check `(await image.metadata()).colorProfile` and use
`colorOutput: 'srgb'` on open for supported conversions. The 2.3
`iccProfile`, `colorSpace` and `toColorSpace` APIs include Display P3 controls
beyond this option. See [color and precision limits](native-precision.md).

## Bitmap and pixel access

`await image.toRaw({ format: 'rgba8' })` collects a complete bitmap.
At 4000 × 3000, the returned pixels alone take 48,000,000 bytes.
Crop or resize before collecting when possible. Use one still image or a
selected frame, before encoding or requesting metadata preservation.
Float input needs a display range in `convertPixelFormat`. For Canvas, use
`fromImageData`, `fromCanvas` and `toImageData` in the browser.

| Jimp API | 0.21.0 | Migration |
| --- | --- | --- |
| `bitmap.data`, `getPixelIndex`, `scan`, `scanIterator` | Recipe | For integer coordinates inside an RGBA8 image use `y * pixels.stride + 4 * x`. Loop through the desired rectangle. Define your own out-of-bounds behavior, including `Edge.WRAP` or `Edge.CROP`. |
| `getPixelColor`, `setPixelColor`, `intToRGBA`, `rgbaToInt` | Recipe | Use a `DataView` over the actual byte view. `getUint32(offset, false)` and `setUint32(offset, color, false)` use unsigned `0xRRGGBBAA`. Reopen edited pixels with `fromRaw`. |
| `hasAlpha` | Recipe | Look for any alpha byte below 255. The metadata field `hasAlpha` describes the channel. An RGBA image can still be fully opaque. |
| `limit255` | Recipe | Clamp a finite value with `Math.max(0, Math.min(255, value))`. Decide how to round before writing a byte. |
| `cssColorToHex`, `colorDiff` | Gap | Use explicit hex colors where accepted. There is no general CSS parser or Jimp color-distance function. |

Jimp 1.7 rounds and clamps coordinates for reads and writes. Jimp 2.3 ignores
out-of-bounds writes and still clamps reads. Check bounds before editing if
your drawing code relies on clipping. See [raw buffer tests](../tests/raw-pixels.test.ts).

## Geometry

| Jimp method | 0.21.0 | Migration |
| --- | --- | --- |
| `resize` | Built in | Supply `width` or `height` for proportional resizing. Pass both and `fit: 'fill'` to stretch to exact dimensions. With both dimensions the default is `cover`. |
| `scale` | Recipe | Multiply both planned dimensions by the factor, round to positive integers and resize with `fill`. |
| `scaleToFit` | Built in | `resize({ width, height, fit: 'inside' })` leaves no padding. Use `withoutEnlargement: true` only when upscaling should stop. |
| `cover`, `contain` | Built in | Set `fit: 'cover'` for a crop or `fit: 'contain'` for padding. Map `HorizontalAlign` and `VerticalAlign` to `position` such as `'northwest'`. Set `background` for padding. |
| `crop` | Built in | Use `.crop({ x, y, width, height })` with an in-bounds integer rectangle. |
| `autocrop`, **2.3** `autocropRect` | Partial | `trimTransparent` from `purejsimage/smart-crop` returns `image`, `region` and `empty`. It uses alpha. Jimp can compare border colors with a tolerance, preserve margins and ignore sides. |
| **2.3** `coverRect` | Partial | `smartCrop` with an explicit position returns a source `region` and an oriented, resized `image`. Call it on the untransformed still. The default uses image content to choose a crop. |
| `flip` | Built in | `horizontal: true` maps to `.flop()` and `vertical: true` to `.flip()`. Chain both for both axes. |
| `rotate` | Partial | Negate the angle. Jimp rotates counterclockwise and PureJsImage clockwise. Check canvas size and interpolation at arbitrary angles. There is no `mode: false` switch for a fixed canvas. |
| `fisheye`, `displace`, **2.3** `affine`, `skew` | Gap | See [warps on the development branch](#warps-on-the-development-branch) for these effects. |

For `ResizeStrategy`, try `nearest`, `bilinear` or `lanczos3`. After 0.23.0,
`bicubic`, `lanczos2` and `mitchell` are available on the development branch.
Hermite and Bézier have no matching selectors. A kernel name alone cannot guarantee equal pixels. In 2.3,
fractional alignment positions the scaled rectangle. PureJsImage accepts a
fractional focal point for cover and named positions for contain. Compare
off-center crops and transparent edges. See [resize](../tests/resize.test.ts),
[smart cropping](../tests/smart-crop.test.ts) and [rotation](../tests/transform.test.ts).

## Color and effects

The row filters below are for still, 8-bit gray, RGB or straight-alpha
RGBA images. Test conversions from other pixel formats explicitly.

| Jimp method | 0.21.0 | Migration |
| --- | --- | --- |
| `greyscale` | Partial | `.grayscale()` produces one gray channel and drops alpha. For transparent images, use `.modulate({ saturation: 0 })` to keep RGBA. Jimp 1.7 truncates gray values. PureJsImage and Jimp 2.3 round them. |
| `brightness` | Partial | `.modulate({ brightness: factor })` uses a multiplier from 0 to 10. Check byte rounding. |
| `color`, **2.3** `ColorActionName` | Partial | `modulate` adjusts hue, saturation and lightness with different color math. Channel changes, tint, shade, mix and XOR with a fixed color can use a lookup table. Port action order and ranges explicitly. |
| `invert`, `contrast`, `posterize` | Recipe | Use `.lut` with a separate mapping for each channel. Keep alpha unchanged. Jimp 2.3 changed contrast and posterization rounding. |
| `opacity`, `fade`, `opaque` | Recipe | Map alpha to its scaled value, scale by one minus the fade, or set it to 255. Preserve the RGB bytes. This differs from compositing onto an opaque background. |
| `normalize` | Recipe | Measure the minimum and maximum for each channel, then apply a lookup table. Decide what to do with constant channels. Jimp 1.7 sets them to zero and 2.3 keeps them. |
| `threshold`, **2.3** `otsuThreshold` | Partial | On gray pixels map values at or above `max` to `replace` with a table. For automatic thresholds, supply your own histogram and cutoff. With `autoGreyscale: false`, 1.7 tests red and 2.3 tests each channel. |
| `blur`, `gaussian`, **2.3** `sharpen` | Partial | Use `.blur({ sigma })` or `.sharpen({ sigma, amount, threshold })`. Tune Gaussian sigma from 0.3 to 10 against sample images. Jimp radius values use a different scale. |
| `convolution`, `convolute` | Gap | No custom kernel, edge policy or region-specific convolution. Check asymmetric kernels when leaving 1.7, which transposes `convolute` weights. |
| `pixelate` | Recipe | Resize down and back up with `kernel: 'nearest'` for a block effect. Block alignment and regional processing differ. |
| `quantize`, `dither` | Partial | For 8-bit PNG output use `.png({ quantize: { colors: 64, dither: 0.5 } })`. GIF has `.gif({ dither })`. These are encoder options. Jimp can edit a bitmap, select palette algorithms or apply ordered dithering. |
| `sepia`, **2.3** `vibrance`, `grain`, `median`, `bilateral` | Gap | No direct operators. A per-channel table cannot mix channels, add spatial noise or inspect neighboring pixels. |
| **2.3** `exposure`, `gradientMap` | Recipe | A custom table can encode linear-light exposure for known 8-bit sRGB inputs or map gray bytes to a color ramp. Check alpha and transfer functions. |
| **2.3** `colorGrade`, `parseCubeLut` | Gap | `.lut` accepts a one-dimensional byte table. It cannot load a 3D cube or a color grading image. |
| **2.3** `palette`, `dominantColor` | Gap | The encoder's color reduction does not expose a general palette extraction API. |
| **2.3** `erode`, `dilate`, `open`, `close` | Gap | No morphology filters in the ordinary image pipeline. |

### Invert RGB and halve opacity

This table matches Jimp 1.7 `.invert().opacity(0.5)` for straight RGBA8
input. Each channel uses its own input value to look up the output. For
RGB8 input, add opaque alpha with
`.convertPixelFormat({ format: 'rgba8', alpha: 1 })` first.

```ts
const table = new Uint8Array(256 * 4)
for (let i = 0; i < 256; i++) {
  table[4 * i] = table[4 * i + 1] = table[4 * i + 2] = 255 - i
  table[4 * i + 3] = Math.floor(i / 2)
}
const edited = image.lut({ format: 'rgba8', table })
```

### Posterize RGB with four levels in Jimp 1.7

To match Jimp 1.7 `.posterize(4)` on straight RGBA8 input, round each RGB
byte down to 0, 85, 170 or 255. Keep the alpha byte unchanged. Other Jimp
versions can round differently.

```ts
const table = new Uint8Array(256 * 4)
for (let i = 0; i < 256; i++) {
  const level = Math.floor(i / 85) * 85
  table[4 * i] = table[4 * i + 1] = table[4 * i + 2] = level
  table[4 * i + 3] = i
}
const edited = image.lut({ format: 'rgba8', table })
```

The [Jimp comparison tests](../tests/jimp-parity.test.ts) cover all 256
byte values and show the difference between dropping alpha and removing
saturation. See also [row filters](../tests/sharpen-composite.test.ts)
and [PNG quantization](../tests/png-quantize.test.ts).

## Layers, drawing and text

| Jimp API | 0.21.0 | Migration |
| --- | --- | --- |
| `composite`, `BlendMode` | Partial | `.composite(encodedOverlay, { left, top, opacity })` supports straight-alpha source-over. Use `left: 0, top: 0` for the Jimp default. PureJsImage defaults to southeast. Other blend modes and independent destination opacity are missing. |
| `blit` | Partial | Crop the source first, encode it as PNG and composite it. Register its decoder. Jimp 1.7 blit can darken semi-transparent pixels over a transparent base. Jimp 2.3 uses source-over. |
| `mask`, `circle`, **2.3** `roundCorners` | Gap | Edit alpha in RGBA pixels for a small output or keep the existing mask step. Jimp 1.7 uses average mask RGB. Jimp 2.3 includes mask alpha and luminance. |
| **2.3** `border`, `boxShadow` | Gap | No matching border or shadow operation. A larger background and an overlay can approximate a plain rectangular border. |
| **2.3** `drawLine`, `drawRect`, `drawEllipse`, `drawPolygon`, `drawPath`, `floodFill` | Gap | Keep a drawing step and import its bitmap. Browser Canvas users can pass the result to `fromCanvas`. |
| `loadFont`, `jimp/fonts`, `print` | Partial | Jimp bitmap fonts and page images cannot be loaded by `purejsimage/text`. Supply outline font bytes and use `.text(value, { font, size, left, top, maxWidth, align, lineHeight })`. Recheck wrapping, alignment and fallback glyphs. |
| **2.3** `loadTTF` from `jimp/load-ttf` | Partial | Use `loadFont` for supported TrueType and OpenType bytes, `loadFontAsync` for WOFF 1. No WOFF2, gradient text, stroke or letter-spacing option. |
| `measureText`, `measureTextHeight` | Gap | There is no public matching width, wrapped-height or print-end callback. Keep the original layout step if surrounding elements depend on it. |

See [Jimp 1.7 bitmap printing](https://github.com/jimp-dev/jimp/blob/v1.7.0/plugins/plugin-print/src/index.ts),
[PureJsImage font tests](../tests/text.test.ts) and the
[compositing example](../README.md#row-filters-and-watermarks).
Compositing retains the encoded overlay and the visible decoded rectangle.
Budget for that rectangle when the overlay covers most of the base image.

If you also use `shadow` or [`render` from `@jimp/layout`](https://jimp-dev.github.io/jimp/methods/render/),
keep those steps separate. Neither appears in the default plugin lists.
Pass the rendered bitmap to `fromRaw` to resize or encode it.

## Hashes and comparison

| Jimp API | 0.21.0 | Migration |
| --- | --- | --- |
| `pHash`, `hash`, `distanceFromHash`, `distance`, `compareHashes` | Gap | Keep the same hashing implementation for stored fingerprints. Record the version, hash size and base. Regenerate the entire index from images before changing algorithms. |
| `diff` | Gap | Comparing two equal-sized raw buffers detects exact changes. It does not reproduce a thresholded pixel mismatch fraction and a highlighted image. Test size mismatches, transparency and antialiasing separately. |
| **2.3** `blurhash`, `decodeBlurhash` | Gap | BlurHash is a visual placeholder. It cannot replace a duplicate-detection fingerprint. |

Jimp [1.7 hash utilities](https://github.com/jimp-dev/jimp/blob/v1.7.0/plugins/plugin-hash/src/index.ts)
expect binary perceptual hashes for distance comparisons. Jimp 2.x changed
the hash calculation and comparison of encoded strings. Avoid mixing
versions in the same index. See [Jimp's hash migration instructions](https://jimp-dev.github.io/jimp/guides/migrate-to-v2/#hashes).

## Helpers added in 0.22.0

Install `purejsimage@0.22.0` to use these helpers. The tables above compare
Jimp with PureJsImage 0.21.0.

- [`purejsimage/similarity`](../src/similarity.ts) adds `perceptualHash` and
  `hammingDistance`. [Compare two JPEGs](https://purejsimage.com/guides/find-duplicate-images/)
  and check candidate matches visually. Rebuild the index from source images
  before switching from Jimp. Keep the old index for old hashes.
- [`purejsimage/text`](../src/text/index.ts) adds `measureText(value, options)`.
  Use the same font, size and wrapping options as `.text()`. Check the returned
  `width`, `height`, `lineCount` and `boxWidth` on your labels. Jimp bitmap
  fonts still require a separate layout step.
- [`purejsimage/rgba`](../src/rgba.ts) adds `getPixelColor`, `setPixelColor`,
  `rgbaToInt`, `intToRGBA` and `hasAlpha`. Use straight-alpha RGBA8
  `RawPixels`. The setter mutates that result and clamps coordinates as in
  Jimp 1.7. See [pixel compatibility tests](../tests/rgba.test.ts).
- The same entry adds `circle(pixels, options)`, `roundCorners(pixels, options)`
  and `mask(pixels, source, options)` for an existing RGBA8 output. These
  change alpha in place. As in Jimp 1.7, a zero circle radius selects
  the default and the inside rim can increase
  alpha. Jimp 2.3 treats zero circle radius as fully transparent. See
  [masks and rounded corners](#masks-and-rounded-corners) for both versions.
- Use `.composite(circleMask())` or `.composite(pixelMask(stencil))` on a
  straight RGBA8 base to multiply alpha one row at a time. A zero circle
  radius clears the image. A gray8 stencil uses its sample value. RGBA
  stencils default to alpha. Choose `channel: 'mean'` for Jimp 1.7 style
  averaging or `'luminance'` to weight luminance by mask alpha.
  `.composite(rawOverlay(label))` accepts raw gray8, rgb8 or straight
  rgba8 pixels. The pipeline copies the supplied layer once. See the
  [layer tests](../tests/rgba-layers.test.ts).
- `trimBounds` finds a crop against a packed color or the top left pixel,
  with optional tolerance and padding. `diff` compares equal-sized buffers
  and can draw mismatches into a separate buffer. Both use premultiplied
  RGB differences and alpha. They ignore hidden colors at zero alpha.
  Jimp's diff can resize inputs and treat antialiased edges differently.
  See the [comparison tests](../tests/rgba-comparison.test.ts).
- [`purejsimage/placeholder`](../src/placeholder.ts) adds `createPlaceholder`.
  It returns `blurHash` and a CSS `dominantColor` from a 32 × 32 sample.
  The sampling and return types differ from Jimp. It does not decode hashes.
- [`purejsimage/svg`](../src/svg/index.ts) adds `rasterizeSvg` for a limited
  set of filled shapes and paths. It creates an RGBA canvas. Strokes,
  gradients and flood fill are outside its scope.
- [`purejsimage/apng`](../src/node-apng.ts) adds `encodePngAnimation` for
  supplied RGBA8 frames. Existing APNG conversion is available in 0.21.0.
- [`keepPhotoCredits`](../src/codec-entries/jpeg.ts) can retain just the
  selected JPEG Artist and Copyright fields. Verify the text before sharing.

### Masks and rounded corners

In 0.22.0, use `mask` on straight RGBA8 pixels with a
separate mask buffer. The mask clips to the overlap and leaves other pixels
unchanged. Choose the channel explicitly when moving between Jimp versions.

| Source | Channel | Result on a straight RGBA8 mask |
| --- | --- | --- |
| Jimp 1.7 | `'mean'` | Average RGB, ignore mask alpha and truncate the scaled alpha. This is the `mask` default. |
| [Jimp 2.3](https://jimp-dev.github.io/jimp/methods/mask/) | `'luminance'` | Convert sRGB to gray using linear light. Multiply by mask alpha, scale the destination alpha and round. |
| Alpha stencil | `'alpha'` | Use mask alpha alone. This is the `pixelMask` default. |

Use full-range 8-bit samples. For a gray8 mask each byte supplies the
mask value directly. The `'mean'` mode truncates the scaled alpha and the
other modes round. Resize before collecting the full bitmap to limit memory.
Both operations below keep RGB intact, even in fully transparent pixels.

```ts
import { mask, roundCorners } from 'purejsimage/rgba'

const badge = await photo.toRaw({ format: 'rgba8' })
const stencil = await logo.toRaw({ format: 'rgba8' })
mask(badge, stencil, { x: -8, y: 4, channel: 'luminance' })
roundCorners(badge, { radius: { topLeft: 12, bottomRight: 12 } })
```

`mask` rounds offsets to whole pixels. To apply the mask without collecting
the base image, use a straight RGBA8 pipeline with integer offsets.

```ts
import { pixelMask } from 'purejsimage/rgba'

const layer = pixelMask(stencil, { channel: 'luminance' })
const masked = photo.composite(layer, { left: -8, top: 4 })
```

As with [Jimp 2.3 rounded corners](https://jimp-dev.github.io/jimp/methods/round-corners/),
`{ radius: 12 }` rounds all four corners. Omitted corners stay square.
If two adjacent corners need more room than the side allows, all radii
shrink by the same factor. The antialiased edge keeps transparent pixels
transparent.

## Layers, drawing and streams on the development branch

After 0.23.0, use the [drawing example](../README.md#draw-a-badge-and-place-several-overlays)
for a stack of shapes, repeated watermarks, Porter-Duff masks, shadows and
joining channels. Use `cssColor` to convert named colors and RGB or HSL strings.
The [text helper](../README.md#add-text) reads XML and ASCII BMFont descriptors
with caller-supplied pages. Check application-specific spacing, line wrapping
and fallback glyphs when replacing Jimp's `print`.
The [stream adapters](../README.md#resize-without-enlarging-small-uploads-and-write-a-stream)
can read upload streams within a byte limit.

## Canvases and output on the development branch

These helpers are available on the development branch after 0.23.0.
See the [canvas example](../README.md#create-a-canvas-and-add-a-border) and
[trim and channel example](../README.md#trim-a-background-and-export-a-channel).

| Jimp workflow | PureJsImage |
| --- | --- |
| Create a solid image | `images.create({ width: 128, height: 128, background: '#ff000080' })` generates rows on demand. Omit the color for transparent black. |
| Add a border | Use `.warp(border(4, '#ffffff'))` with `border` from `purejsimage/geometry`. Use `extend` for different widths on each side. |
| Round corners | Use `.ensureAlpha().composite(roundedMask({ radius: 12 }))` with `roundedMask` from `purejsimage/rgba`. This uses the same coverage as the in-place helper. |
| Autocrop and get the rectangle | `await trim(image, { threshold: 3, padding: 1 })` from `purejsimage/smart-crop` returns `image`, `region` and `empty`. Check tolerance against your own borders. Jimp's side selection and color distance differ. |
| Get a data URL | `await toDataURL(image.png())` from `purejsimage/output` includes the MIME prefix. Use `toBase64` to omit it. |

## Warps on the development branch

Use `.warp()` with `affine`, `skew`, `fisheye` or `displace` from `purejsimage/geometry`.
For example, this 2 × 1 map moves the left half of a photo right and the right half left.
The outside edges repeat.

```ts
import { displace } from 'purejsimage/geometry'

const map = { width: 2, height: 1, format: 'gray8', data: Uint8Array.of(255, 0) } as const
const result = photo.warp(displace(map, { x: 4, background: 'extend' }))
```

Check your canvas, translation and sampling on a small fixture before switching.
The displacement map describes where to read each output pixel. A positive horizontal
shift reads to the left, and a positive vertical shift reads above. Jimp uses a different
map convention. Lens strength also needs tuning. See [warp options and memory limits](../README.md#warp-an-image)
and the [pixel and storage tests](../tests/geometry.test.ts).

## Filters on the development branch

Use `.filter()` with a reusable filter from `purejsimage/filters`. This example sharpens
RGB channels with a custom kernel and leaves alpha unchanged.

```ts
import { convolve, dilate, erode } from 'purejsimage/filters'

const sharpen = convolve({
  width: 3,
  height: 3,
  kernel: [0, -1, 0, -1, 5, -1, 0, -1, 0],
})
const sharpened = photo.filter(sharpen)
const opened = maskImage.filter(erode()).filter(dilate())
const closed = maskImage.filter(dilate()).filter(erode())
```

- Flatten Jimp's nested kernel in row order. Set `scale: 1` for unnormalized
  weights. Check asymmetric kernels against the exact Jimp method you used.
  PureJsImage repeats edge pixels and never transposes the weights.
- Opening removes small bright spots. Closing fills small dark gaps. Choose
  `foreground: 'dark'` for black objects on white. This matches Sharp's polarity on
  binary masks. PureJsImage uses per-channel minima and maxima on grayscale
  and color inputs. Use `channel: 'alpha'` on an RGBA image to edit coverage alone.
- `median(3)` suppresses isolated noise. `threshold(128)` creates a binary image.
  Jimp's threshold can retain samples below the cutoff. PureJsImage sets them to zero.
- `sepia()` and `recomb(matrix)` mix encoded RGB values. Check channel rounding
  against an existing application before replacing it.

The [filter tests](../tests/filters.test.ts) compare selected convolution results
with Jimp and Sharp, plus median and binary morphology results with Sharp.
See the [filter options and limits](../README.md#clean-up-a-scan-or-mask).

## Statistics and color on the development branch

The examples below use the development branch after 0.23.0. Use
[`purejsimage/statistics`](../README.md#measure-an-image-and-choose-a-threshold)
to measure the current pipeline, including any crop, resize or filter.

| Jimp operation | PureJsImage equivalent | Check during migration |
| --- | --- | --- |
| `normalize` | `await normalize(photo)` | Stretches each color channel and preserves constant channels, like Jimp 2.3. Jimp 1.7 sets constant channels to zero. Test rounding. |
| **2.3** `otsuThreshold` | `await otsu(photo)` | Use `await otsuThreshold(photo)` for the number alone. The first white value is the cutoff. Alpha stays unchanged. |
| **2.3** `palette`, `dominantColor` | `await palette(photo, { colors: 6 })`, `await dominantColor(photo)` | Frequency estimates use four bits per channel and skip zero alpha. Colors and counts can differ from another quantizer. |
| `brightness`, `color` | `photo.filter(linear([1.1, 1, 1], 0))` | This raises the red channel by 10%. Use `.modulate()` for hue, lightness and saturation. Check the order of color actions. |
| `contrast`, `invert`, `posterize` | `photo.filter(adjust({ contrast: 0.2, invert: true, posterize: 4 }))` | Contrast uses Jimp 1.7's pivot and truncation. Posterization rounds to the nearest level. Jimp 1.7 rounds down. |
| `opacity`, `fade`, `opaque` | `photo.filter(opacity(0.5))`, `photo.filter(fade(0.5))`, `photo.filter(opaque())` | Use RGBA. Opacity and fade truncate fractional alpha bytes. Setting full opacity reveals any hidden RGB. |

Import [color helpers](../README.md#adjust-color-and-opacity) from `purejsimage/filters`.
The [adjustment tests](../tests/adjustments.test.ts) compare contrast, inversion
and opacity with Jimp 1.7. The [statistics tests](../tests/statistics.test.ts)
compare channel measurements and grayscale entropy and sharpness with Sharp.
PureJsImage measures rounded Rec. 709 luma on color images. Test these values
and dominant colors before migrating a threshold tuned for Sharp.

## Editing and animation after 0.23.0

The tables above retain the 0.21.0 baseline. For the development branch use
these additional migration paths.

| Jimp workflow | PureJsImage |
| --- | --- |
| Rotate inside a fixed canvas | `.warp(rotateFixed(-angle))` from `purejsimage/geometry`. Check the rotation direction and background. |
| Keep selected edges | `await trim(image, { preserve: ['left', 'bottom'] })` from `purejsimage/smart-crop`. |
| Apply vibrance, grain or dithering | Use `.filter(vibrance(0.25))`, `.filter(grain({ seed: 5 }))` or `.filter(orderedDither(4))` from `purejsimage/filters`. Check the appearance with representative images. |
| Draw paths, gradients and outlines | [Drawing helpers](../README.md#draw-a-badge-and-place-several-overlays) share gradient coordinates with text. Check joins, caps and winding rules. |
| Flood fill or compare colors | `floodFill` and `colorDiff` from `purejsimage/rgba` use packed colors. Flood fill mutates a straight RGBA8 buffer. |
| Decode a BlurHash | `decodeBlurHash(hash, width, height)` from `purejsimage/placeholder` returns RGBA8 pixels. |

See [editing tests](../tests/parity-editing.test.ts), [drawing tests](../tests/drawing-editing.test.ts)
and [animation tests](../tests/animation-editing.test.ts).

## Which gaps to close first

These priorities reflect how much application code and full-image storage
a migration would otherwise require. They are recommendations, with no
release commitments.

1. **Masks and overlays.** Check partly transparent edges and offsets
   on application assets. The development branch supports rounded masks on streamed rows.
   The development branch adds `blend` to encoded overlays, raw overlays and text.
   Import `blendMode` from `purejsimage/rgba` and use `{ left: 0, top: 0, blend: blendMode('multiply') }`. Compare translucent
   edges before switching. Destination opacity still needs a separate step.
2. **Color and border recipes.** Check application color actions against the
   new adjustment helpers. Try the `preserve` option for selected edges. Keep channel rounding and alpha policy explicit.
3. **Image comparison.** Treat visual diffs and duplicate detection as
   separate tools. Check existing screenshot thresholds against the new diff.
   Validate any hash compatibility claim with versioned hashes from both
   Jimp versions before advising a migration of stored data.
4. **Text and drawing.** Compare wrapping, kerning and missing glyphs
   against the original application before adding more drawing options. Check
   bitmap font assets against the supported descriptor and page formats.
5. **Specialized effects.** Check whether your kernels need other edge policies.
   Compare displacement output and working memory on large images. Check
   whether your application needs 3D color grading.

## Reproduce the comparisons

After `npm ci`, run the focused tests with the pinned Jimp 1.7.0 development
dependency. The [mask tests](../tests/rgba-layers.test.ts) and
[rounded corner tests](../tests/rgba.test.ts) also check alpha arrays recorded
with Jimp 2.3.0. The test suite does not install a second Jimp version.

```sh
npm test -- tests/migrate-from-jimp.test.ts tests/jimp-parity.test.ts tests/rgba*.test.ts tests/filters.test.ts tests/geometry.test.ts tests/statistics.test.ts tests/adjustments.test.ts tests/canvas.test.ts tests/output-helpers.test.ts
```

The tests check selected behaviors. Compare your own orientation, dimensions,
alpha, metadata and decoded pixels before changing production output.

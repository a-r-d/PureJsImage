# formats()

PureJsImage 0.25.0

Check which image formats you registered before opening a file or choosing an encoder.

```ts
formats(): readonly string[]
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

```js
import { createImageLibrary } from 'purejsimage'
import { allWebCodecs } from 'purejsimage/codecs/web'

const images = createImageLibrary(allWebCodecs)
console.log(images.formats().join(', '))
```

**Expected result**  
Prints `jpeg, png, webp, avif`.

## Parameters

No parameters.

## Returns

A new array of format names in registration order.

## Memory

Only allocates the list of names. It reads no files.

## Common mistake

A registered codec can be read-only. Check output support before choosing a format for `encode()`.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/codec.ts)

---

# open()

PureJsImage 0.25.0

Open an encoded image from a file, byte array or custom source. The library detects the format from the contents.

```ts
open(input: ImageInput, options?: ImageOpenOptions): Promise<Image>
```

## Additional options

For GIF, APNG, WebP, AVIF and supported HEIC sequences, use `{ animated: true, frameRange: { start: 2, count: 4 }, delayMs: 100 }` to edit frames 2 through 5. Indices start at zero. Omit `count` to continue to the end. Omit `delayMs` to preserve timing, or pass an integer from 0 to 655350 or an array with one integer per selected frame. GIF rounds to 10 ms. An explicit range or delay counts a still PNG or HEIC as one frame. Source limits include skipped frames. For HEIC, register `experimentalHeicCodec` from `purejsimage/codecs/experimental/heic`. Use `frame: 0` for the first visible frame, which may differ from the cover photo. Use `resolutionLevel: 1` for a linked thumbnail of a photo or a linked thumbnail track with `frame` or `animated: true`. Hidden references and expanded playback count toward `maxFrames` and `maxAnimationPixels`. A dependent frame can also hit the pixel limit during a seek. Compatible 8-bit filters, text and overlays run per frame. Use a still for warps, LUTs, pixel format conversion and metadata preservation.

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Save the sample as photo.jpg beside the script.

```js
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg', {
  limits: { maxInputBytes: 12_000_000, maxPixels: 24_000_000 },
})
const { format, width, height } = await photo.metadata()
console.log(format, width, height)
```

**Expected result**  
Prints `jpeg 1400 864` for the sample photo.

## Parameters

- `input` (`ImageInput`). A File, Blob, Uint8Array, ArrayBuffer or ImageSource. Node.js also accepts a Buffer or local path.

- `options.limits` (`ImageLimitOptions`). Limit compressed bytes, dimensions, pixels, frames and decoded bytes. Override only the limits you need.

- `options.frame` (`number`). Choose one frame or TIFF page, starting at zero. For an animation, this gives the displayed frame with earlier changes applied.

- `options.animated` (`boolean`). Process a supported GIF, WebP, APNG or AVIF animation, or a supported HEIC sequence with the experimental codec. Omit `frame` when this is true. Default `false`.

- `options.resolutionLevel` (`number`). Select a stored resolution. Use 0 for the main image. Higher levels select smaller TIFF images or linked HEIC previews.

- `options.tolerantDecoding` (`boolean`). Set to false to require the exact restart marker sequence in a baseline JPEG. Default `true`.

- `options.alphaChannel` (`number`). If a JPEG XL file has multiple alpha channels, select one by its zero-based index.

- `options.alphaOutput` (`'preserve' | 'straight'`). Choose `straight` to unpremultiply JPEG XL colors. Fully transparent pixels then have zero color.

- `options.hdrOutput` (`'encoded' | 'linear-float' | 'tone-map-srgb'`). For supported JPEG XL images with PQ or HLG, choose linear floating-point samples or tone-map to sRGB for a standard display.

- `options.colorOutput` (`'preserve' | 'srgb'`). Use `preserve` for 16-bit RGBA from 10-bit or 12-bit SDR AVIF stills and grids. For JPEG XL, preserve source colors or convert supported colors to sRGB. Omit `keepIcc()` when converting to sRGB.

- `options.threads` (`number`). Maximum parallel jobs. Large AVIF grids in Node can use four jobs. Large JPEG XL stills can use up to three extra workers, with up to 128 MiB per extra lossless encoder worker plus its heap. Browsers need a same-origin module worker. The library falls back to one job when workers are unavailable. Default `1`.

- `options.signal` (`AbortSignal`). Cancel opening the source. Pass the signal to later calls too if they should stop.

## Returns

A promise for an Image. Call `metadata()` to inspect it or add transforms and choose an output.

## Memory

A path or Blob lets the decoder read ranges. If you pass a byte array, keep it unchanged until all outputs finish. Limit upload size before buffering a request.

## Common mistake

Opening a file checks its size and format. A later metadata or output call can still fail on a pixel limit or a damaged image.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/image-core.ts)

---

# metadata()

PureJsImage 0.25.0

Read dimensions and format, or check what a crop or resize would produce before encoding.

```ts
metadata(options?: Readonly<AbortOptions>): Promise<ImageMetadata>
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Save the sample as photo.jpg beside the script.

```js
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
const preview = photo.autoOrient().resize({
  width: 400, height: 400, fit: 'inside',
})
const original = await photo.metadata()
const planned = await preview.metadata()
console.log(original.width, original.height)
console.log(planned.width, planned.height)
```

**Expected result**  
Prints `1400 864` for the original and `400 247` for the preview.

## Parameters

- `options.signal` (`AbortSignal`). Cancel the metadata read.

## Returns

An ImageMetadata object with width, height, format, MIME type and alpha information. Orientation, bit depth and frame count depend on the source.

## Memory

Reads metadata and calculates the new dimensions without creating the preview pixels.

## Common mistake

After a transform, dimensions describe the planned result. Keep the original Image if you need both sizes.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/image-core.ts)

---

# autoOrient()

PureJsImage 0.25.0

Turn a photo upright, including mirrored orientations. JPEG, PNG, WebP and still AVIF can use XMP when EXIF has no orientation. Native AVIF transforms take priority.

```ts
autoOrient(): Image
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Save the sample as photo.jpg beside the script.

```js
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
const upright = photo.autoOrient()
const { width, height } = await upright.metadata()
console.log(width, height)
await upright.resize({ width: 350 }).jpeg().toFile('upright.jpg')
```

**Expected result**  
The sample is already upright. It prints `1400 864` and writes a 350 × 216 JPEG.

## Parameters

No parameters.

## Returns

A new Image with the orientation step added. Photos without an orientation tag keep their current orientation.

## Memory

Quarter turns and some mirrored orientations reorder rows and can require extra storage. Check the upright dimensions with `metadata()` before encoding.

## Common mistake

Apply orientation before cropping to match the coordinates in an upright preview. Adding another rotation can turn the photo twice.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/image-core.ts)

---

# keepExif()

PureJsImage 0.25.0

Copy existing EXIF tags into a compatible output. The default is to remove them.

```ts
keepExif(): Image
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Save the sample as photo.jpg beside the script.

```js
import { createImageLibrary, defaultImageLimits, MemorySource } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
const bytes = await photo.autoOrient().resize({ width: 700 })
  .keepExif().jpeg().toBuffer()
const tags = await jpegCodec.preservedMetadata(
  new MemorySource(bytes), defaultImageLimits,
)
console.log(tags.exif?.byteLength ?? 0)
```

**Expected result**  
Prints the number of EXIF bytes in the new JPEG. The sample has none, so it prints `0`. Try a camera JPEG with EXIF to see a positive count.

## Parameters

No parameters.

## Returns

A new Image that requests EXIF preservation when you encode it.

## Memory

In 0.25.0, preserving JPEG metadata can read the entire compressed input. Budget for that read as well as the output bytes.

## Common mistake

EXIF can include GPS coordinates. Omit this method on public copies if you need to remove location data. Applying `autoOrient()` resets a retained orientation tag to 1.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/image-core.ts)

---

# keepIcc()

PureJsImage 0.25.0

Keep an embedded ICC color profile when exporting to a format that can carry it.

```ts
keepIcc(): Image
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Save the sample as photo.jpg beside the script.

```js
import { createImageLibrary, defaultImageLimits, MemorySource } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
const bytes = await photo.resize({ width: 700 }).keepIcc().jpeg().toBuffer()
const tags = await jpegCodec.preservedMetadata(
  new MemorySource(bytes), defaultImageLimits,
)
console.log(tags.icc?.byteLength ?? 0)
```

**Expected result**  
Prints `0` for the untagged sample. With an embedded RGB profile, it prints the profile size in bytes.

## Parameters

No parameters.

## Returns

A new Image that keeps tagged colors in their original color space and requests the matching profile on output.

## Memory

The encoder needs the profile bytes. In 0.25.0, reading JPEG metadata for preservation can also load the whole compressed input.

## Common mistake

The profile must match the output channels. An RGB profile cannot describe grayscale pixels. Use `keepExif()` separately for camera tags.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/image-core.ts)

---

# keepXmp()

PureJsImage 0.25.0

Copy one UTF-8 XMP packet unchanged from a still AVIF, JPEG XL or explicitly enabled HEIF image to AVIF or JPEG XL.

```ts
keepXmp(): Image
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

```js
import { createImageLibrary } from 'purejsimage'
import { avifCodec } from 'purejsimage/codecs/avif'
import { jpegxlCodec } from 'purejsimage/codecs/jpegxl'

const images = createImageLibrary([avifCodec, jpegxlCodec])
const source = images.fromRaw(Uint8Array.of(12, 34, 56), {
  width: 1, height: 1, format: 'rgb8',
})
const file = await source.avif({ lossless: 'rgb' }).toBuffer()
const image = await images.open(file)
await image.keepXmp().jpegxl().toFile('copy.jxl')
```

**Expected result**  
Writes `copy.jxl` without XMP. Replace `file` with a still AVIF containing XMP to copy its packet.

## Parameters

No parameters.

## Returns

A new Image that requests XMP preservation. A missing packet stays absent.

## Memory

The pipeline can copy up to 16 MiB. The separate `readXmp()` helper in `purejsimage/photo-metadata` reads up to 65,504 bytes from a still AVIF.

## Common mistake

XMP can contain private data. Omit this call for public copies. Combining it with `autoOrient()`, a flip or a rotation can leave stale orientation data and is unsupported.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/image-core.ts)

---

# resize()

PureJsImage 0.25.0

Make a thumbnail, fit a photo within maximum dimensions or crop it to fill a box. Supply one dimension to keep the proportions. With two dimensions, choose how to handle a different aspect ratio.

```ts
resize(options: ResizeOptions): Image
```

## Additional options

Additional kernels are `cubic` (also `bicubic`), `mitchell` and `lanczos2`. Lanczos3 remains the default. For cover or fill, `withoutEnlargement: true` keeps the requested output box. Use `withoutEnlargement: "clamp"` to cap each dimension at the source size. Contain can still pad the image. Use `withoutReduction: true` to avoid shrinking content. Cover can crop it. The browser worker accepts these settings.

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Save the sample as photo.jpg beside the script.

```js
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')

const preview = photo.autoOrient().resize({
  width: 480,
  height: 320,
  fit: 'inside',
  withoutEnlargement: true,
})
await preview.jpeg({ quality: 82 }).toFile('preview.jpg')
```

**Expected result**  
The 1400 × 864 sample becomes a 480 × 296 JPEG in `preview.jpg`. A 96 × 64 input stays 96 × 64.

## Parameters

- `options.width` (`number`). Target width in pixels. Supply at least one dimension. Each must be a positive safe integer. Default `From height`.

- `options.height` (`number`). Target height in pixels. With one dimension, the other rounds to the nearest pixel, with a minimum of one. Default `From width`.

- `options.fit` (`ResizeFit`). Requires both dimensions. Use `cover` to crop, `contain` to pad or `fill` to stretch. To keep the whole image without padding, choose `inside` for a maximum size or `outside` for a minimum size. Default `'cover' with both dimensions`.

- `options.position` (`ResizePosition`). For `cover` or `contain`, choose `center` or a compass direction such as `north`, `east` or `southwest`. For `cover` you can also center the crop on a point like `{ x: 0.8, y: 0.5 }`. Both coordinates run from 0 to 1 from the top left. The crop stops at the image edges. Default `'center'`.

- `options.background` (`Background`). Padding color for `contain` only. Use `transparent`, `#RRGGBB` or `#RRGGBBAA`. Save as PNG to keep transparent padding. Default `'transparent'`.

- `options.withoutEnlargement` (`boolean | 'clamp'`). Cap the scale at 1 for a single dimension, `inside` or `outside`. With `contain`, small images keep their size and padding fills the box. Default `false`.

- `options.kernel` (`ResizeKernel`). Use `lanczos3` for detail in a smaller photo, `bilinear` for a simpler interpolation or `nearest` for hard edges in pixel art. Default `'lanczos3'`.

- `options.colorSpace` (`'encoded' | 'linear-light'`). Average encoded samples by default. Choose `linear-light` to average light intensities. For 8-bit and 16-bit RGB this requires known sRGB or linear transfer and straight alpha if present. Default `'encoded'`.

## Returns

A new Image. Call `metadata()` on it to check the planned dimensions before encoding. Exceeding `maxWidth`, `maxHeight`, `maxPixels` or `maxDecodedBytes` raises `LIMIT_EXCEEDED`.

## Memory

Resizing works in rows. A JPEG decoder can often reduce resolution before resampling. Progressive JPEGs also need storage for coefficients between scans.

## Common mistake

Both `cover` and `fill` can enlarge a small photo even with `withoutEnlargement: true`. Use `inside` to keep small uploads unchanged in size, or `contain` if the canvas must be exact.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/resize.ts)

---

# crop()

PureJsImage 0.25.0

Extract a known rectangle without scaling it. Use the coordinates of the image at this step, so a crop measured on an upright photo belongs after `autoOrient()`.

```ts
crop(options: CropOptions): Image
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Save the sample as photo.jpg beside the script.

```js
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')

const banner = photo.autoOrient().crop({
  x: 380, y: 252, width: 640, height: 360,
})
await banner.jpeg({ quality: 90 }).toFile('banner.jpg')
```

**Expected result**  
`banner.jpg` contains the center 640 × 360 pixels of the 1400 × 864 sample.

## Parameters

- `options.x` (`number`). Whole pixels from the left edge to the first column to keep. Starts at 0.

- `options.y` (`number`). Whole pixels from the top edge to the first row to keep. Starts at 0.

- `options.width` (`number`). Number of columns to keep. Use a positive integer with `x + width` at most the current image width.

- `options.height` (`number`). Number of rows to keep. Use a positive integer with `y + height` at most the current image height.

## Returns

A new Image with the requested width and height. The top left of the crop becomes (0, 0).

## Memory

An initial crop can let a decoder skip regions outside the rectangle. Other formats may still need to read the whole file. A later crop cannot undo the cost of an earlier transform.

## Common mistake

A rectangle extending past an edge raises `INVALID_INPUT`. For a user selection, check the dimensions with `await photo.autoOrient().metadata()` and convert preview coordinates to full-size pixels first.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/crop.ts)

---

# rotate()

PureJsImage 0.25.0

Turn a photo by a quarter turn or straighten a tilted horizon. Multiples of 90° move pixels exactly. Other angles use bilinear interpolation and expand the canvas to fit.

```ts
rotate(degrees: number, options?: RotateOptions): Image
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Save the sample as photo.jpg beside the script.

```js
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')

const preview = photo.autoOrient()
  .resize({ width: 480 })
  .rotate(-8, { background: '#ffffff' })
await preview.jpeg().toFile('turned.jpg')
```

**Expected result**  
The sample produces a 517 × 360 JPEG turned 8° counterclockwise with white corners.

## Parameters

- `degrees` (`number`). Any finite angle in degrees. Positive turns clockwise, negative turns counterclockwise. A full turn leaves the pixels in place.

- `options.background` (`Background`). Fill the exposed corners with `transparent`, `#RRGGBB` or `#RRGGBBAA`. Quarter turns expose no corners. Default `'transparent'`.

## Returns

A new Image. A 90° or 270° turn swaps the dimensions. Check the expanded width and height with `metadata()` for other angles.

## Memory

Reordering rows needs temporary storage. Resize first when the final view can be smaller. An expanded canvas can exceed the configured width, height or pixel limits even if the source fits.

## Common mistake

Use `autoOrient()` for a sideways phone photo tagged with EXIF orientation. Calling `rotate(90)` as well adds another turn. For transparent corners, choose an output such as PNG.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/rotate.ts)

---

# flip()

PureJsImage 0.25.0

Mirror an image from top to bottom. Use this when the first row of a pixel buffer belongs at the bottom of the display.

```ts
flip(): Image
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

```js
import { createImageLibrary } from 'purejsimage'

const images = createImageLibrary([])
const pixels = Uint8Array.of(
  1, 2, 3,
  4, 5, 6,
)
const grid = images.fromRaw(pixels, { width: 3, height: 2, format: 'gray8' })

const result = await grid.flip().toRaw()
console.log(...result.data)
```

**Expected result**  
Prints `4 5 6 1 2 3`. The second row now appears first.

## Parameters

No parameters.

## Returns

A new Image with the same dimensions. Each row keeps its left-to-right order.

## Memory

The last input row must become the first output row. Budget temporary storage for the pixels at this step. In Node.js that storage uses memory by default.

## Common mistake

For a mirrored selfie, use `flop()`. To turn an image upside down and reverse both axes, use `rotate(180)`.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/orient.ts)

---

# flop()

PureJsImage 0.25.0

Mirror an image from left to right. Use this to make text readable in a mirrored selfie or to reverse a horizontal scan.

```ts
flop(): Image
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

```js
import { createImageLibrary } from 'purejsimage'

const images = createImageLibrary([])
const pixels = Uint8Array.of(
  1, 2, 3,
  4, 5, 6,
)
const grid = images.fromRaw(pixels, { width: 3, height: 2, format: 'gray8' })

const result = await grid.flop().toRaw()
console.log(...result.data)
```

**Expected result**  
Prints `3 2 1 6 5 4`. Each row runs in reverse order.

## Parameters

No parameters.

## Returns

A new Image with the same dimensions. The top row stays at the top.

## Memory

Each block of rows can be mirrored as it arrives. This step needs no full-image store. The example collects all result pixels with `toRaw()`.

## Common mistake

If the camera already marked the photo as mirrored in EXIF, try `autoOrient()` first. An extra `flop()` would mirror the corrected photo again.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/orient.ts)

---

# smartCrop()

PureJsImage 0.25.0

Make an avatar or banner when you know the output size but need help choosing the crop. Import this helper from `purejsimage/smart-crop`. It accounts for EXIF orientation before choosing what to keep.

```ts
smartCrop(image: Image, options: SmartCropOptions): Promise<{ region: CropOptions; image: Image }>
```

## Additional options

Use `position: "entropy"` to choose a region with varied brightness. The search runs on an upright preview up to 128 pixels per side. Ties favor the center.

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Save the sample as photo.jpg beside the script.

```js
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { smartCrop } from 'purejsimage/smart-crop'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
const { image, region } = await smartCrop(photo, { width: 160, height: 160 })
console.log(region)
await image.jpeg().toFile('avatar.jpg')
```

**Expected result**  
With the sample JPEG, 0.25.0 selects `{ x: 188, y: 0, width: 864, height: 864 }` and writes a 160 × 160 `avatar.jpg`.

## Parameters

- `image` (`Image`). A still image or selected frame. Pass it before calling `autoOrient()`, resizing or encoding. You can call `keepExif()` or `keepIcc()` first.

- `options.width` (`number`). Required output width in pixels. Use a positive safe integer within the image limits.

- `options.height` (`number`). Required output height in pixels. Use a positive safe integer. The two dimensions set the crop aspect ratio.

- `options.position` (`ResizePosition | 'attention'`). Attention favors local contrast and color in an upright preview. Skip that search with `center`, a compass direction such as `northwest`, or a focal point such as `{ x: 0.8, y: 0.5 }`. Both coordinates run from 0 to 1 from the top left of the upright image. Default `'attention'`.

- `options.signal` (`AbortSignal`). Cancel the search. Pass a signal to the output method separately to cancel the later encode. Default `None`.

## Returns

A promise for the crop rectangle in the original stored pixels and a new upright Image resized to the exact output dimensions. Save `region` if you need to reuse that selection on the original.

## Memory

The attention preview is at most 128 × 128 pixels. Planning can read the source once and encoding reads it again. Keep the input available until both finish.

## Common mistake

Attention can favor a textured background over a face. If you know the subject position, pass a focal point. Calling `autoOrient()` or `resize()` before this helper raises `UNSUPPORTED_OPERATION`.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/smart-crop.ts)

---

# trimTransparent()

PureJsImage 0.25.0

Remove transparent margins around a logo or sprite. Import this helper from `purejsimage/smart-crop`. It finds the smallest rectangle containing all visible pixels.

```ts
trimTransparent(image: Image, options?: TrimOptions): Promise<{ region: CropOptions; empty: boolean; image: Image }>
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

```js
import { createImageLibrary } from 'purejsimage'
import { trimTransparent } from 'purejsimage/smart-crop'

const images = createImageLibrary([])
const rgba = new Uint8Array(4 * 3 * 4)
// Two visible pixels starting at column 1, row 1.
rgba.set([255, 128, 0, 255, 0, 120, 255, 64], (1 * 4 + 1) * 4)
const logo = images.fromRaw(rgba, { width: 4, height: 3, format: 'rgba8' })
const { image, empty } = await trimTransparent(logo)
if (!empty) {
  const { width, height } = await image.toRaw()
  console.log(width, height)
}
```

**Expected result**  
Prints `2 1`. Set `threshold: 64` to ignore the second pixel and get `1 1`.

## Parameters

- `image` (`Image`). A still image or selected frame. Pass it before calling `autoOrient()`, resizing or encoding. You can call `keepExif()` or `keepIcc()` first.

- `options.threshold` (`number`). An integer from 0 to 255. A pixel counts only when its 8-bit alpha is strictly greater than the threshold. Increase it to ignore faint edge pixels. At 255 the result is always empty. Default `0`.

- `options.signal` (`AbortSignal`). Cancel the search. Pass a signal to the output method separately to cancel the later encode. Default `None`.

## Returns

A promise for an upright cropped Image, the source rectangle in stored pixels and an `empty` flag. When no pixel qualifies, `empty` is true and the rectangle is the top-left 1 × 1 pixel.

## Memory

The scan tracks four edges as rows arrive. Encoding the crop reads the source again. A known opaque source needs no scan at the default threshold.

## Common mistake

Opaque white borders count as visible. The threshold only selects the rectangle. Pixels inside it keep their original alpha, including transparent holes.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/smart-crop.ts)

---

# window()

PureJsImage 0.25.0

Show detail in a narrow range of grayscale samples. Map a chosen interval to black through white, even when the original samples use more than 8 bits.

```ts
window(options: WindowOptions): Image
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

```js
import { createImageLibrary } from 'purejsimage'

const images = createImageLibrary([])
const samples = Uint16Array.of(1000, 1500, 2000, 2500, 3000)
const image = images.fromRaw(samples, { width: 5, height: 1, format: 'gray16' })
const preview = await image.window({ center: 2000, width: 1000 }).toRaw()
console.log(preview.format, ...preview.data)
```

**Expected result**  
Prints `gray8 0 0 128 255 255`. The display range runs from 1500 to 2500.

## Parameters

- `options.center` (`number`). Finite midpoint in the source sample units. It maps to mid-gray.

- `options.width` (`number`). Finite positive span in the same units. Values at or below `center - width / 2` become black. Values at or above `center + width / 2` become white.

## Returns

A new Image with one `gray8` channel and unchanged dimensions. Keep the original Image for measurements or another display range.

## Memory

The conversion produces one byte per pixel in blocks of rows. Collecting the whole preview with `toRaw()` takes an additional `width × height` bytes.

## Common mistake

Use one window on a grayscale source before resizing, turning the image or applying a lookup table. RGB input or a second window raises `UNSUPPORTED_OPERATION` during output.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/executor.ts)

---

# convertPixelFormat()

PureJsImage 0.25.0

Change channel count or sample depth before reading pixels or encoding. For example, flatten transparent RGBA pixels onto white or scale 16-bit samples down to 8 bits.

```ts
convertPixelFormat(options: ConvertPixelFormatOptions): Image
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

```js
import { createImageLibrary } from 'purejsimage'

const images = createImageLibrary([])
const rgba = Uint8Array.of(255, 0, 0, 128, 0, 0, 255, 0)
const image = images.fromRaw(rgba, { width: 2, height: 1, format: 'rgba8' })
const pixels = await image.convertPixelFormat({
  format: 'rgb8',
  alphaRemoval: { mode: 'background', background: '#ffffff' },
}).toRaw()
console.log(pixels.format, ...pixels.data)
```

**Expected result**  
Prints `rgb8 255 127 127 255 255 255`. The half-transparent red becomes pink and the transparent blue becomes white.

## Parameters

- `options.format` (`ConvertiblePixelFormat`). Choose `gray8`, `gray16`, `rgb8`, `rgb16`, `rgba8` or `rgba16` for output. This method can read those formats plus `grayf32`, `rgbf32` and `rgbaf32`. Float output is unsupported in 0.25.0.

- `options.range` (`PixelConversionRange`). Required for float input only. Pass finite increasing endpoints like `{ minimum: 0, maximum: 1 }`. Values outside this interval clip to the output range. Omit it for integers, which use the source bit depth.

- `options.alpha` (`number`). Required when adding alpha. Use a number from 0 (transparent) to 1 (opaque). Omit it when keeping an existing alpha channel.

- `options.alphaRemoval` (`AlphaRemoval`). Required when removing alpha. Use `{ mode: "background", background: "#ffffff" }` to blend with a six-digit hex color or `{ mode: "discard" }` to keep the stored RGB values.

## Returns

A new Image with the requested pixel format and unchanged dimensions. Use `toRaw()` without a format to read the converted samples.

## Memory

Conversion allocates one output block at a time. A packed `rgb8` result takes three bytes per pixel, compared with eight for `rgba16`. `toRaw()` collects the full result.

## Common mistake

Discarding alpha can reveal colors hidden in transparent pixels. Use straight alpha for conversion. To turn RGB into a gray channel, call `grayscale()` instead.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/convert.ts)

---

# fromRaw()

PureJsImage 0.25.0

Start with pixels you already have, such as an RGBA bitmap from Jimp. You can resize them or write a PNG without first encoding the input.

```ts
fromRaw(data: RawData, options: RawInputOptions): Image
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

```js
import { createImageLibrary } from 'purejsimage'
import { pngCodec } from 'purejsimage/codecs/png'

const images = createImageLibrary([pngCodec])
const bytes = Uint8Array.of(
  255, 0, 0, 255,   0, 255, 0, 255,
  0, 0, 255, 255,   0, 0, 0, 0,
)
const icon = images.fromRaw(bytes, {
  width: 2, height: 2, format: 'rgba8',
})
await icon.resize({ width: 128, kernel: 'nearest' })
  .png().toFile('icon.png')
```

**Expected result**  
Open `icon.png`. The 128 × 128 image has red and green squares above a blue square and a transparent corner.

## Parameters

- `data` (`RawData`). Pass a Uint8Array or Uint8ClampedArray for 8-bit samples, a Uint16Array for 16-bit integers or a Float32Array for floating point. Store pixels left to right, starting at the top.

- `options.width` (`number`). Number of pixels in each row, a positive integer.

- `options.height` (`number`). Number of rows, a positive integer.

- `options.format` (`ConvertiblePixelFormat`). Choose gray8, rgb8, rgba8, gray16, rgb16, rgba16, grayf32, rgbf32 or rgbaf32. Store channel values together for each pixel.

- `options.stride` (`number`). Distance in bytes between row starts. It must fit a complete row and be a multiple of the sample size. The last row needs no trailing padding. Default `Packed row size in bytes`.

- `options.alpha` (`'straight' | 'premultiplied'`). Use this for RGBA pixels. With rgba8, choose `premultiplied` when color values already include alpha. Converting to straight alpha clears the color channels wherever alpha is zero. Default `'straight' for RGBA`.

- `options.ownership` (`'copy' | 'borrow'`). Choose 'borrow' to read the original array during processing. Keep it available and unchanged until all uses of the image finish. Default `'copy'`.

- `options.limits` (`ImageLimitOptions`). Override individual limits on input bytes, dimensions, pixel count and decoded bytes. The default input limit is 128 MiB. Default `defaultImageLimits`.

- `options.threads` (`number`). Set the thread count to a positive integer. The runtime can use fewer, including just one. Default `1`.

- `options.signal` (`AbortSignal`). An already aborted signal stops the read before the library copies pixels. To cancel later work, also pass a signal to the output method. Default `None`.

## Returns

An Image immediately. You can call `resize()` or another transform without awaiting the input.

## Memory

The default copy removes row padding and takes width × height × bytes per pixel. Borrowing skips that initial copy. Both modes check input limits including padding between rows.

## Common mistake

A PNG or JPEG Buffer contains an encoded file. Use `images.open()` for that. A raw Buffer must contain the pixel samples themselves.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/raw-input.ts)

---

# toRaw()

PureJsImage 0.25.0

Read the finished pixels into a typed array to inspect colors, feed another library or implement your own pixel operation.

```ts
toRaw(options?: Readonly<RawOutputOptions>): Promise<RawPixels>
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Save the sample as photo.jpg beside the script.

```js
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
const pixels = await photo.resize({ width: 320 })
  .toRaw({ format: 'rgba8' })
const x = 10
const y = 20
const start = y * pixels.stride + x * 4
console.log(pixels.width, pixels.height, pixels.stride)
console.log([...pixels.data.subarray(start, start + 4)])
```

**Expected result**  
The sample prints `320 197 1280` and then `[209, 209, 209, 255]` for the pixel at (10, 20). The JPEG has no transparency, so alpha is 255.

## Parameters

- `options.format` (`'rgba8'`). Request four 8-bit channels from integer samples. RGB and gray inputs get opaque alpha. Omit this option to retain the current sample type and channel count. Default `Current pixel format`.

- `options.signal` (`AbortSignal`). Cancel the operation while it processes the image. Default `None`.

## Returns

A promise for width, height, format, stride in bytes, alpha and a packed data array. The array is a Uint8Array, Uint16Array or Float32Array. Color information and sample bit depths are included when available.

## Memory

Each call allocates a full output array. A 4000 × 3000 RGBA8 result needs 48,000,000 bytes. Resizing or cropping first reduces that allocation.

## Common mistake

Use a still image or select one frame. Call `toRaw()` before choosing an encoder or preserving metadata. For floating point input, map the range with `convertPixelFormat()` before requesting rgba8.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/raw-output.ts)

---

# fromImageData()

PureJsImage 0.25.0

Resize or filter an ImageData object in the browser. When the result is also pixels, you can skip registering file codecs.

```ts
fromImageData(input: ImageData, options?: BrowserPixelOptions): Image
```

## Example

Run `npm install purejsimage@0.25.0` in a browser project with an ES module bundler.

```js
import { createImageLibrary } from 'purejsimage/browser'

const images = createImageLibrary([])
const input = new ImageData(
  Uint8ClampedArray.of(255, 80, 0, 255, 0, 40, 220, 255),
  2, 1,
)
const result = await images.fromImageData(input)
  .resize({ width: 200, kernel: 'nearest' })
  .toImageData()
console.log(result.width, result.height)
console.log([...result.data.slice(0, 4)])
```

**Expected result**  
The console shows `200 100` and `[255, 80, 0, 255]`. Nearest neighbor repeats the first pixel across the left half of each row.

## Parameters

- `input` (`ImageData`). An 8-bit sRGB image with straight RGBA samples in a Uint8ClampedArray. Width and height come from the object.

- `options.ownership` (`'copy' | 'borrow'`). Choose 'borrow' to read the original array during processing. Keep it available and unchanged until all uses of the image finish. Default `'copy'`.

- `options.limits` (`ImageLimitOptions`). Override individual limits on input bytes, dimensions, pixel count and decoded bytes. The default input limit is 128 MiB. Default `defaultImageLimits`.

- `options.threads` (`number`). Set the thread count to a positive integer. The runtime can use fewer, including just one. Default `1`.

- `options.signal` (`AbortSignal`). An already aborted signal stops the read before the library copies pixels. To cancel later work, also pass a signal to the output method. Default `None`.

## Returns

An Image immediately, with the same dimensions and four 8-bit channels.

## Memory

The default snapshot copies four bytes per pixel. Borrow the input only if your drawing code can leave it untouched until all processing finishes.

## Common mistake

Display P3 and floating point ImageData need conversion to 8-bit sRGB first. If you have a typed array with padding between rows, use `fromRaw()` with a stride.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/browser-pixels.ts)

---

# fromCanvas()

PureJsImage 0.25.0

Take a snapshot of a readable 2D canvas to resize, filter or encode. The snapshot uses the canvas pixel dimensions even when CSS changes its display size.

```ts
fromCanvas(input: HTMLCanvasElement | OffscreenCanvas, options?: Omit<BrowserPixelOptions, 'ownership'>): Image
```

## Example

Run `npm install purejsimage@0.25.0` in a browser project with an ES module bundler.

```js
import { createImageLibrary } from 'purejsimage/browser'
import { pngCodec } from 'purejsimage/codecs/png'

const images = createImageLibrary([pngCodec])
const canvas = document.createElement('canvas')
canvas.width = 320
canvas.height = 160
const ctx = canvas.getContext('2d')
if (!ctx) throw new Error('2D Canvas unavailable')
ctx.fillStyle = '#523a9e'
ctx.fillRect(0, 0, canvas.width, canvas.height)

const snapshot = images.fromCanvas(canvas)
ctx.clearRect(0, 0, canvas.width, canvas.height)
const png = await snapshot.resize({ width: 160 }).png().toBlob()
const preview = new Image()
preview.src = URL.createObjectURL(png)
await preview.decode()
URL.revokeObjectURL(preview.src)
document.body.append(preview)
```

**Expected result**  
A solid purple 160 × 80 PNG appears on the page even though the code cleared the source canvas before encoding.

## Parameters

- `input` (`HTMLCanvasElement | OffscreenCanvas`). A canvas with a readable 2D context. The library requests sRGB pixels from the whole canvas.

- `options.limits` (`ImageLimitOptions`). Override individual limits on input bytes, dimensions, pixel count and decoded bytes. The default input limit is 128 MiB. Default `defaultImageLimits`.

- `options.threads` (`number`). Set the thread count to a positive integer. The runtime can use fewer, including just one. Default `1`.

- `options.signal` (`AbortSignal`). An already aborted signal stops the read before the library copies pixels. To cancel later work, also pass a signal to the output method. Default `None`.

## Returns

An Image immediately. Later drawing on the canvas leaves the snapshot unchanged.

## Memory

The snapshot takes four bytes per canvas pixel in addition to the canvas itself. If you need only a small region, pass the result of getImageData(x, y, width, height) to `fromImageData()`.

## Common mistake

A canvas that includes cross-origin images without read permission can fail with UNSUPPORTED_OPERATION. A canvas already using WebGL cannot supply a 2D context.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/browser-pixels.ts)

---

# toImageData()

PureJsImage 0.25.0

Get browser ImageData you can draw with `putImageData()` or edit as RGBA bytes. Import createImageLibrary from purejsimage/browser.

```ts
toImageData(options?: Readonly<AbortOptions>): Promise<ImageData>
```

## Example

Run `npm install purejsimage@0.25.0` in a browser project with an ES module bundler.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Serve the sample at /photo.jpg.

```js
import { createImageLibrary } from 'purejsimage/browser'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const response = await fetch('/photo.jpg')
if (!response.ok) throw new Error('Could not load photo.jpg')
const image = await images.open(await response.blob())
const pixels = await image.autoOrient()
  .resize({ width: 320 }).toImageData()

const canvas = document.createElement('canvas')
canvas.width = pixels.width
canvas.height = pixels.height
const ctx = canvas.getContext('2d')
if (!ctx) throw new Error('2D Canvas unavailable')
ctx.putImageData(pixels, 0, 0)
document.body.append(canvas)
```

**Expected result**  
With the sample at /photo.jpg, the page displays a 320 × 197 canvas. The image data contains 252,160 bytes.

## Parameters

- `options.signal` (`AbortSignal`). Cancel the operation while it processes the image. Default `None`.

## Returns

A promise for an ImageData object with straight RGBA8 samples in a Uint8ClampedArray.

## Memory

The browser adapter wraps a full RGBA8 output array. Resizing before `toImageData()` saves memory. Drawing also uses the canvas’s own pixel storage.

## Common mistake

Convert known non-sRGB colors to sRGB before drawing. For floating point input, map the values to display bytes first. Call this method before adding an encoder.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/browser-pixels.ts)

---

# blur()

PureJsImage 0.25.0

Soften an image with a Gaussian blur. For a small preview, resize first so the blur width is measured in output pixels.

```ts
blur(options?: BlurOptions): Image
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Save the sample as photo.jpg beside the script.

```js
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
await photo.autoOrient().resize({ width: 320 })
  .blur({ sigma: 2 })
  .jpeg({ quality: 85 }).toFile('soft.jpg')
```

**Expected result**  
The sample produces `soft.jpg`, a 320 × 197 JPEG with softened edges. With `sigma: 2`, the filter reaches six pixels in each direction.

## Parameters

- `options.sigma` (`number`). Gaussian standard deviation in pixels, from 0.3 to 10. The radius is three times this value rounded up. At the edges, the filter repeats the nearest pixel. Default `1`.

## Returns

A new Image with the same dimensions and 8-bit gray, RGB or straight RGBA format. Alpha stays unchanged.

## Memory

The filter holds neighboring rows. Larger sigma values increase the number of rows it needs. Resizing first also shortens those rows.

## Common mistake

A sigma of 0.3 passes pixels through. Blur keeps the alpha edge sharp. Hidden colors in transparent pixels can bleed into visible pixels. For opaque output, flatten onto the final background before blurring.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/sharpen.ts)

---

# grayscale()

PureJsImage 0.25.0

Turn an 8-bit image into one gray channel. The value for each pixel is 0.2126 × red + 0.7152 × green + 0.0722 × blue, rounded to the nearest byte.

```ts
grayscale(): Image
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

```js
import { createImageLibrary } from 'purejsimage'

const images = createImageLibrary([])
const redAndGreen = images.fromRaw(
  Uint8Array.of(255, 0, 0, 255, 0, 255, 0, 0),
  { width: 2, height: 1, format: 'rgba8' },
)
const gray = await redAndGreen.grayscale().toRaw()
console.log(gray.format, gray.alpha, [...gray.data])
```

**Expected result**  
The console shows `gray8`, `none` and `[54, 182]`. Even the fully transparent green pixel contributes its color.

## Parameters

No parameters.

## Returns

A new Image with the same dimensions in gray8. Existing gray8 pixels pass through unchanged.

## Memory

The filter processes one row at a time. A packed gray8 result takes one byte per pixel, compared with four for RGBA8.

## Common mistake

Grayscale drops alpha. For a monochrome RGBA image with the original transparency, use `modulate({ saturation: 0 })`.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/color-filters.ts)

---

# modulate()

PureJsImage 0.25.0

Change brightness, saturation, hue or lightness while keeping the original alpha. Use saturation zero for a monochrome image with transparent edges.

```ts
modulate(options?: ModulateOptions): Image
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

```js
import { createImageLibrary } from 'purejsimage'

const images = createImageLibrary([])
const red = images.fromRaw(Uint8Array.of(255, 0, 0, 128), {
  width: 1, height: 1, format: 'rgba8',
})
const muted = await red.modulate({ saturation: 0 }).toRaw()
console.log([...muted.data])
```

**Expected result**  
The console shows `[54, 54, 54, 128]`. The red becomes gray and the alpha remains 128.

## Parameters

- `options.brightness` (`number`). Multiply color values by a factor from 0 to 10. A factor of 0.5 halves them. Default `1`.

- `options.saturation` (`number`). Scale the color difference from gray by a factor from 0 to 10. Values above 1 intensify colors. Default `1`.

- `options.hue` (`number`). Rotate the color channels in the Rec. 709 Cb/Cr plane by a finite number of degrees. Positive angles turn Cb toward Cr. Default `0`.

- `options.lightness` (`number`). Add a value from −255 to 255 to luma after applying brightness. For example, 10 lifts black to gray level 10. Default `0`.

## Returns

A new Image with the same dimensions and 8-bit gray, RGB or straight RGBA format. With no options the pixels pass through.

## Memory

The filter uses the current row and keeps the original number of channels. Use `grayscale()` if you only need one byte per pixel and can discard alpha.

## Common mistake

Gray input responds only to brightness and lightness. Color values round and clip to the 0 to 255 range, so a large brightness increase can erase highlight detail.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/color-filters.ts)

---

# sharpen()

PureJsImage 0.25.0

Make edges clearer after resizing. Each gray or RGB channel gains a fraction of the difference between the original value and a Gaussian blur.

```ts
sharpen(options?: SharpenOptions): Image
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Save the sample as photo.jpg beside the script.

```js
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
const small = photo.autoOrient().resize({ width: 640 })
await small.jpeg({ quality: 90 }).toFile('before.jpg')
await small.sharpen({ sigma: 1, amount: 0.7, threshold: 3 })
  .jpeg({ quality: 90 }).toFile('after.jpg')
```

**Expected result**  
Compare `before.jpg` and `after.jpg` at 100% zoom. Both are 640 × 395 for the sample. Look at the edges of small text in `after.jpg`.

## Parameters

- `options.sigma` (`number`). Gaussian standard deviation in pixels, from 0.3 to 10. The radius is three times this value rounded up. At the edges, the filter repeats the nearest pixel. Default `1`.

- `options.amount` (`number`). Multiply the difference by a factor from 0 to 10 before adding it back. Zero disables sharpening. Default `1`.

- `options.threshold` (`number`). Skip differences smaller than this many byte levels, from 0 to 255. Raise the threshold to avoid amplifying small variations in smooth areas. Default `0`.

## Returns

A new Image with the same dimensions and 8-bit gray, RGB or straight RGBA format. The filter keeps alpha unchanged.

## Memory

The filter keeps neighboring rows for the Gaussian blur. The example runs the resize twice to save the comparison. For a single output, omit the first write.

## Common mistake

A large amount can create bright or dark outlines. Set the final dimensions before sharpening. Hidden colors in transparent pixels affect nearby edges. For opaque output, flatten onto the final background first.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/sharpen.ts)

---

# text()

PureJsImage 0.25.0

Draw a caption or watermark with a font you supply. For the example, put a TrueType font named `caption.ttf` beside `photo.jpg`.

```ts
text(value: string, options: TextOptions): Image
```

## Additional options

Use `loadBitmapFont` from purejsimage/text for a text BMFont descriptor and decoded pages. Use `fontStack([primary, fallback])` to try up to 16 loaded fonts per code point. The first font sets the baseline and line spacing. Set letterSpacing in pixels. For gradient text, omit color and pass a gradient from purejsimage/drawing. Stroke uses width and color. Shadow uses dx, dy and color.

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Save the sample as photo.jpg beside the script.

Supply a TrueType font named caption.ttf.

```js
import { readFile } from 'node:fs/promises'
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { loadFont } from 'purejsimage/text'

const images = createImageLibrary([jpegCodec])
const font = loadFont(await readFile('caption.ttf'))
const photo = await images.open('photo.jpg')
await photo.autoOrient().resize({ width: 640 })
  .text('DRAFT', {
    font, size: 28, color: '#e02040', left: 16, top: 16,
  })
  .jpeg({ quality: 90 }).toFile('proof.jpg')
```

**Expected result**  
The sample creates a 640 × 395 `proof.jpg` with a red DRAFT label near the upper left. The text box starts 16 pixels from the top and left.

## Parameters

- `value` (`string`). Text to draw, up to 16,384 UTF-16 code units. Use a newline to start another line.

- `options.font` (`TextFont`). Pass TrueType or OpenType bytes to `loadFont()` from purejsimage/text. Reuse the returned font across images.

- `options.size` (`number`). Font em size in pixels. Use a positive number up to 4096. The visible letter height depends on the font.

- `options.color` (`Background`). Use #RRGGBB, #RRGGBBAA or transparent. Opacity also applies to the color’s alpha. Default `'#000000'`.

- `options.maxWidth` (`number`). Width of the text box in pixels. A positive width enables wrapping. Without it only explicit line breaks start new lines. Default `Width of the longest line`.

- `options.align` (`'left' | 'center' | 'right'`). Align lines within the text box. Use gravity, left and top to position the box on the image. Default `'left'`.

- `options.lineHeight` (`number`). Positive distance between consecutive baselines in pixels. Default `From the font metrics`.

- `options.gravity` (`CompositeGravity`). Place the box at center, north, south, east, west, northeast, northwest, southeast or southwest. Default `'southeast'`.

- `options.left` (`number`). Integer x coordinate of the left edge in pixels. Overrides horizontal placement only. Default `From gravity`.

- `options.top` (`number`). Integer y coordinate of the top edge in pixels. Overrides vertical placement only. Default `From gravity`.

- `options.opacity` (`number`). Multiply the alpha by a number from 0 (invisible) to 1 (original opacity). Default `1`.

## Returns

A new Image with the text drawn on the existing 8-bit gray, RGB or straight RGBA pixels. The canvas size stays the same.

## Memory

The renderer stores one byte per pixel in the visible text bounds and blends the mask into image rows. A single mask can use at most 16 MiB, subject to the image limits.

## Common mistake

Load font bytes before calling text(). A CSS family name will fail. Position the box after resizing to keep a fixed pixel margin. Parts of letters outside the image are clipped.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/text/index.ts)

---

# composite()

PureJsImage 0.25.0

Place a logo or badge on an image. The overlay can be an encoded PNG with transparency. By default it sits in the bottom right corner.

```ts
composite(overlay: Uint8Array, options?: CompositeOptions): Image
```

## Additional options

Pass an array of 1 to 64 overlays in paint order, for example `image.composite([{ input: logo, left: 0, top: 0 }])`. Use `blend: blendMode("multiply")` from purejsimage/rgba for a color blend. For raw images and drawing layers, `layers` can combine several operations in one pass. Animation renders can cache up to 8 MiB of small clipped encoded overlays, capped by maxDecodedBytes.

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Save the sample as photo.jpg beside the script.

```js
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { pngCodec } from 'purejsimage/codecs/png'

const images = createImageLibrary([jpegCodec, pngCodec])
const badge = await images.fromRaw(Uint8Array.of(0, 80, 255), {
  width: 1, height: 1, format: 'rgb8',
}).resize({ width: 32, kernel: 'nearest' }).png().toBuffer()

const photo = await images.open('photo.jpg')
await photo.autoOrient().resize({ width: 640 })
  .composite(badge, { left: 12, top: 12, opacity: 0.75 })
  .jpeg({ quality: 90 }).toFile('badge.jpg')
```

**Expected result**  
The sample produces `badge.jpg`, a 640 × 395 JPEG. A translucent blue 32 × 32 square starts 12 pixels from the top and left.

## Parameters

- `overlay` (`Uint8Array`). Encoded image bytes, including a Node.js Buffer. Register the overlay codec alongside the base image codec.

- `options.gravity` (`CompositeGravity`). Place the box at center, north, south, east, west, northeast, northwest, southeast or southwest. Default `'southeast'`.

- `options.left` (`number`). Integer x coordinate of the left edge in pixels. Overrides horizontal placement only. Default `From gravity`.

- `options.top` (`number`). Integer y coordinate of the top edge in pixels. Overrides vertical placement only. Default `From gravity`.

- `options.opacity` (`number`). Multiply the alpha by a number from 0 (invisible) to 1 (original opacity). Default `1`.

## Returns

A new Image with the overlay blended into the 8-bit gray, RGB or straight RGBA base. The output keeps the base dimensions.

## Memory

The operation copies the encoded bytes. The blend stores only the visible overlay pixels as it processes base rows. The overlay decoder also needs working memory and uses the same input limits.

## Common mistake

Encode raw overlay pixels before passing them here. Negative offsets clip the overlay. A box entirely outside the base has no visible effect.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/composite.ts)

---

# lut()

PureJsImage 0.25.0

Map each byte value through a 256-entry lookup table. Use it to invert gray values, color a grayscale image or adjust RGBA channels independently.

```ts
lut(options: LutOptions): Image
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

```js
import { createImageLibrary } from 'purejsimage'

const images = createImageLibrary([])
const gray = images.fromRaw(Uint8Array.of(0, 128, 255), {
  width: 3, height: 1, format: 'gray8',
})
const table = new Uint8Array(256 * 3)
for (let i = 0; i < 256; i++) {
  table[i * 3] = i
  table[i * 3 + 2] = 255 - i
}
const colored = await gray.lut({ format: 'rgb8', table }).toRaw()
console.log([...colored.data])
```

**Expected result**  
The three pixels become blue, purple and red. The console shows `[0, 0, 255, 128, 0, 127, 255, 0, 0]`.

## Parameters

- `options.format` (`LutPixelFormat`). Choose gray8, rgb8 or rgba8 for gray8 input. With rgba8 input the output must also be rgba8.

- `options.table` (`Uint8Array`). Store all output channels together for each value from 0 through 255. Supply exactly 256 bytes for gray8, 768 for rgb8 or 1024 for rgba8.

## Returns

A new Image with unchanged dimensions and the requested output format.

## Memory

The table takes at most 1024 bytes. The transform allocates output in pixel blocks. Calling `toRaw()` collects the complete result in memory.

## Common mistake

For an RGB photo, call `grayscale()` before applying a color palette. For RGBA, each channel uses its own index. Set `table[4 * i + 3]` to `i` for each value to preserve alpha.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/lut.ts)

---

# jpeg()

PureJsImage 0.25.0

Save a photo as a JPEG. For a thumbnail, orient and resize the photo first. If you need to rotate a JPEG without another round of compression, use `preserveCoefficients`.

```ts
jpeg(options?: JpegEncodeOptions): Image
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Save the sample as photo.jpg beside the script.

```js
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
await photo.autoOrient()
  .resize({ width: 350, withoutEnlargement: true })
  .jpeg({ quality: 82, optimize: true })
  .toFile('thumbnail.jpg')
```

**Expected result**  
The sample photo produces a 350 × 216 baseline JPEG named `thumbnail.jpg`.

## Parameters

- `options.quality` (`number`). Integer from 1 to 100. Higher values preserve more detail and usually cost more bytes. Even 100 can change pixels. Default `80`.

- `options.background` (`Background`). Color behind transparent pixels. Use `#RRGGBB` or `#RRGGBBAA`. JPEG uses the RGB part only. The value `transparent` also gives a white background. Default `'#ffffff'`.

- `options.chromaSubsampling` (`'420' | '422' | '444'`). Choose `444` to keep full color detail around text and sharp edges. `422` halves horizontal color resolution. `420` halves it in both directions. Optimized JPEG defaults to `444` at quality 95 and above. Default `'420' unless optimized at quality 95 or higher`.

- `options.optimize` (`boolean`). Spend more time looking for a smaller file. This changes how the encoder rounds coefficients, so compare the resulting image as well as its size. Default `false`.

- `options.progressive` (`boolean`). Write several scans so viewers can show a coarse preview as the file arrives. The default writes a baseline JPEG. Default `false`.

- `options.restartInterval` (`number`). Insert a restart marker every 1 to 65,535 minimum coded units (MCUs). A decoder can resume at a marker. Zero disables markers. Default `0`.

- `options.preserveCoefficients` (`boolean`). Reorder the original quantized JPEG coefficients and write a sequential JPEG. Supports eligible 8-bit Huffman grayscale and YCbCr JPEGs, including progressive input. Use only with orientation, quarter turns, flips and aligned crops. The only other JPEG option allowed is `trimEdges`. To retain EXIF or an ICC profile, call `keepExif()` or `keepIcc()` before encoding. Default `false`.

- `options.trimEdges` (`boolean`). With `preserveCoefficients: true`, allow the transform to drop a partial block that would move to the top or left edge. This can reduce the output dimensions. Crop origins must still align with the current MCU grid. For 4:2:0 use multiples of 16 on both axes. For 4:2:2 use multiples of 16 horizontally and 8 vertically. A quarter turn swaps these axes. Default `false`.

## Returns

A new image pipeline. Call `toFile()` to write the JPEG in Node.js or `toUint8Array()` to collect the bytes in either runtime.

## Memory

Baseline encoding works in rows. With `optimize`, it samples up to 1 MiB of coefficients. Progressive output and coefficient transforms retain a full image of 16-bit coefficients. A progressive JPEG input also needs coefficient storage while decoding.

## Common mistake

A fixed quality cannot guarantee an upload size. Use `encodeToSize()` for a byte limit. To keep transparency, choose PNG or WebP.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/image-core.ts)

---

# png()

PureJsImage 0.25.0

Write an 8-bit or 16-bit PNG. Keep the default for exact pixel values, compare lossless filters with `optimize`, or reduce the color count with `quantize`. Open an animation with `animated: true` to write APNG.

```ts
png(options?: PngEncodeOptions): Image
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Save the sample as photo.jpg beside the script.

```js
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { pngCodec } from 'purejsimage/codecs/png'

const images = createImageLibrary([jpegCodec, pngCodec])
const photo = await images.open('photo.jpg')
const preview = photo.resize({ width: 175 })
await preview.png({ optimize: true }).toFile('full-color.png')
await preview.png({ quantize: { colors: 64, dither: 0.4 } }).toFile('palette.png')
```

**Expected result**  
Both files measure 175 × 108 pixels with the sample. `full-color.png` keeps the resized pixels. `palette.png` uses at most 64 colors.

## Parameters

- `options.compressionLevel` (`number`). In Node.js choose an integer from 0 to 9. Zero skips compression and higher levels spend more time compressing. The browser CompressionStream path supports level 6. Default `6`.

- `options.palette` (`boolean`). For still 8-bit RGB or RGBA with at most 256 distinct colors, use an indexed PNG if it is smaller. This preserves each color and its alpha. Set to `false` to disable indexed output. Default `true`.

- `options.optimize` (`boolean`). For a still image, compare three lossless filter choices before writing. This takes more time and memory. Default `false`.

- `options.quantize` (`PngEncodeOptions['quantize']`). Pass an object to reduce 8-bit gray, RGB or RGBA data to a palette. An APNG shares one palette across all frames. Omit `optimize` and leave `palette` enabled. Default `off`.

- `options.quantize.colors` (`number`). Maximum number of palette entries, an integer from 2 to 256. Default `256`.

- `options.quantize.dither` (`number`). Error diffusion strength from 0 to 1. Increase it to smooth gradients. Keep it at zero for flat colors and crisp edges. Default `0`.

- `options.quantize.maxWorkingBytes` (`number`). Positive integer limit for sample storage and quantizer scratch buffers. It excludes compression and output storage. Default `67,108,864 (64 MiB)`.

## Returns

A new pipeline for PNG or APNG output. For APNG, the first frame is also the default still image.

## Memory

The automatic palette check holds compressed bytes until a 257th color appears or the image ends. Filter comparison can stage up to 16 MiB per candidate. APNG uses an extra canvas to detect changes. Quantization retains every input frame.

## Common mistake

Quantization can change transparency as well as color. For a logo with translucent edges, check it on light and dark backgrounds or use lossless output.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/image-core.ts)

---

# webp()

PureJsImage 0.25.0

Encode a photo as lossy WebP or keep screen text and graphics exact with lossless WebP. To convert an animation, open the input with `animated: true`.

```ts
webp(options?: WebpEncodeOptions): Image
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Save the sample as photo.jpg beside the script.

```js
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { webpCodec } from 'purejsimage/codecs/webp'

const images = createImageLibrary([jpegCodec, webpCodec])
const photo = await images.open('photo.jpg')
await photo.resize({ width: 350 })
  .webp({ quality: 80, lowMemory: true })
  .toFile('preview.webp')
```

**Expected result**  
The sample produces a 350 × 216 lossy WebP file named `preview.webp`.

## Parameters

- `options.quality` (`number`). Integer from 1 to 100 for lossy VP8 output. Higher values generally keep more detail. For exact pixels use `lossless: true`. Default `80`.

- `options.lossless` (`boolean`). Write VP8L instead of VP8. Omit `nearLossless` to keep the input samples unchanged. Default `false`.

- `options.effort` (`number`). Integer from 0 to 6. Higher lossless settings try more compression choices. For lossy WebP, 6 enables extra predictor, quantization and filter searches. Default `4 for lossless, standard search for lossy`.

- `options.nearLossless` (`number`). Requires `lossless: true`. An integer from 0 to 99 lets the encoder change pixels before VP8L compression. Zero makes the strongest adjustments. At 100 this step is off. Default `100`.

- `options.lowMemory` (`boolean`). For lossy output, choose encoding settings from the first band of rows. The file size and decoded pixels can differ from the default. Default `false`.

- `options.loop` (`number`). For animated output, total plays including the first, from 0 to 65,535. Zero repeats forever. Use 1 to play once. Default `source play count`.

## Returns

A new pipeline that writes a still or animated WebP when you request output.

## Memory

Lossy output normally stores full YUV planes. Low memory mode keeps 144 luma rows and 72 rows per chroma plane. Both retain compressed output and may need a full alpha plane. Lossless encoding keeps a 32-bit frame, up to 4 MiB for matching and the encoded payload. Animation keeps two frames and every compressed frame until it knows the file size.

## Common mistake

Combining `lowMemory` with `lossless` raises an error. For uploads with a hard byte limit, pass a lossy WebP pipeline to `encodeToSize()`.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/image-core.ts)

---

# gif()

PureJsImage 0.25.0

Save a still GIF or resize all frames of an animation. To keep the animation, pass `animated: true` to `open()`. The encoder writes only the rectangle that changed in each subsequent frame.

```ts
gif(options?: GifEncodeOptions): Image
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Save the sample as photo.jpg beside the script.

```js
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { gifCodec } from 'purejsimage/codecs/gif'

const images = createImageLibrary([jpegCodec, gifCodec])
const photo = await images.open('photo.jpg')
await photo.resize({ width: 175 })
  .gif({ dither: 0.6 })
  .toFile('preview.gif')
```

**Expected result**  
The sample produces a single 175 × 108 GIF frame in `preview.gif`.

## Parameters

- `options.dither` (`number`). Floyd-Steinberg dithering strength from 0 to 1. This applies when a frame needs more than 256 colors. Use zero for flat graphics and increase it to smooth gradients in photos. Default `1`.

- `options.loop` (`number`). Number of repeats after the first play, from 0 to 65,535. Zero repeats forever. A value of 1 plays twice. Omit it to keep the source animation’s play count. Default `source repeat count, otherwise 0`.

## Returns

A new pipeline that writes GIF89a output with a palette for each frame.

## Memory

The encoder keeps the current input frame and the previous frame to choose a palette and locate changes. Animated decoding also needs a canvas for combining frames.

## Common mistake

GIF has one transparent palette entry. Alpha values below 128 become transparent and the rest become opaque. Use APNG or WebP for partially transparent edges.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/image-core.ts)

---

# avif()

PureJsImage 0.25.0

Encode an AVIF still, grid or animation. Color photos default to 8-bit YUV 4:2:0. Transparent pixels get separate alpha unless you specify a solid background.

```ts
avif(options?: AvifEncodeOptions): Image
```

## Additional options

Use `image.avif({ lossless: 'rgb' })` to preserve RGB and alpha at the chosen bit depth, including colors under transparent pixels. This mode stores 4:4:4 color. Omit `quality`, `effort`, `alpha` and `background`. Color and alpha use 64-row bands with four preceding rows. The encoder checks the padded image size and keeps the compressed data until it writes the file.

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Save the sample as photo.jpg beside the script.

```js
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { avifCodec } from 'purejsimage/codecs/avif'

const images = createImageLibrary([jpegCodec, avifCodec])
const photo = await images.open('photo.jpg')
await photo.resize({ width: 96, height: 64, fit: 'cover' })
  .avif({ quality: 72, effort: 1 })
  .toFile('preview.avif')
```

**Expected result**  
The example crops the photo to fill a 96 × 64 AVIF named `preview.avif`.

## Parameters

- `options.bitDepth` (`8 | 10 | 12`). Scale 8-bit or 16-bit samples to this precision before encoding. Default `8`.

- `options.chromaSubsampling` (`'420' | '444'`). Choose 444 for full color resolution in lossy stills. Odd-sized color grids require 444.

- `options.tileSize` (`number`). Write a still as a grid. Choose a multiple of 64 from 64 to 2048, such as 512.

- `options.keyFrameInterval` (`number`). Animation frames are independent by default. Set 2 to 65535 to predict intervening frames from a reference frame. Default `1`.

- `options.loop` (`number`). Total animation plays from 1 to 65535. Use 0 to repeat forever. Default `source play count`.

- `options.quality` (`number`). Lossy color quality, an integer from 1 to 100. Higher settings keep more detail. The scale differs from JPEG and WebP. Default `72`.

- `options.effort` (`number`). Choose 1 for fast quantization or 2 to try more color predictors and weigh detail against the number of bytes. Default `1`.

- `options.lossless` (`boolean | 'rgb'`). Use `true` to preserve the converted 4:2:0 planes and alpha. Use `rgb` to preserve RGB and alpha at the chosen bit depth. Default `false`.

- `options.alpha` (`number`). For lossy AVIF, set an integer from 1 to 100 to compress alpha with some loss. Omit this option to keep sharp transparency edges. Default `exact`.

- `options.background` (`Background`). Flatten onto an opaque background such as `#ffffff` or `#ffffffff`. Translucent backgrounds are rejected. Omit this option to preserve transparency. Default `keep alpha`.

## Returns

A new AVIF output pipeline. To check whether the file contains alpha, reopen the encoded bytes and call `metadata()`. Before encoding, metadata describes the input.

## Memory

Use a grid for large stills. Lossless 4:2:0 encoding uses up to 72 luma rows. Exact alpha uses up to 68 padded rows. The encoder retains compressed data until it writes the container. Predicting animation frames keeps a reference picture per track.

## Common mistake

Converting RGB to 4:2:0 reduces color resolution before compression. Even `lossless: true` can change RGB values. For exact 8-bit RGB pixels, use the `rgb` mode.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/image-core.ts)

---

# jpegxl()

PureJsImage 0.25.0

Save a still image as JPEG XL. The default preserves supported pixel values. For a smaller photo, choose lossy mode and adjust `distance`.

```ts
jpegxl(options?: JpegXlEncodeOptions): Image
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Save the sample as photo.jpg beside the script.

```js
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { jpegxlCodec } from 'purejsimage/codecs/jpegxl'

const images = createImageLibrary([jpegCodec, jpegxlCodec])
const photo = await images.open('photo.jpg')
await photo.resize({ width: 96, height: 64, fit: 'cover' })
  .jpegxl({ mode: 'lossy', distance: 1, effort: 1 })
  .toFile('preview.jxl')
```

**Expected result**  
The example writes a 96 × 64 lossy JPEG XL image to `preview.jxl`.

## Parameters

- `options.mode` (`'lossless' | 'lossy'`). Use lossless for exact samples. Choose lossy for VarDCT photo compression. Only lossy mode accepts `distance` and `progressive`. Default `'lossless'`.

- `options.distance` (`number`). A value from 0.25 to 25. Lower values ask the encoder to preserve more detail. The result depends on the image. Default `1 in lossy mode`.

- `options.progressive` (`boolean`). In lossy mode, let compatible viewers display the image in stages. Default `false`.

- `options.effort` (`1 | 3 | 5 | 7 | 9`). Higher effort spends more time searching for a smaller encoding. Lossy effort 9 tries additional complete encodes and can be slow. Default `1 for lossless, 3 for lossy`.

- `options.container` (`boolean`). Write the JPEG XL container. Set to `false` for a bare codestream when the image and metadata allow it. Default `true`.

- `options.gainMap` (`boolean`). Keep a compatible JPEG XL gain map by default. Use true to require a map or false to strip it. A bare codestream cannot carry a map.

- `options.codestreamLevel` (`'auto' | 5 | 10`). Automatically choose the lowest valid level. Forcing level 5 rejects images that need level 10. Level 10 requires the container. Default `'auto'`.

- `options.maxWorkingBytes` (`number`). Positive integer limit for buffers owned by the encoder, including staged pixels, temporary storage and output buffers. Default `maxDecodedBytes (normally 1 GiB)`.

- `options.maxOutputBytes` (`number`). Positive integer limit on the complete file including container and metadata, up to 128 MiB. The encoder fails if the output exceeds it. Default `134,217,728 (128 MiB)`.

- `options.sampleBitDepth` (`JpegXlEncodeOptions['sampleBitDepth']`). Declare the number of meaningful bits when it differs from the storage depth. For example, set 12 for unscaled values from 0 to 4,095 in 16-bit storage. Samples must fit the declared range. Default `input storage depth`.

- `options.alphaBitDepth` (`JpegXlEncodeOptions['alphaBitDepth']`). Declare a separate alpha precision for compatible RGBA input. Default `color depth`.

- `options.orientation` (`1 | 2 | 3 | 4 | 5 | 6 | 7 | 8`). Store a display orientation in the header. To rotate the pixels based on the source tag, use `autoOrient()` before encoding. Default `1`.

- `options.intrinsicSize` (`JpegXlEncodeOptions['intrinsicSize']`). Declare intrinsic `width` and `height` as positive integers. This writes metadata. Call `resize()` to change pixel dimensions.

- `options.toneMapping` (`JpegXlEncodeOptions['toneMapping']`). Supply luminance metadata with `intensityTarget`, `minNits`, `relativeToMaxDisplay` and `linearBelow`. Numbers must fit finite half precision. The minimum luminance cannot exceed the target.

## Returns

A new pipeline that encodes JPEG XL when you write or collect the output.

## Memory

The encoder holds the complete image it receives. Resize before encoding to reduce that cost. The working limit excludes caller buffers, sink storage and the JavaScript heap.

## Common mistake

Pixel losslessness does not preserve the source JPEG file byte for byte. To recover an eligible JPEG exactly, use `transcodeJpegToJpegXl()` from `purejsimage/jpegxl` with `reconstruction: "required"`.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/image-core.ts)

---

# encodeToSize()

PureJsImage 0.25.0

Fit a still JPEG or lossy WebP into an upload limit. Import `encodeToSize` from `purejsimage/encode-to-size`. It runs the pipeline and returns the highest tested quality that fits at the selected dimensions.

```ts
encodeToSize(image: Image, options: SizeTargetOptions): Promise<SizeTargetResult>
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Save the sample as photo.jpg beside the script.

```js
import { writeFile } from 'node:fs/promises'
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { encodeToSize } from 'purejsimage/encode-to-size'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
const upload = await encodeToSize(photo.jpeg({ quality: 90 }), {
  maxBytes: 100_000,
  minQuality: 45,
  fallbackWidth: 640,
})
await writeFile('upload.jpg', upload.data)
console.log(upload.width, upload.height, upload.quality, upload.bytes)
```

**Expected result**  
With the sample in 0.25.0, the first size exceeds the limit. The console prints `640 395 90 87677`. That means `upload.jpg` is 640 × 395 at quality 90 and uses 87,677 bytes.

## Parameters

- `image` (`Image`). Pass a pipeline with one JPEG or lossy WebP output. Its `quality` sets the upper bound. Omit quality to start at 100, even though a normal JPEG or WebP encode defaults to 80.

- `options.maxBytes` (`number`). Required positive integer. The entire encoded file must fit, including metadata and container overhead. A decimal 100 KB limit is 100,000 bytes.

- `options.minQuality` (`number`). Lowest allowed quality, an integer from 1 up to the quality on the output pipeline. Default `1`.

- `options.maxAttempts` (`number`). Total number of trial encodes across both sizes, from 1 to 100. A single attempt tests only the highest quality. Default `10`.

- `options.fallbackWidth` (`number`). Allow a second, proportionally smaller width in pixels. Choose a positive integer below the first output width. The search tries it if the minimum quality misses the target and attempts remain. Default `keep dimensions`.

- `options.maxCacheBytes` (`number`). Limit cached downsized pixels for repeat trials. Use zero to disable reuse. The cache also respects `maxDecodedBytes`. Default `8,388,608 (8 MiB)`.

- `options.sink` (`ImageSink`). Write only the selected file to the sink. If no candidate fits, the sink stays untouched. Default `return bytes in data`.

- `options.signal` (`AbortSignal`). Pass an AbortController signal to cancel the search.

## Returns

A promise for `format`, `width`, `height`, `quality`, `bytes` and `attempts`. Without a sink, the result also includes `data` as a Uint8Array. If no tested file fits, the promise rejects with `LIMIT_EXCEEDED`.

## Memory

During the search, the best file and current trial can each use up to `maxBytes`. Cached pixels and codec buffers are additional. A sink avoids collecting the selected chunks into another Uint8Array.

## Common mistake

File size can rise or fall between adjacent quality settings. A limited search can miss a better fit. Allow enough attempts for the smaller width, or lower the minimum quality.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/encode-to-size.ts)

---

# bmp()

PureJsImage 0.25.0

Write an uncompressed Windows bitmap for older desktop software. Use 24-bit RGB for opaque photos or 32-bit RGBA for transparency.

```ts
bmp(options?: BmpEncodeOptions): Image
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Save the sample as photo.jpg beside the script.

```js
import { createImageLibrary } from 'purejsimage'
import { bmpCodec } from 'purejsimage/codecs/bmp'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec, bmpCodec])
const photo = await images.open('photo.jpg')
const bmp = await photo.resize({ width: 320 }).bmp({ alpha: false }).toBuffer()

const result = await images.open(bmp)
const { bitDepth, hasAlpha } = await result.metadata()
console.log(bitDepth, hasAlpha)
```

**Expected result**  
Prints `24 false`. The preview has 24 bits per pixel and no alpha channel.

## Parameters

- `options.alpha` (`boolean`). Write a 32-bit bitmap with an alpha channel. Set this to `false` for a 24-bit bitmap. Default `true for RGBA input, false otherwise`.

## Returns

A new image pipeline. Call `toBuffer()` to get BMP bytes or `toFile()` to save a `.bmp` file.

## Memory

The encoder writes rows from top to bottom. An uncompressed file can be large, so use `toFile()` or `toSink()` to avoid collecting it in memory.

## Common mistake

Setting `alpha` to `false` drops transparency and keeps the underlying RGB values. To put the image on a solid background, use `convertPixelFormat()` with `alphaRemoval` first.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/image-core.ts)

---

# ico()

PureJsImage 0.25.0

Make a favicon or Windows icon with several sizes in one file. Each size fits the picture inside a transparent square.

```ts
ico(options?: IcoEncodeOptions): Image
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Save the sample as photo.jpg beside the script.

```js
import { createImageLibrary } from 'purejsimage'
import { icoCodec } from 'purejsimage/codecs/ico'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec, icoCodec])
const photo = await images.open('photo.jpg')
const icon = await photo
  .resize({ width: 256, height: 256, fit: 'cover' })
  .ico({ sizes: [16, 32, 48, 256] })
  .toBuffer()

const result = await images.open(icon)
console.log((await result.metadata()).frames)
```

**Expected result**  
Prints `4`. The icon contains 16, 32, 48 and 256 px versions of the same square crop.

## Parameters

- `options.sizes` (`readonly number[]`). Supply 1 to 16 whole numbers from 1 to 256 pixels. The encoder removes duplicates and sorts the sizes. Entries below 256 use 32-bit BMP. A 256-pixel entry uses PNG. Default `[16, 32, 48]`.

## Returns

A new image pipeline. Call `toFile("favicon.ico")` to write the icon in Node.js.

## Memory

The encoder holds one full RGBA frame and the encoded entries. Resize a large photo to the largest icon size first.

## Common mistake

A wide photo leaves transparent space above and below the image. Use `fit: "cover"` before `ico()` to crop it to a square.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/image-core.ts)

---

# hdr()

PureJsImage 0.25.0

Write a Radiance HDR image from floating-point RGB samples. RGBE stores the three color channels with a shared exponent, so it can represent highlights above 1.

```ts
hdr(options?: HdrEncodeOptions): Image
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

```js
import { createImageLibrary } from 'purejsimage'
import { hdrCodec } from 'purejsimage/codecs/hdr'

const images = createImageLibrary([hdrCodec])
const pixels = new Float32Array([4, 0.5, 0, 0, 1, 2])
const image = images.fromRaw(pixels, { width: 2, height: 1, format: 'rgbf32' })
const hdr = await image.hdr({ exposure: 1.25 }).toBuffer()

const result = await images.open(hdr)
const { format, data } = await result.toRaw()
console.log(format, data[0])
```

**Expected result**  
Prints `rgbf32 4.015625`. The red value stays above 1. RGBE rounding changes it slightly.

## Parameters

- `options.exposure` (`number`). Write a positive, finite exposure value in the file header. This does not multiply the pixels. Default `omitted`.

- `options.gamma` (`number`). Write a positive, finite gamma value in the header. This does not apply a gamma curve. Default `omitted`.

## Returns

A new image pipeline that encodes Radiance RGBE when you request output.

## Memory

The encoder processes one scanline at a time. `toBuffer()` also holds the complete encoded file.

## Common mistake

Radiance RGBE cannot store transparency or negative values. Negative or non-finite samples fail during encoding. Starting with an 8-bit photo cannot recover clipped highlights.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/image-core.ts)

---

# qoi()

PureJsImage 0.25.0

Save 8-bit RGB or RGBA pixels without loss for an application that reads Quite OK Image (QOI) files.

```ts
qoi(options?: QoiEncodeOptions): Image
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

```js
import { createImageLibrary } from 'purejsimage'
import { qoiCodec } from 'purejsimage/codecs/qoi'

const images = createImageLibrary([qoiCodec])
const pixel = new Uint8Array([30, 120, 210, 128])
const image = images.fromRaw(pixel, { width: 1, height: 1, format: 'rgba8' })
const bytes = await image.qoi({ channels: 4 }).toBuffer()
const restored = await images.open(bytes)
const raw = await restored.toRaw()

console.log(Array.from(raw.data))
```

**Expected result**  
Prints `[30, 120, 210, 128]`. The round trip keeps all four channel values, including partial transparency.

## Parameters

- `options.channels` (`3 | 4`). Use `3` for RGB or `4` for RGBA. Choosing `3` discards the alpha channel. Default `4 for RGBA input, 3 otherwise`.

- `options.colorspace` (`'srgb' | 'linear'`). Label RGB samples as sRGB or linear in the QOI header. Default `'srgb'`.

## Returns

A new image pipeline. Call `toBuffer()` to get the encoded QOI bytes.

## Memory

The encoder works in rows with a 64-entry color index. `toBuffer()` stores the full encoded output.

## Common mistake

The colorspace flag only labels the samples. Setting it to `linear` does not convert sRGB pixels to linear light.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/image-core.ts)

---

# netpbm()

PureJsImage 0.25.0

Write pixel values in a simple format for tests or scientific tools. Use plain text to inspect a small image or binary output for larger arrays.

```ts
netpbm(options?: NetpbmEncodeOptions): Image
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

```js
import { createImageLibrary } from 'purejsimage'
import { netpbmCodec } from 'purejsimage/codecs/netpbm'

const images = createImageLibrary([netpbmCodec])
const pixels = new Uint8Array([0, 64, 128, 255])
const image = images.fromRaw(pixels, { width: 2, height: 2, format: 'gray8' })
const pgm = await image.netpbm({ format: 'pgm', ascii: true }).toBuffer()

console.log(new TextDecoder().decode(pgm))
```

**Expected result**  
Prints a plain PGM file. The `P2` header, dimensions `2 2` and maximum `255` precede the two rows `0 64` and `128 255`.

## Parameters

- `options.format` (`'pbm' | 'pgm' | 'ppm' | 'pam' | 'pfm'`). PBM is black and white. The defaults are PGM for grayscale, PPM for RGB, PAM for RGBA and PFM for floating-point samples. Default `Chosen from pixel format`.

- `options.ascii` (`boolean`). Use plain text for PBM, PGM or PPM. PAM and PFM are binary. Default `false`.

- `options.bitDepth` (`8 | 16`). Bits per sample for PGM, PPM and PAM. PBM uses one bit per pixel. Default `16 for 16-bit input, 8 otherwise`.

- `options.endian` (`'little' | 'big'`). Byte order for PFM floating-point samples. Default `'little'`.

- `options.scale` (`number`). Positive, finite PFM scale. Each stored float is the input value divided by this number. Default `1`.

## Returns

A new image pipeline. You can also call `pbm()`, `pgm()`, `ppm()`, `pam()` or `pfm()` directly.

## Memory

Integer formats write rows in order. PFM stores a full floating-point frame to write the rows from bottom to top.

## Common mistake

Omit both `ascii` and `bitDepth` for PFM. Even `ascii: false` is rejected for that format.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/image-core.ts)

---

# tga()

PureJsImage 0.25.0

Write a TGA texture for software that expects 24-bit RGB or 32-bit RGBA. Run-length encoding can save space when neighboring pixels repeat.

```ts
tga(options?: TgaEncodeOptions): Image
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

```js
import { createImageLibrary } from 'purejsimage'
import { tgaCodec } from 'purejsimage/codecs/tga'

const images = createImageLibrary([tgaCodec])
const pixels = new Uint8Array(64).fill(128)
const image = images.fromRaw(pixels, { width: 64, height: 1, format: 'gray8' })
const plain = await image.tga().toBuffer()
const compressed = await image.tga({ rle: true }).toBuffer()

console.log(plain.length, compressed.length)
```

**Expected result**  
Prints `236 48`. For this solid row, RLE reduces the file from 236 to 48 bytes.

## Parameters

- `options.alpha` (`boolean`). Use 32-bit output to include alpha. Set this to `false` for 24-bit RGB. Default `true for RGBA input, false otherwise`.

- `options.rle` (`boolean`). Use lossless run-length encoding (RLE) to store repeated pixels together. Default `false`.

## Returns

A new image pipeline that writes a TGA file when you request output.

## Memory

The encoder holds a row of pixels and, for RLE, its encoded bytes. This example also keeps both output buffers for comparison.

## Common mistake

RLE can increase file size on photographs or noisy textures. Compare both outputs when size matters.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/image-core.ts)

---

# tiff()

PureJsImage 0.25.0

Write an 8-bit RGB or RGBA TIFF. Use strips to read rows in sequence or tiles when a reader needs to zoom in on small areas.

```ts
tiff(options?: TiffEncodeOptions): Image
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Save the sample as photo.jpg beside the script.

```js
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { tiffCodec } from 'purejsimage/codecs/tiff'

const images = createImageLibrary([jpegCodec, tiffCodec])
const photo = await images.open('photo.jpg')
const tiff = await photo
  .tiff({ layout: 'tiles', tileWidth: 256, tileHeight: 256, format: 'auto' })
  .toBuffer()

const result = await images.open(tiff)
const { width, height } = await result.metadata()
console.log(width, height)
```

**Expected result**  
Prints `1400 864` for the sample photo. The tiled TIFF keeps the original dimensions.

## Parameters

- `options.layout` (`'strips' | 'tiles'`). Split the image into full-width strips or a grid of tiles. Default `'strips'`.

- `options.rowsPerStrip` (`number`). Positive whole number of rows for strip output. The default uses the uncompressed row size and includes at least one row. Default `About 128 KiB per strip`.

- `options.tileWidth` (`number`). Tile width in pixels. Use a positive multiple of 16 with `layout: "tiles"`. Default `256`.

- `options.tileHeight` (`number`). Tile height in pixels. Use a positive multiple of 16 with `layout: "tiles"`. Default `256`.

- `options.format` (`'classic' | 'bigtiff' | 'auto'`). BigTIFF uses 64-bit file offsets. With `auto`, the writer tries Classic TIFF first and switches to BigTIFF if needed. Default `'classic'`.

- `options.compression` (`'deflate'`). Compress each strip or tile independently with Deflate. Default `'deflate'`.

- `options.compressionLevel` (`number`). Use a whole number from 0 to 9 in Node.js. The browser requires `CompressionStream` and accepts only level 6. Default `6`.

- `options.predictor` (`'horizontal'`). Store changes between adjacent samples in each row before compression. Default `'horizontal'`.

## Returns

A new image pipeline. To write multiple pages or a pyramid, use `encodeTiffDocument()` from `purejsimage/tiff`.

## Memory

The encoder keeps compressed strips or tiles until it knows their file offsets. It avoids storing the full uncompressed image. `toBuffer()` also collects the encoded file.

## Common mistake

Tile dimensions require `layout: "tiles"`. Omit `rowsPerStrip` when writing tiles. This encoder does not write 16-bit samples.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/image-core.ts)

---

# encode()

PureJsImage 0.25.0

Choose the output codec by name. For example, `encode("jpeg", options)` works like `jpeg(options)`. Each supported format has its own TypeScript overload.

```ts
encode(format: 'jpeg', options?: JpegEncodeOptions): Image
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Save the sample as photo.jpg beside the script.

```js
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { pngCodec } from 'purejsimage/codecs/png'

const images = createImageLibrary([jpegCodec, pngCodec])
const photo = await images.open('photo.jpg')
const thumb = photo.resize({ width: 320 })
const jpeg = await thumb.encode('jpeg', { quality: 80 }).toBuffer()
const png = await thumb.encode('png').toBuffer()

console.log(jpeg.length, png.length)
```

**Expected result**  
Prints the JPEG and PNG sizes in bytes for the same 320-pixel-wide thumbnail.

## Parameters

- `format` (`'avif' | 'bmp' | 'gif' | 'hdr' | 'ico' | 'jpeg' | 'jpegxl' | 'netpbm' | 'png' | 'qoi' | 'tga' | 'tiff' | 'webp'`). Use an output format name registered with `createImageLibrary()`. For JPEG, use `jpeg`, even if your filename ends in `.jpg`.

- `options` (`Depends on format`). Pass the same options as the matching method, such as `JpegEncodeOptions` for JPEG or `PngEncodeOptions` for PNG. Default `Encoder defaults`.

## Returns

A new image pipeline with the selected output format. You can reuse the original pipeline for another format.

## Memory

Selecting the encoder does not process pixels. Each output runs the pipeline separately. This example keeps both encoded files in memory.

## Common mistake

A filename extension does not choose the encoder. Register the input and output codecs and select the format before calling `toFile()`.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/image-core.ts)

---

# toBuffer()

PureJsImage 0.25.0

Get the complete encoded file in memory. In Node.js the bytes are a Buffer.

```ts
toBuffer(options?: ImageExecutionOptions): Promise<Uint8Array>
toBuffer(options: ImageExecutionOptions & { resolveWithObject: true }): Promise<{ data: Uint8Array, info: ImageOutputInfo }>
```

## Additional options

Use `const { data, info } = await image.toBuffer({ resolveWithObject: true })` for encoded bytes, width, height, channels, format, MIME type and size in bytes. This reads the encoded header. Calling toBuffer without options still returns only the bytes.

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Save the sample as photo.jpg beside the script.

```js
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
const thumbnail = await photo.autoOrient()
  .resize({ width: 350, withoutEnlargement: true })
  .jpeg({ quality: 80 })
  .toBuffer()
console.log(Buffer.isBuffer(thumbnail), thumbnail.byteLength)
```

**Expected result**  
Prints `true 20537` with 0.25.0.

## Parameters

- `options.signal` (`AbortSignal`). Cancel this output operation, including reads from its source.

- `options.evidence` (`EvidenceContext`). Pass a session context from `purejsimage/evidence` to record the work.

- `options.resolveWithObject` (`boolean`). Return the encoded bytes in data and the output details in info. Default `false`.

## Returns

A promise for the encoded bytes by default, or for `{ data, info }` with `resolveWithObject: true`.

## Memory

The encoded chunks and the final buffer can coexist while the library joins them. Use `toSink()` if you can consume chunks as they arrive.

## Common mistake

Choose an encoder such as `jpeg()` first. To work with individual pixels, call `toRaw()` before encoding.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/image-core.ts)

---

# toUint8Array()

PureJsImage 0.25.0

Get encoded file bytes for a web response or another JavaScript API in Node.js or a browser.

```ts
toUint8Array(options?: Readonly<ImageExecutionOptions>): Promise<Uint8Array>
```

## Example

Run `npm install purejsimage@0.25.0` in a browser project with an ES module bundler.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Serve the sample at /photo.jpg.

```js
import { createImageLibrary } from 'purejsimage/browser'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const response = await fetch('/photo.jpg')
if (!response.ok) throw new Error(response.statusText)
const photo = await images.open(await response.blob(), {
  limits: { maxInputBytes: 12_000_000, maxPixels: 24_000_000 },
})
const bytes = await photo.autoOrient().resize({ width: 350 })
  .jpeg({ quality: 80 }).toUint8Array()
const preview = new Response(bytes, { headers: { 'Content-Type': 'image/jpeg' } })
console.log(preview.headers.get('Content-Type'), bytes.byteLength)
```

**Expected result**  
Prints `image/jpeg 20537` with 0.25.0. The second value is the preview size in bytes.

## Parameters

- `options.signal` (`AbortSignal`). Cancel this output operation, including reads from its source.

- `options.evidence` (`EvidenceContext`). Pass a session context from `purejsimage/evidence` to record the work.

## Returns

A promise for a Uint8Array containing the complete encoded file.

## Memory

Collects the full encoded file. Passing the bytes to another API can make an additional copy.

## Common mistake

Set the response Content-Type to match the chosen encoder. The byte array alone has no MIME type.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/image-core.ts)

---

# toBlob()

PureJsImage 0.25.0

Create a Blob for a browser upload, preview or download.

```ts
toBlob(options?: Readonly<ImageExecutionOptions>): Promise<Blob>
```

## Example

Run `npm install purejsimage@0.25.0` in a browser project with an ES module bundler.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Serve the sample at /photo.jpg.

```js
import { createImageLibrary } from 'purejsimage/browser'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const response = await fetch('/photo.jpg')
if (!response.ok) throw new Error(response.statusText)
const photo = await images.open(await response.blob(), {
  limits: { maxInputBytes: 12_000_000, maxPixels: 24_000_000 },
})
const preview = await photo.autoOrient().resize({ width: 350 })
  .jpeg({ quality: 80 }).toBlob()
const form = new FormData()
form.append('photo', preview, 'preview.jpg')
console.log(preview.type, preview.size, form.has('photo'))
```

**Expected result**  
Prints `image/jpeg 20537 true` with 0.25.0. The form contains the preview and is ready to upload.

## Parameters

- `options.signal` (`AbortSignal`). Cancel this output operation, including reads from its source.

- `options.evidence` (`EvidenceContext`). Pass a session context from `purejsimage/evidence` to record the work.

## Returns

A promise for a Blob with the output codec’s MIME type.

## Memory

The library collects the encoded bytes and copies them into a Blob. Resize before encoding to keep the output small.

## Common mistake

Choose an encoder before calling `toBlob()`. Changing the filename in FormData does not change the file format.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/image-core.ts)

---

# toSink()

PureJsImage 0.25.0

Consume encoded chunks as the encoder writes them. For example, calculate a file hash without keeping the whole output.

```ts
toSink(sink: ImageSink, options?: ImageWriteOptions): Promise<ImageWriteInfo | undefined>
```

## Additional options

Use `resolveWithObject: true` to get planned width, height, format, mimeType and the number of bytes sent to the sink. A sink that edits metadata can change the final size. The default return value is still undefined. Pass a signal to cancel blocked nodeSink or webSink writes.

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Save the sample as photo.jpg beside the script.

```js
import { createHash } from 'node:crypto'
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
const hash = createHash('sha256')
await photo.resize({ width: 350 }).jpeg({ quality: 80 }).toSink({
  async write(chunk) { hash.update(chunk) },
  async close() { console.log(hash.digest('hex')) },
  async abort() { hash.destroy() },
})
```

**Expected result**  
Prints a 64-character SHA-256 digest beginning with `bbe7ff06` for the resized sample.

## Parameters

- `sink` (`ImageSink`). Provide async methods `write(chunk)`, `close()` and `abort(reason)`. Finish each write before resolving its promise.

- `options.signal` (`AbortSignal`). Cancel this output operation, including reads from its source.

- `options.evidence` (`EvidenceContext`). Pass a session context from `purejsimage/evidence` to record the work.

## Returns

After the final write and successful close, the promise resolves to the output details with `resolveWithObject: true`, or to undefined by default.

## Memory

The hash consumes each chunk immediately. If your sink keeps chunks beyond a write, copy them first and account for that storage.

## Common mistake

Earlier writes may have succeeded when a later write fails. Discard partial output in `abort()` and publish only after `close()` succeeds.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/image-core.ts)

---

# toFile()

PureJsImage 0.25.0

Write an encoded image to a local path in Node.js.

```ts
toFile(path: string, options?: ImageFileOptions): Promise<ImageWriteInfo | undefined>
```

## Additional options

Use `toFile("thumb.png", { inferFormat: true })` to select a registered encoder by extension. An explicit encoder wins. Without inferFormat the extension has no effect. Use a fresh destination. Node file inputs cannot overwrite the same file through toFile. Pass `resolveWithObject: true` for the same output details as toSink.

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Save the sample as photo.jpg beside the script.

```js
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
await photo.autoOrient().resize({ width: 350 }).jpeg().toFile('thumb.jpg')

const saved = await images.open('thumb.jpg')
const { format, width, height } = await saved.metadata()
console.log(format, width, height)
```

**Expected result**  
Creates `thumb.jpg`, reopens it and prints `jpeg 350 216`.

## Parameters

- `path` (`string`). A new output path in an existing directory. Relative paths start at the process working directory.

- `options.signal` (`AbortSignal`). Cancel this output operation, including reads from its source.

- `options.evidence` (`EvidenceContext`). Pass a session context from `purejsimage/evidence` to record the work.

## Returns

After the file closes, the promise resolves to the output details with `resolveWithObject: true`, or to undefined by default.

## Memory

Writes chunks to disk without collecting the full encoded file in a return buffer. The codec and transforms still need working memory.

## Common mistake

The encoder sets the format, so `photo.jpeg().toFile("thumb.png")` still writes JPEG bytes. To save a PNG, register `pngCodec` alongside `jpegCodec` and use `photo.png().toFile("thumb.png")`. Use a different path from your input. An existing file can be overwritten or removed on failure. Browsers should use `toBlob()`.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/image-core.ts)

---

# perceptualHash()

PureJsImage 0.25.0

Make a 64-bit fingerprint of a photo to find visually similar images.

```ts
perceptualHash(image: Image, options?: AbortOptions): Promise<string>
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Save the sample as photo.jpg beside the script.

```js
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { perceptualHash } from 'purejsimage/similarity'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
console.log(await perceptualHash(photo.autoOrient()))
```

**Expected result**  
The sample photo prints `db0f2438257135f3`.

## Parameters

- `image` (`Image`). A still image or selected frame. Call `autoOrient()` first to compare photos as displayed.

- `options.signal` (`AbortSignal`). Cancel the operation with an AbortController. Default `undefined`.

## Returns

A promise for 16 lowercase hexadecimal digits. Compare two results with `hammingDistance()`.

## Memory

The helper renders a 32 × 32 RGBA preview, composites it over white and calculates a grayscale hash. Decoding the source can use more memory.

## Common mistake

Jimp uses a different hash algorithm. Recompute stored hashes from the source images before comparing them here.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/similarity.ts)

---

# hammingDistance()

PureJsImage 0.25.0

Count how many bits differ between two image fingerprints.

```ts
hammingDistance(a: string, b: string): number
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

```js
import { hammingDistance } from 'purejsimage/similarity'

const first = 'db0f2438257135f3'
const second = 'db0f2438257135f0'
console.log(hammingDistance(first, second))
```

**Expected result**  
Prints `2`. The final digits `3` and `0` differ in two bits.

## Parameters

- `a` (`string`). The first 16-digit hexadecimal hash, including any leading zeros.

- `b` (`string`). The second 16-digit hexadecimal hash. Both inputs accept uppercase or lowercase letters.

## Returns

An integer from 0 for identical hashes to 64 when every bit differs. Invalid hashes throw `INVALID_INPUT`.

## Memory

The comparison uses two 32-bit groups per hash. It never reads the image files.

## Common mistake

Two solid colors can have identical hashes. Review the original images before deleting a possible duplicate.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/similarity.ts)

---

# measureText()

PureJsImage 0.25.0

Measure a caption before drawing it. Use the same font and layout options with `text()`.

```ts
measureText(value: string, options: TextOptions): TextMeasurement
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

Supply a TrueType font named caption.ttf.

```js
import { readFile } from 'node:fs/promises'
import { loadFont, measureText } from 'purejsimage/text'

const font = loadFont(await readFile('caption.ttf'))
const style = { font, size: 16, maxWidth: 200, lineHeight: 20 }
const layout = measureText('A\nB', style)
console.log(layout.lineCount, layout.boxWidth)
```

**Expected result**  
Prints `2 200` for two lines in a 200-pixel alignment box.

## Parameters

- `value` (`string`). Text to lay out, up to 16,384 UTF-16 code units. Newlines start new lines.

- `options.font` (`TextFont`). Load font bytes with `loadFont()` or `loadFontAsync()`. Supply a TrueType font named `caption.ttf` for the example.

- `options.size` (`number`). Font size in pixels, greater than 0 and at most 4,096.

- `options.maxWidth` (`number`). Wrap lines at this width in pixels and use it for the alignment box. Default `No wrapping limit`.

- `options.lineHeight` (`number`). Distance in pixels between consecutive baselines. The default includes the font’s line gap. Default `Font metrics`.

## Returns

Read `width` for the longest line, `boxWidth` for alignment, `height` for the full layout and `lineCount` for the number of lines. Empty text gives four zeros.

## Memory

Measurement lays out glyphs and lines in memory without drawing a mask or allocating an image. Reuse the loaded font for more captions.

## Common mistake

A single wide glyph can exceed `maxWidth`. Letters can also extend past their measured advances, so leave some padding when cropping.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/text/index.ts)

---

# createPngCodec()

PureJsImage 0.25.0

Choose how to handle a missing palette entry or extra decompressed bytes in PNG and APNG files.

```ts
createPngCodec(options?: Readonly<PngCodecOptions>): ImageCodec
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

```js
import { createImageLibrary } from 'purejsimage'
import { createPngCodec } from 'purejsimage/codecs/png'

// A 3 × 2 PNG whose second pixel points past the palette.
const bytes = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAMAAACqqpYoAAAAA1BMVEUsWLu4/D8G' +
  'AAAAEElEQVR4nGNg+M/A8J/hPwAJ/gL+hbgvoAAAAABJRU5ErkJggg==',
  'base64'
)
const png = createPngCodec({ invalidPaletteIndex: 'opaque-black' })
const images = createImageLibrary([png])
const image = await images.open(bytes)
const { data } = await image.toRaw({ format: 'rgba8' })
console.log(...data.subarray(4, 8))
```

**Expected result**  
Prints `0 0 0 255` for the recovered pixel. With the default codec, `toRaw()` rejects this image with `INVALID_INPUT`.

## Parameters

- `options.invalidPaletteIndex` (`'error' | 'opaque-black'`). Use `opaque-black` to replace an out-of-range palette index with opaque black. Missing or malformed palettes still fail. Default `'error'`.

- `options.maxExtraInflatedBytes` (`number`). Allow 0 to 65,536 extra bytes after the last decompressed scanline of each image or frame. Checksums still apply. Default `0`.

## Returns

A codec to register in place of `pngCodec`. With the default settings the function returns `pngCodec` itself.

## Memory

Extra decompressed bytes count toward `maxDecodedBytes`. The example also allocates a full RGBA image for `toRaw()`.

## Common mistake

Opening with `tolerantDecoding: false` disables both recovery options. Reading metadata alone skips the palette index check.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/codecs/png.ts)

---

# createPlaceholder()

PureJsImage 0.25.0

Get a background color and a BlurHash to display while a photo loads.

```ts
createPlaceholder(image: Image, options?: PlaceholderOptions): Promise<ImagePlaceholder>
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Save the sample as photo.jpg beside the script.

```js
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { createPlaceholder } from 'purejsimage/placeholder'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
const preview = await createPlaceholder(photo.autoOrient())
console.log(preview.dominantColor, preview.blurHash.length)
```

**Expected result**  
The sample photo prints `#121a15 28`. The default 4 × 3 components produce a 28-character BlurHash.

## Parameters

- `image` (`Image`). A still image or selected frame. Apply the desired crop and orientation before sampling.

- `options.componentsX` (`number`). Horizontal BlurHash components, an integer from 1 to 9. Default `4`.

- `options.componentsY` (`number`). Vertical BlurHash components, an integer from 1 to 9. Default `3`.

- `options.background` (`string`). A six-digit `#RRGGBB` color to show behind transparent pixels. Default `'#ffffff'`.

- `options.signal` (`AbortSignal`). Cancel sampling with an AbortController. Default `undefined`.

## Returns

A promise for `dominantColor`, a CSS hex color from the most common group of similar colors, and `blurHash`, a string describing the preview.

## Memory

The helper samples a 32 × 32 RGBA image and groups its pixels into 512 color bins. Source decoding and earlier transforms have their own memory costs.

## Common mistake

Use a BlurHash decoder to draw the preview at the final image’s aspect ratio. You can use `dominantColor` directly in CSS.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/placeholder.ts)

---

# keepPhotoCredits()

PureJsImage 0.25.0

Copy selected EXIF credits from a JPEG while dropping other EXIF tags, including GPS coordinates.

```ts
keepPhotoCredits(image: Image, fields?: readonly PhotoCredit[]): Image
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Save the sample as photo.jpg beside the script.

```js
import { createImageLibrary } from 'purejsimage'
import { jpegCodec, keepPhotoCredits } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
const credited = keepPhotoCredits(photo, ['copyright'])
await credited.autoOrient().resize({ width: 350 }).jpeg().toFile('preview.jpg')
```

**Expected result**  
Writes a 350 × 216 `preview.jpg` from the sample photo. The sample has no copyright field, so the output contains no EXIF.

## Parameters

- `image` (`Image`). An image opened from a JPEG. Other input formats are unsupported.

- `fields` (`readonly PhotoCredit[]`). Choose `artist`, `copyright` or both. Each field can appear once. Values must be printable ASCII in the first EXIF directory. Default `['artist', 'copyright']`.

## Returns

A new image pipeline. When encoding, it writes fresh EXIF containing only the selected credits it found. If none are present it omits EXIF.

## Memory

Credit selection reads JPEG header metadata and builds a small EXIF block. It needs no extra copy of the image pixels.

## Common mistake

Repeated calls keep only fields selected every time. Even `keepExif()` cannot restore discarded fields. Use `keepIcc()` separately for the color profile.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/codecs/jpeg-credits.ts)

---

# rasterizeSvg()

PureJsImage 0.25.0

Turn a simple static SVG into RGBA pixels you can pass to `fromRaw()`.

```ts
rasterizeSvg(source: string, options?: SvgOptions): { width: number, height: number, data: Uint8Array, format: 'rgba8', stride: number, alpha: 'straight' }
```

## Additional options

Pass one of `width`, `height` or `scale` to choose the output size. Supply `fontStack([primary, fallback])` from purejsimage/text as `font` for labels. Use local styles and references, symbols, gradients, dashed strokes, clips, masks and group opacity. Filters support blur, offset and drop shadow. Scripts and external resources remain unsupported. Group effects, masks and filters can use up to 64 MiB of extra RGBA layers combined. They also count toward `maxDecodedBytes`.

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

```js
import { createImageLibrary } from 'purejsimage'
import { pngCodec } from 'purejsimage/codecs/png'
import { rasterizeSvg } from 'purejsimage/svg'

const icon = rasterizeSvg(
  '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#2784ff"/></svg>'
)
const images = createImageLibrary([pngCodec])
await images.fromRaw(icon.data, icon).png().toFile('icon.png')
```

**Expected result**  
Writes a 24 × 24 `icon.png` with a blue circle and transparent corners.

## Parameters

- `source` (`string`). SVG markup with dimensions or a `viewBox`. Use solid fills on basic shapes and paths.

- `options.font` (`TextFont`). Supply a loaded font or a font stack for horizontal text labels. The default font size is 16 pixels. Default `undefined`.

- `options.limits` (`ImageLimitOptions`). Lower the allowed dimensions, pixel count or input size. SVG has additional hard limits of 1 MiB of UTF-8, 65,536 pixels per side and 16,777,216 pixels in total. Default `defaultImageLimits`.

## Returns

A canvas with width, height and tightly packed RGBA8 `data`. The alpha is straight and `stride` is the number of bytes per row.

## Memory

The canvas uses four bytes per pixel, up to 64 MiB. Parsing the SVG and drawing the shapes also use memory.

## Common mistake

Pass the SVG markup directly. Scripts and external references are unsupported.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/svg/index.ts)

---

# encodePngAnimation()

PureJsImage 0.25.0

Write an animated PNG from a sequence of full RGBA frames with individual delays.

```ts
encodePngAnimation(frames: AsyncIterable<PngAnimationInputFrame> | Iterable<PngAnimationInputFrame>, options: EncodePngAnimationOptions): AsyncGenerator<Uint8Array>
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

```js
import { rename, writeFile } from 'node:fs/promises'
import { encodePngAnimation } from 'purejsimage/apng'

const frames = [
  { data: Uint8Array.of(255, 0, 0, 255), durationMs: 500 },
  { data: Uint8Array.of(0, 0, 255, 255), durationMs: 500 },
]
const chunks = encodePngAnimation(frames, {
  width: 1, height: 1, frameCount: frames.length, loop: 2,
})
await writeFile('blink.tmp', chunks)
await rename('blink.tmp', 'blink.png')
```

**Expected result**  
Writes a 1 × 1 `blink.png` that displays red for 500 ms and blue for 500 ms, then repeats once.

## Parameters

- `frames` (`AsyncIterable<PngAnimationInputFrame> | Iterable<PngAnimationInputFrame>`). Each frame supplies tightly packed RGBA8 `data` as a Uint8Array or Uint8ClampedArray and a `durationMs` from 0 to 65,535,000.

- `options.width` (`number`). Canvas width in pixels, the same for every frame.

- `options.height` (`number`). Canvas height in pixels. Every frame must contain exactly `width * height * 4` bytes.

- `options.frameCount` (`number`). Exact number of frames. The encoder needs this before writing the PNG header.

- `options.loop` (`number`). Total plays including the first. Zero repeats forever. Default `0`.

- `options.limits` (`ImageLimitOptions`). Defaults allow 1,000 frames and 128 MiB of input per frame. Set `maxAnimationPixels` to cap width × height × frame count. This cap is off by default. Default `defaultImageLimits`.

- `options.signal` (`AbortSignal`). Cancel encoding with an AbortController. Default `undefined`.

## Returns

An async generator of PNG byte chunks. Pass it to Node’s `writeFile()` or consume the chunks in order with `for await`.

## Memory

The encoder keeps one RGBA canvas and queues the current frame’s compressed chunks. Supply frames from a generator to avoid retaining the whole sequence.

## Common mistake

A wrong frame count can fail after some chunks have been written. Discard partial output on failure and publish only after the generator finishes.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/codecs/png-frames.ts)

---

# create()

PureJsImage 0.25.0

Start a solid or transparent canvas for a badge, caption or watermark.

```ts
images.create(options: CreateImageOptions): Image
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

```js
import { createImageLibrary } from 'purejsimage'
import { pngCodec } from 'purejsimage/codecs/png'
import { rectangle } from 'purejsimage/drawing'

const images = createImageLibrary([pngCodec])
const badge = images.create({ width: 160, height: 80, background: '#173160' })
  .composite(rectangle({ x: 8, y: 8, width: 144, height: 64 }, 'white', 2))
await badge.png().toFile('badge.png')
```

**Expected result**  
badge.png is a 160 × 80 navy rectangle with a thin white outline.

## Parameters

- `width, height` (`number`). Positive integer dimensions in pixels. Use limits to cap dimensions and decoded bytes.

- `background` (`Background`). Use #RRGGBB or #RRGGBBAA. For CSS names, pass cssColor(name) from purejsimage/drawing. Default `transparent`.

## Returns

An Image with straight RGBA8 pixels, ready to edit.

## Memory

The source repeats a single pixel in bands up to 64 KiB or one wider row. Calling toRaw collects the full result.

## Common mistake

Register the output codec even when there is no input file. For raw output alone, createImageLibrary([]) is enough.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/image-core.ts)

---

# filter()

PureJsImage 0.25.0

Apply a reusable filter from purejsimage/filters to a still or to each selected 8-bit animation frame.

```ts
image.filter(filter: ImageFilter): Image
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Save the sample as photo.jpg beside the script.

```js
import { adjust, median } from 'purejsimage/filters'
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
await photo.autoOrient()
  .resize({ width: 320, kernel: 'mitchell', withoutEnlargement: 'clamp' })
  .filter(median(3))
  .filter(adjust({ gamma: 1.1, contrast: 0.15 }))
  .jpeg({ quality: 85 }).toFile('clean.jpg')
```

**Expected result**  
clean.jpg is at most 320 pixels wide. A 3 × 3 median filter removes isolated specks before the contrast adjustment.

## Parameters

- `filter` (`ImageFilter`). Use adjust, tint, vibrance, threshold, recomb, sepia, invertLightness, invertValue, recolor, colorToAlpha, median, convolve, dilate, erode, orderedDither, grain or noise. Pass the result of calling the helper.

## Returns

A new Image. Each render gets its own working buffers.

## Memory

Point filters need only rows and small lookup tables. Passing raw pixels to recolor also copies the paint image once. Neighborhood filters keep a window of rows. Resize first when the radius should be in output pixels.

## Common mistake

Use full-range 8-bit gray, RGB or straight RGBA. Tint, vibrance and recolor require color. On an RGB still, call ensureAlpha before changing opacity or using colorToAlpha. A 3 × 3 recomb matrix preserves alpha. Both 4 × 4 and 4 × 5 matrices require RGBA and can change alpha. A fifth column adds offsets in units of 255.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/image-core.ts)

---

# adjust()

PureJsImage 0.25.0

Combine color adjustments into one pass using purejsimage/filters.

```ts
adjust(options: AdjustmentOptions): ImageFilter
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

```js
import { adjust } from 'purejsimage/filters'
import { createImageLibrary } from 'purejsimage'
const images = createImageLibrary([])
const swatch = images.create({ width: 1, height: 1, background: '#336699' })
const result = await swatch.filter(adjust({ invert: true, opacity: 0.5 })).toRaw()
console.log([...result.data])
```

**Expected result**  
The console shows [204, 153, 102, 127].

## Parameters

- `gain, offset` (`number | [number, number, number]`). Multiply, then add in byte units. Pass one value for all colors or separate RGB values.

- `gamma` (`number`). A positive number. Values above 1 lighten midtones. Default `1`.

- `contrast` (`number`). Choose from -1 to 1. Zero leaves contrast unchanged. Default `0`.

- `invert, posterize` (`boolean, number`). Invert before rounding each color to the nearest of 2 to 256 levels.

- `opacity` (`number | 'opaque'`). On RGBA, multiply alpha by 0 to 1 or set every pixel to opaque.

## Returns

A filter for image.filter(). Operations run in the order shown above.

## Memory

Each active curve uses a 256-entry lookup table shared by all rows.

## Common mistake

Jimp 1.7 posterize rounds down. Use a custom lookup table if existing output must match its levels exactly.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/filters.ts)

---

# warp()

PureJsImage 0.25.0

Apply an affine transform, rotate inside a fixed canvas, distort a still image or extend its borders.

```ts
image.warp(transform: ImageWarp): Image
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

```js
import { affine } from 'purejsimage/geometry'
import { createImageLibrary } from 'purejsimage'
const images = createImageLibrary([])
const mask = images.fromRaw(Uint8Array.of(10, 20, 30), { width: 3, height: 1, format: 'gray8' })
const move = affine([1, 0, 0, 1], { dx: 1, interpolation: 'nearest' })
console.log([...(await mask.warp(move).toRaw()).data])
```

**Expected result**  
The console shows [0, 10, 20]. The rightmost sample falls outside the canvas.

## Parameters

- `transform` (`ImageWarp`). Import affine, rotateFixed, skew, fisheye, displace, extend or border from purejsimage/geometry. For affine, [a,b,c,d] maps (x,y) to (a*x+b*y+dx, c*x+d*y+dy). Pixel centers start at (0,0).

## Returns

A new Image. rotateFixed measures clockwise degrees and clips to the current canvas. extend and border enlarge the canvas.

## Memory

Forward warps can stream up to 256 rows and 8 MiB. Other mappings need tiled storage with a 64 MiB default memory cap. Set maxMemoryBytes on the transform. Temporary files require explicit opt-in.

## Common mistake

Use nearest for labels. Bilinear is the default. Uncovered areas are black on gray and RGB. Call ensureAlpha first to retain transparency.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/image-core.ts)

---

# trim()

PureJsImage 0.25.0

Find and crop away a uniform border after applying earlier edits.

```ts
trim(image: Image, options?: BackgroundTrimOptions): Promise<{ image: Image; region: CropOptions; empty: boolean }>
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

```js
import { trim } from 'purejsimage/smart-crop'
import { border } from 'purejsimage/geometry'
import { createImageLibrary } from 'purejsimage'
const images = createImageLibrary([])
const card = images.create({ width: 8, height: 6, background: '#ff0000' })
const result = await trim(card.warp(border(2, '#ffffff')), { preserve: ['left'] })
console.log(result.region.width, result.region.height)
```

**Expected result**  
The console shows 10 6. Two white columns remain on the left.

## Parameters

- `image` (`Image`). Use a still image before encoding, keepExif or keepIcc. Supply full-range gray8, rgb8 or straight rgba8 pixels.

- `background` (`Background`). Compare alpha and premultiplied colors against this background. Default `top left pixel`.

- `threshold` (`number`). Allow a difference of up to this many byte levels per channel, from 0 to 255. Default `0`.

- `padding, preserve` (`number, string[]`). Keep extra pixels around the content or preserve entire edges. Choose top, bottom, left or right.

## Returns

The measured region and an Image cropped in the current pixel coordinates. If every pixel matches, empty is true and the image stays the same size.

## Memory

Measurement scans rows once. Rendering replays the source, so keep it available and unchanged.

## Common mistake

Call autoOrient first if edge names refer to the upright image. Use trimTransparent for an alpha-only test.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/smart-crop.ts)

---

# stats()

PureJsImage 0.25.0

Measure the current pixels once with purejsimage/statistics. Use the same report for histograms, dominant colors and an automatic threshold.

```ts
stats(image: Image, options?: PaletteOptions): Promise<ImageStatistics>
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Save the sample as photo.jpg beside the script.

```js
import { stats } from 'purejsimage/statistics'
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
const report = await stats(photo.resize({ width: 128 }), { colors: 4 })
console.log(report.width, report.luma.histogram.length, report.palette.length)
```

**Expected result**  
The console shows 128, 256 histogram bins and up to four colors.

## Parameters

- `image` (`Image`). Use a still image before encoding, keepExif or keepIcc. Supply full-range gray8, rgb8 or straight rgba8 pixels.

- `colors` (`number`). Choose a maximum of 1 to 256 palette entries. Fully transparent pixels do not contribute to the palette. Default `8`.

- `signal` (`AbortSignal`). Cancel the measurement.

## Returns

Dimensions, channel and luma histograms, min, max, mean, sample standard deviation, entropy, sharpness, opacity, Otsu threshold, dominant color and palette.

## Memory

The statistics pass keeps fixed tables and three luma rows. The RGB palette table takes 128 KiB.

## Common mistake

The histogram includes hidden RGB values. Palette entries average colors in four-bit RGB buckets. Use histogram, palette, dominantColor or otsuThreshold directly when you only need one result. For an alpha-weighted RGB mean, use averageColor. Pass ignoreBlack or ignoreWhite to dominantColor to skip dark or light backgrounds when other colors are present.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/statistics.ts)

---

# normalize()

PureJsImage 0.25.0

Stretch a flat photo between two percentiles with purejsimage/statistics.

```ts
normalize(image: Image, options?: NormalizeOptions): Promise<Image>
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

```js
import { normalize } from 'purejsimage/statistics'
import { createImageLibrary } from 'purejsimage'
const images = createImageLibrary([])
const gray = images.fromRaw(Uint8Array.of(40, 80, 120), { width: 3, height: 1, format: 'gray8' })
const stretched = await normalize(gray)
console.log([...(await stretched.toRaw()).data])
```

**Expected result**  
The endpoints become black and white. The middle pixel becomes 128.

## Parameters

- `image` (`Image`). Use a still image before encoding, keepExif or keepIcc. Supply full-range gray8, rgb8 or straight rgba8 pixels.

- `lower, upper` (`number`). Percentiles from 0 to 100. Keep lower below upper. Use 1 and 99 to reduce the effect of outliers. Default `0, 100`.

- `mode` (`'channels' | 'luma'`). Adjust colors separately or use the luma range for all three. Default `channels`.

## Returns

A new Image. Constant channels and alpha keep their original values.

## Memory

Reads the image once to measure it and again to render. Keep the source unchanged between passes.

## Common mistake

Channel mode can shift the color balance. Use luma mode to keep the channels together.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/statistics.ts)

---

# otsu()

PureJsImage 0.25.0

Choose a threshold from the brightness histogram and apply it with purejsimage/statistics.

```ts
otsu(image: Image, options?: AbortOptions): Promise<Image>
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

```js
import { otsu } from 'purejsimage/statistics'
import { createImageLibrary } from 'purejsimage'
const images = createImageLibrary([])
const gray = images.fromRaw(Uint8Array.of(10, 10, 200), { width: 3, height: 1, format: 'gray8' })
const mask = await otsu(gray)
console.log([...(await mask.toRaw()).data])
```

**Expected result**  
The console shows [0, 0, 255].

## Parameters

- `image` (`Image`). Use a still image before encoding, keepExif or keepIcc. Supply full-range gray8, rgb8 or straight rgba8 pixels.

- `signal` (`AbortSignal`). Cancel the measurement. Supply a signal again to cancel the final render.

## Returns

An Image with black and white color values. To get only the cutoff, call otsuThreshold(image).

## Memory

The first pass counts luma values. Rendering repeats the source and earlier operations.

## Common mistake

A constant image uses 128. To reuse a previous stats report, call image.filter(threshold(report.otsuThreshold)) with threshold from purejsimage/filters.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/statistics.ts)

---

# to8Bit()

PureJsImage 0.25.0

Map a still image to 8-bit display values for filters, masks and alpha edits. Keep the original image for native-depth output.

```ts
image.to8Bit(): Image
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

```js
import { createImageLibrary } from 'purejsimage'
const images = createImageLibrary([])
const original = images.fromRaw(Uint16Array.of(0, 32896, 65535), {
  width: 3, height: 1, format: 'gray16',
})
const preview = original.to8Bit()
console.log([...(await preview.toRaw()).data], (await original.toRaw()).format)
```

**Expected result**  
The console shows [0, 128, 255] and gray16.

## Parameters

No parameters.

## Returns

An Image with gray8, rgb8 or straight rgba8 pixels. Full-range byte samples pass through unchanged.

## Memory

Conversion works in bands of up to 64 KiB of output or one row if wider. Decoding and collecting the result have their own memory costs.

## Common mistake

This step can lose precision. It uses decoder display ranges when available, otherwise the integer sample range or 0 to 1 for floats. CIE Y and XYZ use their display mapping. Use window for a custom grayscale range or convertPixelFormat for a custom float range. Planar samples and premultiplied conversion are unsupported.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/image-core.ts)

---

# ensureAlpha()

PureJsImage 0.25.0

Add coverage to a gray or RGB still. Existing alpha stays unchanged.

```ts
image.ensureAlpha(alpha?: number): Image
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

```js
import { createImageLibrary } from 'purejsimage'
const images = createImageLibrary([])
const gray = images.fromRaw(Uint8Array.of(70), { width: 1, height: 1, format: 'gray8' })
console.log([...(await gray.ensureAlpha(0.5).toRaw()).data])
```

**Expected result**  
The console shows [70, 70, 70, 128].

## Parameters

- `alpha` (`number`). Use 0 for transparent or 1 for opaque. Values in between are rounded to the nearest byte. Default `1`.

## Returns

An Image with straight RGBA8 pixels.

## Memory

The conversion uses rows and skips already compatible RGBA8 input.

## Common mistake

To change existing coverage use the opacity filter. For higher-depth input call to8Bit first to opt into display values.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/image-core.ts)

---

# removeAlpha()

PureJsImage 0.25.0

Discard transparency and retain the underlying colors of an 8-bit still.

```ts
image.removeAlpha(): Image
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

```js
import { createImageLibrary } from 'purejsimage'
const images = createImageLibrary([])
const icon = images.create({ width: 1, height: 1, background: '#ff000000' })
console.log([...(await icon.removeAlpha().toRaw()).data])
```

**Expected result**  
The console shows [255, 0, 0]. The hidden red pixel is visible.

## Parameters

No parameters.

## Returns

An RGB8 Image.

## Memory

Converts rows as they pass through the pipeline.

## Common mistake

Use flatten to blend translucent edges onto a background before JPEG encoding.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/image-core.ts)

---

# flatten()

PureJsImage 0.25.0

Blend transparency into a solid color before saving an opaque image.

```ts
image.flatten(options?: { background?: `#${string}` }): Image
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

```js
import { createImageLibrary } from 'purejsimage'
const images = createImageLibrary([])
const icon = images.create({ width: 1, height: 1, background: '#ff000080' })
console.log([...(await icon.flatten({ background: '#ffffff' }).toRaw()).data])
```

**Expected result**  
The console shows [255, 127, 127].

## Parameters

- `background` (`string`). Supply an opaque six-digit hex color such as #ffffff. Default `#000000`.

## Returns

An RGB8 Image.

## Memory

Blends and drops alpha in the same row pass.

## Common mistake

Flattening loses the original alpha values. unflatten(image) from purejsimage/filters only clears pure white pixels.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/image-core.ts)

---

# extractChannel()

PureJsImage 0.25.0

Read one color channel or the alpha mask of a still image.

```ts
image.extractChannel(channel: ImageChannel): Image
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

```js
import { createImageLibrary } from 'purejsimage'
const images = createImageLibrary([])
const icon = images.create({ width: 1, height: 1, background: '#12345680' })
console.log([...(await icon.extractChannel('alpha').toRaw()).data])
```

**Expected result**  
The console shows [128].

## Parameters

- `channel` (`0 | 1 | 2 | 3 | 'red' | 'green' | 'blue' | 'alpha'`). Channels start at zero in RGBA order. Gray accepts only the first channel.

## Returns

A single gray8 channel.

## Memory

Copies one byte per pixel into a row buffer. Call toRaw only when you need the complete plane.

## Common mistake

A missing channel fails at render time. Call ensureAlpha first if an opaque input should produce a white mask.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/image-core.ts)

---

# layers()

PureJsImage 0.25.0

Paint several raw images or shapes in one row pass with purejsimage/rgba.

```ts
layers(items: readonly Layer[]): CompositeLayer
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

```js
import { layers } from 'purejsimage/rgba'
import { rectangle, ellipse } from 'purejsimage/drawing'
import { createImageLibrary } from 'purejsimage'
const images = createImageLibrary([])
const stack = layers([
  { input: rectangle({ x: 0, y: 0, width: 8, height: 8 }, 'navy') },
  { input: ellipse({ x: 1, y: 1, width: 6, height: 6 }, 'white') },
])
const icon = await images.create({ width: 8, height: 8 }).composite(stack).toRaw()
console.log([...icon.data.slice(0, 4)])
```

**Expected result**  
The top left pixel is navy [0, 0, 128, 255]. A white circle covers the center.

## Parameters

- `items` (`readonly Layer[]`). Supply each input in paint order. Use left and top or gravity to position it. For a raw image, tile repeats it and operation selects a Porter-Duff operation.

## Returns

A layer for image.composite(). For encoded image bytes, call image.composite([{ input, left, top }]) directly.

## Memory

The pipeline copies raw overlay pixels. The layered renderer works on rows of the base image.

## Common mistake

Porter-Duff operations act on the entire RGBA canvas. For a color blend such as multiply, use blendMode from purejsimage/rgba in the blend option.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/layers.ts)

---

# linearGradient()

PureJsImage 0.25.0

Fill shapes or text with a gradient from purejsimage/drawing.

```ts
linearGradient(from: Point, to: Point, stops: readonly GradientStop[]): Gradient
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

```js
import { linearGradient, path } from 'purejsimage/drawing'
import { createImageLibrary } from 'purejsimage'
import { pngCodec } from 'purejsimage/codecs/png'

const images = createImageLibrary([pngCodec])
const paint = linearGradient({ x: 0, y: 0 }, { x: 80, y: 0 }, [
  { offset: 0, color: 'navy' }, { offset: 1, color: 'cyan' },
])
await images.create({ width: 80, height: 40 })
  .composite(path('M0 0 H80 L40 40 Z', paint))
  .png().toFile('triangle.png')
```

**Expected result**  
triangle.png has a downward pointing triangle that changes from navy to cyan.

## Parameters

- `from, to` (`Point`). Give distinct points with x and y in canvas pixels. For a circular gradient use radialGradient(center, radius, stops).

- `stops` (`readonly GradientStop[]`). Supply 2 to 64 stops. Each has a CSS color and an offset from 0 to 1 in ascending order.

## Returns

A paint for rectangle, ellipse, polygon or path. For text, set gradient and omit color.

## Memory

The gradient uses a table of about 4 KiB. Paths buffer one clipped color row.

## Common mistake

Coordinates refer to the canvas. A third argument to path draws a stroke of that width. Use two layers for both a fill and an outline.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/gradient.ts)

---

# floodFill()

PureJsImage 0.25.0

Replace a connected region of an existing straight RGBA8 bitmap with purejsimage/rgba.

```ts
floodFill(pixels: RawPixels, x: number, y: number, color: number, options?): RawPixels
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

```js
import { floodFill } from 'purejsimage/rgba'
import { createImageLibrary } from 'purejsimage'
const images = createImageLibrary([])
const pixels = await images.create({ width: 2, height: 1 }).toRaw()
floodFill(pixels, 0, 0, 0xff0000ff)
console.log([...pixels.data])
```

**Expected result**  
Both pixels are opaque red, [255, 0, 0, 255, 255, 0, 0, 255].

## Parameters

- `pixels, x, y` (`RawPixels, number, number`). Use a writable RGBA8 bitmap and a seed pixel inside it. The top left corner is (0, 0).

- `color` (`number`). Pack the replacement bytes as 0xRRGGBBAA.

- `tolerance` (`number`). Allow a difference of 0 to 255 from the seed in each channel. Default `0`.

- `maxWorkingBytes` (`number`). Cap scratch space in bytes. If the cap is exceeded, the bitmap stays unchanged. Default `16777216`.

## Returns

The same bitmap, edited in place. The fill follows horizontal and vertical neighbors.

## Memory

The bitmap is already in memory. The fill uses a visited bit per pixel plus a bounded stack of spans.

## Common mistake

This changes the supplied bitmap. Use fromRaw to start a new encoding pipeline with the edited pixels.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/rgba.ts)

---

# decodeBlurHash()

PureJsImage 0.25.0

Turn a stored BlurHash into a small preview with purejsimage/placeholder.

```ts
decodeBlurHash(hash: string, width: number, height: number, punch?: number): RawPixels
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

```js
import { decodeBlurHash } from 'purejsimage/placeholder'
const preview = decodeBlurHash('LEHV6nWB2yk8pyo0adR*.7kCMdnj', 32, 24)
console.log(preview.width, preview.height, preview.data.length)
```

**Expected result**  
The console shows 32 24 3072.

## Parameters

- `hash` (`string`). Pass the complete BlurHash string.

- `width, height` (`number`). Choose integer dimensions up to 4,096 per side and 1,048,576 pixels total.

- `punch` (`number`). Adjust the strength of color variation. Default `1`.

## Returns

Opaque RGBA8 pixels.

## Memory

The preview uses four bytes per output pixel plus cosine tables. Choose small dimensions for thumbnails.

## Common mistake

Match the aspect ratio of the final image. A BlurHash contains a low-detail approximation.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/placeholder.ts)

---

# streamSource()

PureJsImage 0.25.0

Read a Web byte stream once and reopen the encoded bytes for multiple edits with purejsimage/streams.

```ts
streamSource(stream: ReadableStream<Uint8Array>, options?: StreamSourceOptions): Promise<ImageSource>
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

```js
import { streamSource } from 'purejsimage/streams'
const body = new Blob([Uint8Array.of(1, 2, 3)]).stream()
const input = await streamSource(body, { maxInputBytes: 1024 })
console.log(input.size, [...await input.read(1, 2)])
```

**Expected result**  
The console shows a three-byte source and the two requested bytes [2, 3].

## Parameters

- `stream` (`ReadableStream<Uint8Array>`). Supply an unlocked binary stream. For a fetch response call responseSource(response, options). For Node streams import nodeSource from purejsimage/streams/node.

- `maxInputBytes` (`number`). Limit retained encoded bytes. Set pixel limits separately on images.open. Default `33554432`.

- `signal` (`AbortSignal`). Cancel ingestion and release the reader lock. Pass a signal again when processing the image.

## Returns

A replayable source for images.open once the stream ends.

## Memory

Reads the entire encoded input in pages up to 64 KiB. For larger files, open a local path or use a range source.

## Common mistake

responseSource also accepts a trusted URL and disables redirects. Check user-supplied URLs against your allowlist before fetching.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/streams.ts)

---

# webSink()

PureJsImage 0.25.0

Send an encoded image to a Web writable stream with purejsimage/streams.

```ts
webSink(stream: WritableStream<Uint8Array>, options?: AbortOptions): ImageSink
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Save the sample as photo.jpg beside the script.

```js
import { webSink } from 'purejsimage/streams'
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
let bytes = 0
const output = new WritableStream({ write(chunk) { bytes += chunk.length } })
const info = await photo.resize({ width: 160 }).jpeg()
  .toSink(webSink(output), { resolveWithObject: true })
console.log(bytes > 0, bytes === info.size, output.locked)
```

**Expected result**  
The console shows true true false. All encoded bytes arrived and the lock was released.

## Parameters

- `stream` (`WritableStream<Uint8Array>`). Pass a writable stream without an existing writer.

- `signal` (`AbortSignal`). When using image.toSink, you can pass the signal there. For direct writes pass it to webSink.

## Returns

A sink that takes ownership of the writer and releases its lock on close or abort.

## Memory

Waits for the destination and copies each chunk so queued data survives encoder buffer reuse. Downstream queues can still grow.

## Common mistake

Consume the readable side of a TransformStream concurrently. Backpressure can otherwise block the first write.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/streams.ts)

---

# nodeSink()

PureJsImage 0.25.0

Write an image directly to a Node.js writable stream with purejsimage/streams/node.

```ts
nodeSink(stream: Writable, options?: AbortOptions): ImageSink
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Save the sample as photo.jpg beside the script.

```js
import { createReadStream, createWriteStream } from 'node:fs'
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { nodeSource, nodeSink } from 'purejsimage/streams/node'

const images = createImageLibrary([jpegCodec])
const input = await nodeSource(createReadStream('photo.jpg'))
const image = await images.open(input)
const output = nodeSink(createWriteStream('small.jpg'))
const info = await image.resize({ width: 120 }).jpeg().toSink(output, { resolveWithObject: true })
console.log(info.width, info.size)
```

**Expected result**  
small.jpg is 120 pixels wide. The second number is the encoded byte count.

## Parameters

- `stream` (`Writable`). Pass a file stream or a Node HTTP ServerResponse. For an HTTP response, set Content-Type before calling toSink. The sink ends the writable on success and destroys it on failure.

- `signal` (`AbortSignal`). For image.toSink pass the signal there. Pass it to nodeSink when using the adapter directly.

## Returns

An ImageSink. Await toSink to wait for the destination to finish.

## Memory

The sink waits for write callbacks. Duplex streams receive owned chunks. nodeSource retains up to 32 MiB by default. A file path avoids that input buffer.

## Common mistake

Use a fresh path. A writable you open yourself can truncate an existing file before the encoder starts. Use image.toFile for a normal file destination.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/node-streams.ts)

---

# toDataURL()

PureJsImage 0.25.0

Encode a small preview as a data URL with purejsimage/output.

```ts
toDataURL(image: Image, options?: AbortOptions): Promise<string>
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Save the sample as photo.jpg beside the script.

```js
import { toDataURL } from 'purejsimage/output'
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
const url = await toDataURL(photo.resize({ width: 32 }).jpeg())
console.log(url.startsWith('data:image/jpeg;base64,'))
```

**Expected result**  
The console shows true.

## Parameters

- `image` (`Image`). Choose the output encoder before calling the helper. Its MIME type becomes the data URL prefix.

- `signal` (`AbortSignal`). Cancel encoding.

## Returns

A data URL. For only the Base64 text, call toBase64(image) from the same module.

## Memory

Encodes in chunks, then joins the complete Base64 string. The text has roughly four characters for every three source bytes.

## Common mistake

Use a Blob or byte stream for a large image. A data URL is a string that contains the whole image.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/output.ts)

---

# writePhotoMetadata()

PureJsImage 0.25.0

Replace or remove XMP and selected EXIF fields on a single JPEG, still PNG or still WebP without re-encoding pixels.

```ts
writePhotoMetadata(data: Uint8Array, sink: ImageSink, options: PhotoMetadataOptions): Promise<void>
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Save the sample as photo.jpg beside the script.

```js
import { Uint8ArraySink } from 'purejsimage'
import { readXmp, writePhotoMetadata } from 'purejsimage/photo-metadata'
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
const encoded = await photo.resize({ width: 160 }).jpeg().toBuffer()
const sink = new Uint8ArraySink()
await writePhotoMetadata(encoded, sink, { exif: { artist: 'Studio' }, xmp: null })
console.log(await readXmp(sink.toUint8Array()))
```

**Expected result**  
The console shows undefined because the output has no XMP packet.

## Parameters

- `data, sink` (`Uint8Array, ImageSink`). Keep the encoded input available until the promise settles. The helper closes the sink on success and aborts it on failure.

- `xmp` (`string | null`). Use a complete UTF-8 packet that fits one standard JPEG APP1 segment. Pass null to remove it. Omit it to keep the existing packet.

- `exif` (`JpegTags | null`). Replace the whole directory with printable ASCII artist, description, copyright, software and orientation 1 to 8. Pass null to remove EXIF. Omit the option to preserve it.

- `signal` (`AbortSignal`). Cancel the write.

## Returns

Resolves when the sink closes. Read the packet with readXmp(data) from the same module.

## Memory

Copies encoded ranges to the sink. This example collects the output. To set JPEG tags during encoding, use jpegMetadataSink from purejsimage/jpeg-metadata.

## Common mistake

Replacing EXIF discards omitted fields. Metadata can include personal data. Removing these two segments does not remove every possible metadata field.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/photo-metadata.ts)

---

# readXmp()

PureJsImage 0.25.0

Read a standard XMP packet from a JPEG, still PNG, still WebP or still AVIF with purejsimage/photo-metadata.

```ts
readXmp(data: Uint8Array, options?: AbortOptions): Promise<string | undefined>
```

## Example

Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.25.0`, save this as `example.mjs` and run `node example.mjs`.

[Download the sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg). Save the sample as photo.jpg beside the script.

```js
import { readFile } from 'node:fs/promises'
import { readXmp } from 'purejsimage/photo-metadata'
const packet = await readXmp(await readFile('photo.jpg'))
console.log(packet === undefined ? 'No XMP' : 'XMP present')
```

**Expected result**  
The console reports whether the sample carries XMP without printing any personal information.

## Parameters

- `data` (`Uint8Array`). Pass the encoded file. The helper returns raw UTF-8 text and does not parse the XML.

- `signal` (`AbortSignal`). Cancel the read.

## Returns

A string, or undefined if the packet is absent.

## Memory

The input file stays in memory. The packet limit is 65,504 bytes. Compressed PNG text input is capped at 128 KiB.

## Common mistake

Multiple packets and extended JPEG XMP are unsupported. Compressed PNG text needs DecompressionStream.

[Source code](https://github.com/PureJsImage/PureJsImage/blob/v0.25.0/src/photo-metadata.ts)

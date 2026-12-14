# Move an ImageScript workflow to PureJsImage

This guide covers ImageScript 4.0.0 and the PureJsImage development branch.
For a watermark, start with the [tested TypeScript example](../examples/migrations/imagescript.ts).
It converts the base image to grayscale, adds a colored overlay and writes a pixel-lossless AVIF.

## Keep the result of each edit

ImageScript edits an RGBA bitmap in place. Each PureJsImage edit returns a
new pipeline. Keep the result or chain calls. Pixel work runs when you request
bytes, a file, a stream or raw pixels. You can reuse the original pipeline.

```ts
import { createImageLibrary } from 'purejsimage'
import { avifCodec } from 'purejsimage/codecs/avif'
import { pngCodec } from 'purejsimage/codecs/png'
import { blendMode } from 'purejsimage/rgba'

const images = createImageLibrary([pngCodec, avifCodec])
const photo = await images.open(inputBytes)
const small = photo.autoOrient().resize({ width: 320, withoutEnlargement: true })
const preview = await small.png().toUint8Array()
const marked = await small.to8Bit().ensureAlpha()
  .composite(logoBytes, { left: 0, top: 0, blend: blendMode('screen') })
  .avif({ lossless: 'rgb' })
  .toUint8Array()
```

In a browser, import `createImageLibrary` from `purejsimage/browser`.
Register the codecs you need for inputs, overlays and outputs. A second render
can read the input again. Keep borrowed bytes unchanged until both renders finish.

| ImageScript | PureJsImage |
| --- | --- |
| `Image.decode(bytes)` | `await images.open(bytes)` followed by `.autoOrient()` for display coordinates |
| `new Image(w, h)` | `images.create({ width: w, height: h })` for a transparent canvas |
| `image.bitmap` | `(await image.toRaw({ format: 'rgba8' })).data`. Resize first to keep the output allocation small. |
| Assign a bitmap | `images.fromRaw(bytes, { width, height, format: 'rgba8' })`. For a clamped array use a `Uint8Array` view with the same byte offset and length. |
| `image.composite(stamp, { x, y, mode })` | `.composite(bytes, { left: x, top: y, blend: blendMode(mode) })`. Omit `blend` for normal source-over. Wrap raw pixels with `rawOverlay` from `purejsimage/rgba`. |
| `image.colorMatrix(values)` | Split nine values into three rows or twenty into four rows. Pass them to `.filter(recomb(rows))` from `purejsimage/filters`. |
| `image.encodeAVIF({ quality: 100 })` | `.avif({ lossless: 'rgb' }).toUint8Array()` for exact 8-bit color and alpha |
| `image.encodeWebP()` | Register the WebP codec and request `.webp({ lossless: true })` explicitly. |

## Check colors and edges

For grayscale with the same channel weights and intact alpha, use three
identical rows of `[0.299, 0.587, 0.114]`. A 3 × 3 matrix preserves alpha.
A 4 × 5 matrix uses straight RGBA8 values and adds 255 times the last
column to each output channel. For example, this filter inverts red and
halves opacity.

```ts
import { recomb } from 'purejsimage/filters'

const edited = photo.to8Bit().ensureAlpha().filter(recomb([
  [-1, 0, 0, 0, 1],
  [0, 1, 0, 0, 0],
  [0, 0, 1, 0, 0],
  [0, 0, 0, 0.5, 0],
]))
```

Blend modes operate on the overlapping area. `add` caps each color sum at
255. The source and backdrop retain their own colors outside the overlap.
Test translucent edges and expect occasional one-level rounding differences.

Use `lossless: 'rgb'` for logos or text with sharp color transitions.
The encoder stores 4:4:4 color and preserves RGB under fully transparent pixels.
Omit `quality`, `effort`, `alpha` and `background`. The existing
`lossless: true` setting preserves the converted 4:2:0 planes, so RGB can change.
See the [AVIF limits](codecs/avif-codec-support.md) for supported inputs and output sizes.

## Move SVG and text separately

`rasterizeSvg` from `purejsimage/svg` accepts static SVG strings. Define
gradients and clip paths in `defs` before use. A local clip accepts a single
shape in user coordinates. For several contours, use a single `path`.
A group applies the clip to its children. Nested clips, CSS, external assets,
masks and filters are unsupported. The renderer allocates the output canvas
and coverage masks for visible bounds.

Use `fontStack([primary, fallback])` from `purejsimage/text` with fonts
loaded by the same text module. Pass the stack as `font` to `measureText`,
`.text()` or `rasterizeSvg`. It checks at most 16 fonts in order for each
code point. The first font sets the baseline and line spacing and supplies
the missing glyph. A fallback glyph can extend beyond those metrics.
Kerning stays within each font. For complex shaping, bidirectional text or
color emoji, render the label separately and composite its pixels.

## Verify a migration

Run `npm run build` and `npm test -- tests/migrate-from-imagescript.test.ts`
to compare the example with ImageScript and decode its output with Sharp.
The [benchmark](../benchmark/README.md#compare-imagescript-edits-and-lossless-avif)
checks both raw edits and a complete PNG to AVIF conversion.

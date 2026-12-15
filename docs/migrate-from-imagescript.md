# Move an ImageScript workflow to PureJsImage

This guide covers ImageScript 4.0.0 and PureJsImage 0.24.0.
Install `purejsimage@0.24.0` to use the new filters and pixel-lossless AVIF.
For the repository examples, run `npm ci` and `npm run build` from the repository root.
For a watermark, start with the [tested TypeScript example](../examples/migrations/imagescript.ts).
It converts the base image to grayscale, adds a colored overlay and writes a pixel-lossless AVIF.

## Keep the result of each edit

ImageScript edits an RGBA bitmap in place. Each PureJsImage edit returns a
new pipeline. Keep the result or chain calls. Pixel work runs when you request
bytes, a file, a stream or raw pixels. You can reuse the original pipeline.

Save this Node.js example as `preview.mjs` in the repository root and run
`node preview.mjs`. It uses the included PNG and a small gold rectangle as
a stamp. The PNG preview and stamped AVIF should both measure 320 × 168.

```ts
import { createImageLibrary } from 'purejsimage'
import { avifCodec } from 'purejsimage/codecs/avif'
import { pngCodec } from 'purejsimage/codecs/png'
import { blendMode } from 'purejsimage/rgba'

const images = createImageLibrary([pngCodec, avifCodec])
const photo = await images.open('docs-astro/public/assets/purejsimage-og.png')
const logoBytes = await images.create({ width: 32, height: 16, background: '#ffd700' })
  .png().toUint8Array()
const small = photo.autoOrient().resize({ width: 320, withoutEnlargement: true })
const preview = await small.png().toUint8Array()
const marked = await small.to8Bit().ensureAlpha()
  .composite(logoBytes, { left: 0, top: 0, blend: blendMode('screen') })
  .avif({ lossless: 'rgb' })
  .toUint8Array()
for (const bytes of [preview, marked]) {
  const { width, height } = await (await images.open(bytes)).metadata()
  console.log(width, height)
}
```

In a browser, import `createImageLibrary` from `purejsimage/browser` and
pass a `File`, `Blob` or encoded bytes to `open()` in place of the path.
Register the codecs you need for inputs, overlays and outputs. A second render
can read the input again. Keep borrowed bytes unchanged until both renders finish.

| ImageScript | PureJsImage |
| --- | --- |
| `Image.decode(bytes)` | `await images.open(bytes)` followed by `.autoOrient()` for display coordinates |
| `new Image(w, h)` | `images.create({ width: w, height: h })` for a transparent canvas |
| `image.bitmap` | `(await image.toRaw({ format: 'rgba8' })).data`. Resize first to keep the output allocation small. |
| Assign a bitmap | `images.fromRaw(bytes, { width, height, format: 'rgba8' })`. For a clamped array use a `Uint8Array` view with the same byte offset and length. |
| `image.composite(stamp, { x, y, mode })` | Use `.composite(bytes, { left: x ?? 0, top: y ?? 0 })`. For a mode other than `normal`, add `blend: blendMode(mode)`. Wrap raw pixels with `rawOverlay` from `purejsimage/rgba`. |
| `image.colorMatrix(values)` | Split nine values into three rows or twenty into four rows. Use `.filter(recomb(rows))` from `purejsimage/filters` on RGB8 or RGBA8. For four rows, call `.ensureAlpha()` first. |
| `image.invertLightness()`, `image.invertValue()` | Use `.filter(invertLightness())` for HSL or `.filter(invertValue())` for HSV. Both preserve alpha. |
| `image.recolor(color)` | Use `.filter(recolor(color))` on RGB8 or RGBA8. Supply a CSS color, a packed 0xRRGGBBAA number or raw pixels of the same size. |
| `image.colorToAlpha(options)` | Use `.ensureAlpha().filter(colorToAlpha(options))` on an 8-bit image. |
| `image.averageColor()` | `await averageColor(image)` returns alpha-weighted RGB. A transparent image gives black. |
| `image.dominantColor()` | `await dominantColor(image, { ignoreBlack: true, ignoreWhite: true, minAlpha: 128 })` returns RGB and the bucket count, or `null` if no pixel meets the alpha cutoff. |
| `image.encodeAVIF({ quality: 100 })` | `.avif({ lossless: 'rgb' }).toUint8Array()` for exact 8-bit color and alpha |
| `image.encodeWebP()` | Register the WebP codec and request `.webp({ lossless: true })` explicitly. |

## Check colors and edges

To match ImageScript 4.0.0 `grayscale()`, pass three identical rows of
`[19595 / 65536, 38470 / 65536, 7471 / 65536]` to `recomb()`. Both round
half values up and keep alpha. The shorter decimal weights 0.299, 0.587 and
0.114 can change a channel by one level.

For a custom `colorMatrix()`, ImageScript rounds ties to the nearest even
integer. PureJsImage uses that rule for a 4 × 5 matrix and rounds halves up
for a 3 × 3 matrix. A 4 × 5 matrix requires straight RGBA8 and adds 255
times the last column to each output channel. This filter inverts red and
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

Import the color filters from `purejsimage/filters` and the measurements from
`purejsimage/statistics`. The measurements each read the image once.
`dominantColor` groups pixels by the top four bits of each channel.
If every eligible pixel is near black or white, it includes those colors again.

`recolor` keeps the input alpha and ignores the paint alpha. It copies a raw
paint image once. Use gray8, rgb8 or straight rgba8 paint. For a solid background,
`colorToAlpha()` uses the top-left pixel by default. It removes that color across
the entire image, including mixed edge pixels. To narrow the transition, try
`colorToAlpha({ color: 'white', transparencyThreshold: 0.1, opacityThreshold: 0.9 })`.
Use thresholds between 0 and 1 with the transparency threshold first and lower.

ImageScript places a stamp at the top left by default. PureJsImage uses
the bottom right. Set both offsets to keep the ImageScript placement.
Use `Math.trunc()` on fractional coordinates to get integer pixel offsets.
Blend modes operate on the overlapping area. `add` caps each color sum at
255. The source and backdrop retain their own colors outside the overlap.
Test translucent edges and expect occasional one-level rounding differences.

Use `lossless: 'rgb'` for logos or text with sharp color transitions.
The encoder stores 4:4:4 color and preserves RGB under fully transparent pixels.
Omit `quality`, `effort`, `alpha` and `background`. The existing
`lossless: true` setting preserves the converted 4:2:0 planes, so RGB can change.
See the [AVIF limits](codecs/avif-codec-support.md#encode) for supported inputs and output sizes.

## Render a static SVG

Pass SVG text to `rasterizeSvg` from `purejsimage/svg`. It returns straight
RGBA8 pixels. For example, this draws two copies of a rounded badge and applies
opacity once to the combined group.

```ts
import { rasterizeSvg } from 'purejsimage/svg'

const badge = rasterizeSvg(`<svg width="36" height="20">
  <style>.badge { fill: currentColor; stroke: navy; }</style>
  <symbol id="tile" viewBox="0 0 20 20">
    <rect class="badge" x="1" y="1" width="18" height="18" rx="4"/>
  </symbol>
  <g opacity=".8">
    <use href="#tile" width="20" height="20" color="gold"/>
    <use href="#tile" x="16" width="20" height="20" color="skyblue"/>
  </g>
</svg>`)
const image = images.fromRaw(badge.data, { ...badge, ownership: 'borrow' })
```

- To render a thumbnail directly, pass one of `width`, `height` or `scale`,
  as in `rasterizeSvg(source, { width: 128 })`. Limits apply to the rounded
  output dimensions. Use `preserveAspectRatio` on the root or a symbol to
  align, crop or stretch its viewBox.
- Reference local shapes, groups or symbols with `href` or `xlink:href`.
  A symbol with a `viewBox` scales uniformly to fit its viewport and stays
  centered by default. Omitted dimensions use the enclosing viewport.
  Without a viewBox, the symbol keeps its own coordinates. Its viewport
  still clips the drawing. Definitions may follow the shapes that use them.
- Set presentation attributes, inline styles or local CSS rules. Match a tag,
  class, ID or a combination, with an optional direct parent and `:first-child`.
  Styles are limited to 65,536 characters and 256 selectors. Scripts, remote
  assets and imported stylesheets are unsupported.
- For a gradient, use bounding-box coordinates or give every coordinate
  numerically for `gradientUnits="userSpaceOnUse"`. Set `fx` and `fy` to move
  the focus inside a radial gradient.
- Use `clipPath` shapes in user coordinates. Sibling shapes form a union.
  Put a second clip on a nested group to keep only the overlap. Mask contents
  also use user coordinates. Masks use luminance times alpha by default.
  Set `mask-type="alpha"` for alpha alone. The default mask region extends
  10% beyond each side of the object's bounds before the stroke is added.
  For text or an explicit region, use `maskUnits="userSpaceOnUse"` with
  numbers or percentages of the viewport. Set `x="0" y="0"` to start at
  the origin. The defaults are both -10%.
- Chain up to 16 `feGaussianBlur`, `feOffset` or `feDropShadow` operations.
  Each reads the preceding result. Blur requires axis-aligned coordinates and
  a standard deviation of at most 32 output pixels. Offsets must land on whole
  pixels. The region clips both the input and each result. The default
  region uses visible alpha bounds with 10% padding.
  For a precise region, use `filterUnits="userSpaceOnUse"` with numeric
  `x`, `y`, `width` and `height` under positive axis-aligned scaling. An
  explicit region can hold intermediate pixels outside the canvas. The
  entire region counts toward the layer limits.
- Use up to 1 MiB of SVG and 4,096 elements. The combined limit for gradients,
  clip paths, masks, filters and symbols is 128. Other elements can have
  IDs without counting toward this limit.
- The renderer allocates a full RGBA8 canvas and
  coverage masks. Temporary RGBA layers for group effects, masks and filters
  can use up to 64 MiB combined. They also count toward `maxDecodedBytes`.
  Each symbol needs a layer only as large as its visible viewport.
  Complex scenes can hit the work limit before the size limit.

## Choose fonts for text

Use `fontStack([primary, fallback])` from `purejsimage/text` with fonts
loaded by the same text module. Pass the stack as `font` to `measureText`,
`.text()` or `rasterizeSvg`. It checks at most 16 fonts in order for each
code point. The first font sets the baseline and line spacing and supplies
the missing glyph. A fallback glyph can extend beyond those metrics.
Kerning stays within each font. For complex shaping, bidirectional text or
color emoji, render the label separately and composite its pixels.

## Verify a migration

After building, run `npm test -- tests/migrate-from-imagescript.test.ts`
from the repository root. This test creates a 2 × 2 image and a 1 × 1
stamp, decodes the watermark example's AVIF with Sharp and compares
every channel with ImageScript.
The [benchmark](../benchmark/README.md#compare-imagescript-edits-and-lossless-avif)
checks both raw edits and a complete PNG to AVIF conversion.

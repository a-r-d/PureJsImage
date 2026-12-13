import type { Method } from './types.ts'

export const development: readonly Method[] = [
  {
    id: 'perceptual-hash',
    name: 'perceptualHash',
    unreleased: true,
    runtime: 'Node.js',
    signature: 'perceptualHash(image: Image, options?: AbortOptions): Promise<string>',
    summary: 'Make a 64-bit fingerprint of a photo to find visually similar images.',
    parameters: [
      {
        name: 'image',
        type: 'Image',
        description:
          'A still image or selected frame. Call `autoOrient()` first to compare photos as displayed.',
      },
      {
        name: 'options.signal',
        type: 'AbortSignal',
        default: 'undefined',
        description: 'Cancel the operation with an AbortController.',
      },
    ],
    returns:
      'A promise for 16 lowercase hexadecimal digits. Compare two results with `hammingDistance()`.',
    example: `import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { perceptualHash } from 'purejsimage/similarity'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
console.log(await perceptualHash(photo.autoOrient()))`,
    expected: 'The sample photo prints `db0f2438257135f3`.',
    pitfall:
      'Jimp uses a different hash algorithm. Recompute stored hashes from the source images before comparing them here.',
    memory:
      'The helper renders a 32 × 32 RGBA preview, composites it over white and calculates a grayscale hash. Decoding the source can use more memory.',
    related: ['hamming-distance', 'auto-orient', 'create-placeholder'],
    source: 'src/similarity.ts',
    guide: { href: '/guides/find-duplicate-images/', label: 'Find duplicate photos' },
  },
  {
    id: 'hamming-distance',
    name: 'hammingDistance',
    unreleased: true,
    runtime: 'Node.js',
    signature: 'hammingDistance(a: string, b: string): number',
    summary: 'Count how many bits differ between two image fingerprints.',
    parameters: [
      {
        name: 'a',
        type: 'string',
        description: 'The first 16-digit hexadecimal hash, including any leading zeros.',
      },
      {
        name: 'b',
        type: 'string',
        description:
          'The second 16-digit hexadecimal hash. Both inputs accept uppercase or lowercase letters.',
      },
    ],
    returns:
      'An integer from 0 for identical hashes to 64 when every bit differs. Invalid hashes throw `INVALID_INPUT`.',
    example: `import { hammingDistance } from 'purejsimage/similarity'

const first = 'db0f2438257135f3'
const second = 'db0f2438257135f0'
console.log(hammingDistance(first, second))`,
    expected: 'Prints `2`. The final digits `3` and `0` differ in two bits.',
    pitfall:
      'Two solid colors can have identical hashes. Review the original images before deleting a possible duplicate.',
    memory: 'The comparison uses two 32-bit groups per hash. It never reads the image files.',
    related: ['perceptual-hash', 'auto-orient'],
    source: 'src/similarity.ts',
    guide: { href: '/guides/find-duplicate-images/', label: 'Compare two JPEGs' },
  },
  {
    id: 'measure-text',
    name: 'measureText',
    unreleased: true,
    runtime: 'Node.js',
    signature: 'measureText(value: string, options: TextOptions): TextMeasurement',
    summary:
      'Measure a caption before drawing it. Use the same font and layout options with `text()`.',
    parameters: [
      {
        name: 'value',
        type: 'string',
        description: 'Text to lay out, up to 16,384 UTF-16 code units. Newlines start new lines.',
      },
      {
        name: 'options.font',
        type: 'TextFont',
        description:
          'Load font bytes with `loadFont()` or `loadFontAsync()`. Supply a TrueType font named `caption.ttf` for the example.',
      },
      {
        name: 'options.size',
        type: 'number',
        description: 'Font size in pixels, greater than 0 and at most 4,096.',
      },
      {
        name: 'options.maxWidth',
        type: 'number',
        default: 'No wrapping limit',
        description: 'Wrap lines at this width in pixels and use it for the alignment box.',
      },
      {
        name: 'options.lineHeight',
        type: 'number',
        default: 'Font metrics',
        description:
          'Distance in pixels between consecutive baselines. The default includes the font’s line gap.',
      },
    ],
    returns:
      'Read `width` for the longest line, `boxWidth` for alignment, `height` for the full layout and `lineCount` for the number of lines. Empty text gives four zeros.',
    example: `import { readFile } from 'node:fs/promises'
import { loadFont, measureText } from 'purejsimage/text'

const font = loadFont(await readFile('caption.ttf'))
const style = { font, size: 16, maxWidth: 200, lineHeight: 20 }
const layout = measureText('A\\nB', style)
console.log(layout.lineCount, layout.boxWidth)`,
    expected: 'Prints `2 200` for two lines in a 200-pixel alignment box.',
    pitfall:
      'A single wide glyph can exceed `maxWidth`. Letters can also extend past their measured advances, so leave some padding when cropping.',
    memory:
      'Measurement lays out glyphs and lines in memory without drawing a mask or allocating an image. Reuse the loaded font for more captions.',
    related: ['text', 'rasterize-svg'],
    source: 'src/text/index.ts',
    guide: { href: '/guides/text-watermark/', label: 'Draw a text watermark' },
  },
  {
    id: 'create-png-codec',
    name: 'createPngCodec',
    unreleased: true,
    runtime: 'Node.js',
    signature: 'createPngCodec(options?: Readonly<PngCodecOptions>): ImageCodec',
    summary:
      'Choose how to handle a missing palette entry or extra decompressed bytes in PNG and APNG files.',
    parameters: [
      {
        name: 'options.invalidPaletteIndex',
        type: "'error' | 'opaque-black'",
        default: "'error'",
        description:
          'Use `opaque-black` to replace an out-of-range palette index with opaque black. Missing or malformed palettes still fail.',
      },
      {
        name: 'options.maxExtraInflatedBytes',
        type: 'number',
        default: '0',
        description:
          'Allow 0 to 65,536 extra bytes after the last decompressed scanline of each image or frame. Checksums still apply.',
      },
    ],
    returns:
      'A codec to register in place of `pngCodec`. With the default settings the function returns `pngCodec` itself.',
    example: `import { createImageLibrary } from 'purejsimage'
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
console.log(...data.subarray(4, 8))`,
    expected:
      'Prints `0 0 0 255` for the recovered pixel. With the default codec, `toRaw()` rejects this image with `INVALID_INPUT`.',
    pitfall:
      'Opening with `tolerantDecoding: false` disables both recovery options. Reading metadata alone skips the palette index check.',
    memory:
      'Extra decompressed bytes count toward `maxDecodedBytes`. The example also allocates a full RGBA image for `toRaw()`.',
    related: ['open', 'to-raw', 'png', 'encode-png-animation'],
    source: 'src/codecs/png.ts',
  },
  {
    id: 'create-placeholder',
    name: 'createPlaceholder',
    unreleased: true,
    runtime: 'Node.js',
    signature:
      'createPlaceholder(image: Image, options?: PlaceholderOptions): Promise<ImagePlaceholder>',
    summary: 'Get a background color and a BlurHash to display while a photo loads.',
    parameters: [
      {
        name: 'image',
        type: 'Image',
        description:
          'A still image or selected frame. Apply the desired crop and orientation before sampling.',
      },
      {
        name: 'options.componentsX',
        type: 'number',
        default: '4',
        description: 'Horizontal BlurHash components, an integer from 1 to 9.',
      },
      {
        name: 'options.componentsY',
        type: 'number',
        default: '3',
        description: 'Vertical BlurHash components, an integer from 1 to 9.',
      },
      {
        name: 'options.background',
        type: 'string',
        default: "'#ffffff'",
        description: 'A six-digit `#RRGGBB` color to show behind transparent pixels.',
      },
      {
        name: 'options.signal',
        type: 'AbortSignal',
        default: 'undefined',
        description: 'Cancel sampling with an AbortController.',
      },
    ],
    returns:
      'A promise for `dominantColor`, a CSS hex color from the most common group of similar colors, and `blurHash`, a string describing the preview.',
    example: `import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { createPlaceholder } from 'purejsimage/placeholder'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
const preview = await createPlaceholder(photo.autoOrient())
console.log(preview.dominantColor, preview.blurHash.length)`,
    expected:
      'The sample photo prints `#121a15 28`. The default 4 × 3 components produce a 28-character BlurHash.',
    pitfall:
      'Use a BlurHash decoder to draw the preview at the final image’s aspect ratio. You can use `dominantColor` directly in CSS.',
    memory:
      'The helper samples a 32 × 32 RGBA image and groups its pixels into 512 color bins. Source decoding and earlier transforms have their own memory costs.',
    related: ['auto-orient', 'crop', 'perceptual-hash'],
    source: 'src/placeholder.ts',
  },
  {
    id: 'keep-photo-credits',
    name: 'keepPhotoCredits',
    unreleased: true,
    runtime: 'Node.js',
    signature: 'keepPhotoCredits(image: Image, fields?: readonly PhotoCredit[]): Image',
    summary:
      'Copy selected EXIF credits from a JPEG while dropping other EXIF tags, including GPS coordinates.',
    parameters: [
      {
        name: 'image',
        type: 'Image',
        description: 'An image opened from a JPEG. Other input formats are unsupported.',
      },
      {
        name: 'fields',
        type: 'readonly PhotoCredit[]',
        default: "['artist', 'copyright']",
        description:
          'Choose `artist`, `copyright` or both. Each field can appear once. Values must be printable ASCII in the first EXIF directory.',
      },
    ],
    returns:
      'A new image pipeline. When encoding, it writes fresh EXIF containing only the selected credits it found. If none are present it omits EXIF.',
    example: `import { createImageLibrary } from 'purejsimage'
import { jpegCodec, keepPhotoCredits } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
const credited = keepPhotoCredits(photo, ['copyright'])
await credited.autoOrient().resize({ width: 350 }).jpeg().toFile('preview.jpg')`,
    expected:
      'Writes a 350 × 216 `preview.jpg` from the sample photo. The sample has no copyright field, so the output contains no EXIF.',
    pitfall:
      'Repeated calls keep only fields selected every time. Even `keepExif()` cannot restore discarded fields. Use `keepIcc()` separately for the color profile.',
    memory:
      'Credit selection reads JPEG header metadata and builds a small EXIF block. It needs no extra copy of the image pixels.',
    related: ['keep-exif', 'keep-icc', 'auto-orient', 'jpeg'],
    source: 'src/codecs/jpeg-credits.ts',
  },
  {
    id: 'rasterize-svg',
    name: 'rasterizeSvg',
    unreleased: true,
    runtime: 'Node.js',
    signature:
      "rasterizeSvg(source: string, options?: SvgOptions): { width: number, height: number, data: Uint8Array, format: 'rgba8', stride: number, alpha: 'straight' }",
    summary: 'Turn a simple static SVG into RGBA pixels you can pass to `fromRaw()`.',
    parameters: [
      {
        name: 'source',
        type: 'string',
        description:
          'SVG markup with dimensions or a `viewBox`. Use solid fills on basic shapes and paths.',
      },
      {
        name: 'options.font',
        type: 'TextFont',
        default: 'undefined',
        description:
          'Supply one loaded font for simple horizontal text labels. The default font size is 16 pixels.',
      },
      {
        name: 'options.limits',
        type: 'ImageLimitOptions',
        default: 'defaultImageLimits',
        description:
          'Lower the allowed dimensions, pixel count or input size. SVG has additional hard limits of 1 MiB of UTF-8, 65,536 pixels per side and 16,777,216 pixels in total.',
      },
    ],
    returns:
      'A canvas with width, height and tightly packed RGBA8 `data`. The alpha is straight and `stride` is the number of bytes per row.',
    example: `import { createImageLibrary } from 'purejsimage'
import { pngCodec } from 'purejsimage/codecs/png'
import { rasterizeSvg } from 'purejsimage/svg'

const icon = rasterizeSvg(
  '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#2784ff"/></svg>'
)
const images = createImageLibrary([pngCodec])
await images.fromRaw(icon.data, icon).png().toFile('icon.png')`,
    expected: 'Writes a 24 × 24 `icon.png` with a blue circle and transparent corners.',
    pitfall:
      'Pass the SVG markup directly. Strokes, gradients, scripts and external references are unsupported.',
    memory:
      'The whole canvas uses four bytes per pixel, up to 64 MiB. Parsing the SVG and drawing the shapes also use memory.',
    related: ['from-raw', 'measure-text', 'png'],
    source: 'src/svg/index.ts',
  },
  {
    id: 'encode-png-animation',
    name: 'encodePngAnimation',
    unreleased: true,
    runtime: 'Node.js',
    signature:
      'encodePngAnimation(frames: AsyncIterable<PngAnimationInputFrame> | Iterable<PngAnimationInputFrame>, options: EncodePngAnimationOptions): AsyncGenerator<Uint8Array>',
    summary: 'Write an animated PNG from a sequence of full RGBA frames with individual delays.',
    parameters: [
      {
        name: 'frames',
        type: 'AsyncIterable<PngAnimationInputFrame> | Iterable<PngAnimationInputFrame>',
        description:
          'Each frame supplies tightly packed RGBA8 `data` as a Uint8Array or Uint8ClampedArray and a `durationMs` from 0 to 65,535,000.',
      },
      {
        name: 'options.width',
        type: 'number',
        description: 'Canvas width in pixels, the same for every frame.',
      },
      {
        name: 'options.height',
        type: 'number',
        description:
          'Canvas height in pixels. Every frame must contain exactly `width * height * 4` bytes.',
      },
      {
        name: 'options.frameCount',
        type: 'number',
        description:
          'Exact number of frames. The encoder needs this before writing the PNG header.',
      },
      {
        name: 'options.loop',
        type: 'number',
        default: '0',
        description: 'Total plays including the first. Zero repeats forever.',
      },
      {
        name: 'options.limits',
        type: 'ImageLimitOptions',
        default: 'defaultImageLimits',
        description:
          'Defaults allow 1,000 frames and 128 MiB of input per frame. Set `maxAnimationPixels` to cap width × height × frame count. This cap is off by default.',
      },
      {
        name: 'options.signal',
        type: 'AbortSignal',
        default: 'undefined',
        description: 'Cancel encoding with an AbortController.',
      },
    ],
    returns:
      'An async generator of PNG byte chunks. Pass it to Node’s `writeFile()` or consume the chunks in order with `for await`.',
    example: `import { rename, writeFile } from 'node:fs/promises'
import { encodePngAnimation } from 'purejsimage/apng'

const frames = [
  { data: Uint8Array.of(255, 0, 0, 255), durationMs: 500 },
  { data: Uint8Array.of(0, 0, 255, 255), durationMs: 500 },
]
const chunks = encodePngAnimation(frames, {
  width: 1, height: 1, frameCount: frames.length, loop: 2,
})
await writeFile('blink.tmp', chunks)
await rename('blink.tmp', 'blink.png')`,
    expected:
      'Writes a 1 × 1 `blink.png` that displays red for 500 ms and blue for 500 ms, then repeats once.',
    pitfall:
      'A wrong frame count can fail after some chunks have been written. Discard partial output on failure and publish only after the generator finishes.',
    memory:
      'The encoder keeps one RGBA canvas and queues the current frame’s compressed chunks. Supply frames from a generator to avoid retaining the whole sequence.',
    related: ['png', 'to-raw', 'create-png-codec'],
    source: 'src/codecs/png-frames.ts',
  },
]

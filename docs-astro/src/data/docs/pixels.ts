import type { Method, Parameter } from './types.ts'

const ownership: Parameter = {
  name: 'options.ownership',
  type: "'copy' | 'borrow'",
  default: "'copy'",
  description:
    "Choose 'borrow' to read the original array during processing. Keep it available and unchanged until all uses of the image finish.",
}

const inputOptions: readonly Parameter[] = [
  {
    name: 'options.limits',
    type: 'ImageLimitOptions',
    default: 'defaultImageLimits',
    description:
      'Override individual limits on input bytes, dimensions, pixel count and decoded bytes. The default input limit is 128 MiB.',
  },
  {
    name: 'options.threads',
    type: 'number',
    default: '1',
    description:
      'Set the thread count to a positive integer. The runtime can use fewer, including just one.',
  },
  {
    name: 'options.signal',
    type: 'AbortSignal',
    default: 'None',
    description:
      'An already aborted signal stops the read before the library copies pixels. To cancel later work, also pass a signal to the output method.',
  },
]

const outputSignal: Parameter = {
  name: 'options.signal',
  type: 'AbortSignal',
  default: 'None',
  description: 'Cancel the operation while it processes the image.',
}

const sigma: Parameter = {
  name: 'options.sigma',
  type: 'number',
  default: '1',
  description:
    'Gaussian standard deviation in pixels, from 0.3 to 10. The radius is three times this value rounded up. At the edges, the filter repeats the nearest pixel.',
}

const placement: readonly Parameter[] = [
  {
    name: 'options.gravity',
    type: 'CompositeGravity',
    default: "'southeast'",
    description:
      'Place the box at center, north, south, east, west, northeast, northwest, southeast or southwest.',
  },
  {
    name: 'options.left',
    type: 'number',
    default: 'From gravity',
    description:
      'Integer x coordinate of the left edge in pixels. Overrides horizontal placement only.',
  },
  {
    name: 'options.top',
    type: 'number',
    default: 'From gravity',
    description:
      'Integer y coordinate of the top edge in pixels. Overrides vertical placement only.',
  },
  {
    name: 'options.opacity',
    type: 'number',
    default: '1',
    description: 'Multiply the alpha by a number from 0 (invisible) to 1 (original opacity).',
  },
]

export const pixels: readonly Method[] = [
  {
    id: 'from-raw',
    name: 'fromRaw',
    signature: 'fromRaw(data: RawData, options: RawInputOptions): Image',
    summary:
      'Start with pixels you already have, such as an RGBA bitmap from Jimp. You can resize them or write a PNG without first encoding the input.',
    parameters: [
      {
        name: 'data',
        type: 'RawData',
        description:
          'Pass a Uint8Array or Uint8ClampedArray for 8-bit samples, a Uint16Array for 16-bit integers or a Float32Array for floating point. Store pixels left to right, starting at the top.',
      },
      {
        name: 'options.width',
        type: 'number',
        description: 'Number of pixels in each row, a positive integer.',
      },
      {
        name: 'options.height',
        type: 'number',
        description: 'Number of rows, a positive integer.',
      },
      {
        name: 'options.format',
        type: 'ConvertiblePixelFormat',
        description:
          'Choose gray8, rgb8, rgba8, gray16, rgb16, rgba16, grayf32, rgbf32 or rgbaf32. Store channel values together for each pixel.',
      },
      {
        name: 'options.stride',
        type: 'number',
        default: 'Packed row size in bytes',
        description:
          'Distance in bytes between row starts. It must fit a complete row and be a multiple of the sample size. The last row needs no trailing padding.',
      },
      {
        name: 'options.alpha',
        type: "'straight' | 'premultiplied'",
        default: "'straight' for RGBA",
        description:
          'Use this for RGBA pixels. With rgba8, choose `premultiplied` when color values already include alpha. Converting to straight alpha clears the color channels wherever alpha is zero.',
      },
      ownership,
      ...inputOptions,
    ],
    returns:
      'An Image immediately. You can call `resize()` or another transform without awaiting the input.',
    example: `import { createImageLibrary } from 'purejsimage'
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
  .png().toFile('icon.png')`,
    expected:
      'Open `icon.png`. The 128 × 128 image has red and green squares above a blue square and a transparent corner.',
    pitfall:
      'A PNG or JPEG Buffer contains an encoded file. Use `images.open()` for that. A raw Buffer must contain the pixel samples themselves.',
    memory:
      'The default copy removes row padding and takes width × height × bytes per pixel. Borrowing skips that initial copy. Both modes check input limits including padding between rows.',
    related: ['to-raw', 'from-image-data', 'resize'],
    source: 'src/raw-input.ts',
    runtime: 'Node.js',
    guide: { href: '/raw-pixels/#jimp-bitmap', label: 'Resize a Jimp bitmap' },
  },
  {
    id: 'to-raw',
    name: 'toRaw',
    signature: 'toRaw(options?: Readonly<RawOutputOptions>): Promise<RawPixels>',
    summary:
      'Read the finished pixels into a typed array to inspect colors, feed another library or implement your own pixel operation.',
    parameters: [
      {
        name: 'options.format',
        type: "'rgba8'",
        default: 'Current pixel format',
        description:
          'Request four 8-bit channels from integer samples. RGB and gray inputs get opaque alpha. Omit this option to retain the current sample type and channel count.',
      },
      outputSignal,
    ],
    returns:
      'A promise for width, height, format, stride in bytes, alpha and a packed data array. The array is a Uint8Array, Uint16Array or Float32Array. Color information and sample bit depths are included when available.',
    example: `import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
const pixels = await photo.resize({ width: 320 })
  .toRaw({ format: 'rgba8' })
const x = 10
const y = 20
const start = y * pixels.stride + x * 4
console.log(pixels.width, pixels.height, pixels.stride)
console.log([...pixels.data.subarray(start, start + 4)])`,
    expected:
      'The sample prints `320 197 1280` and then `[209, 209, 209, 255]` for the pixel at (10, 20). The JPEG has no transparency, so alpha is 255.',
    pitfall:
      'Use a still image or select one frame. Call `toRaw()` before choosing an encoder or preserving metadata. For floating point input, map the range with `convertPixelFormat()` before requesting rgba8.',
    memory:
      'Each call allocates a full output array. A 4000 × 3000 RGBA8 result needs 48,000,000 bytes. Resizing or cropping first reduces that allocation.',
    related: ['from-raw', 'to-image-data', 'convert-pixel-format'],
    source: 'src/raw-output.ts',
    runtime: 'Node.js',
    guide: { href: '/raw-pixels/#png-to-rgba', label: 'Read RGBA pixels from a PNG' },
  },
  {
    id: 'from-image-data',
    name: 'fromImageData',
    signature: 'fromImageData(input: ImageData, options?: BrowserPixelOptions): Image',
    summary:
      'Resize or filter an ImageData object in the browser. When the result is also pixels, you can skip registering file codecs.',
    parameters: [
      {
        name: 'input',
        type: 'ImageData',
        description:
          'An 8-bit sRGB image with straight RGBA samples in a Uint8ClampedArray. Width and height come from the object.',
      },
      ownership,
      ...inputOptions,
    ],
    returns: 'An Image immediately, with the same dimensions and four 8-bit channels.',
    example: `import { createImageLibrary } from 'purejsimage/browser'

const images = createImageLibrary([])
const input = new ImageData(
  Uint8ClampedArray.of(255, 80, 0, 255, 0, 40, 220, 255),
  2, 1,
)
const result = await images.fromImageData(input)
  .resize({ width: 200, kernel: 'nearest' })
  .toImageData()
console.log(result.width, result.height)
console.log([...result.data.slice(0, 4)])`,
    expected:
      'The console shows `200 100` and `[255, 80, 0, 255]`. Nearest neighbor repeats the first pixel across the left half of each row.',
    pitfall:
      'Display P3 and floating point ImageData need conversion to 8-bit sRGB first. If you have a typed array with padding between rows, use `fromRaw()` with a stride.',
    memory:
      'The default snapshot copies four bytes per pixel. Borrow the input only if your drawing code can leave it untouched until all processing finishes.',
    related: ['from-canvas', 'from-raw', 'to-image-data'],
    source: 'src/browser-pixels.ts',
    runtime: 'Browser',
    guide: { href: '/raw-pixels/#resize-imagedata', label: 'Draw a resized gradient' },
  },
  {
    id: 'from-canvas',
    name: 'fromCanvas',
    signature:
      "fromCanvas(input: HTMLCanvasElement | OffscreenCanvas, options?: Omit<BrowserPixelOptions, 'ownership'>): Image",
    summary:
      'Take a snapshot of a readable 2D canvas to resize, filter or encode. The snapshot uses the canvas pixel dimensions even when CSS changes its display size.',
    parameters: [
      {
        name: 'input',
        type: 'HTMLCanvasElement | OffscreenCanvas',
        description:
          'A canvas with a readable 2D context. The library requests sRGB pixels from the whole canvas.',
      },
      ...inputOptions,
    ],
    returns: 'An Image immediately. Later drawing on the canvas leaves the snapshot unchanged.',
    example: `import { createImageLibrary } from 'purejsimage/browser'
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
document.body.append(preview)`,
    expected:
      'A solid purple 160 × 80 PNG appears on the page even though the code cleared the source canvas before encoding.',
    pitfall:
      'A canvas that includes cross-origin images without read permission can fail with UNSUPPORTED_OPERATION. A canvas already using WebGL cannot supply a 2D context.',
    memory:
      'The snapshot takes four bytes per canvas pixel in addition to the canvas itself. If you need only a small region, pass the result of getImageData(x, y, width, height) to `fromImageData()`.',
    related: ['from-image-data', 'to-image-data', 'to-blob'],
    source: 'src/browser-pixels.ts',
    runtime: 'Browser',
    guide: { href: '/raw-pixels/#canvas-to-png', label: 'Make a PNG Blob from Canvas' },
  },
  {
    id: 'to-image-data',
    name: 'toImageData',
    signature: 'toImageData(options?: Readonly<AbortOptions>): Promise<ImageData>',
    summary:
      'Get browser ImageData you can draw with `putImageData()` or edit as RGBA bytes. Import createImageLibrary from purejsimage/browser.',
    parameters: [outputSignal],
    returns:
      'A promise for an ImageData object with straight RGBA8 samples in a Uint8ClampedArray.',
    example: `import { createImageLibrary } from 'purejsimage/browser'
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
document.body.append(canvas)`,
    expected:
      'With the sample at /photo.jpg, the page displays a 320 × 197 canvas. The image data contains 252,160 bytes.',
    pitfall:
      'Convert known non-sRGB colors to sRGB before drawing. For floating point input, map the values to display bytes first. Call this method before adding an encoder.',
    memory:
      'The browser adapter wraps a full RGBA8 output array. Resizing before `toImageData()` saves memory. Drawing also uses the canvas’s own pixel storage.',
    related: ['from-image-data', 'from-canvas', 'to-raw'],
    source: 'src/browser-pixels.ts',
    runtime: 'Browser',
    guide: { href: '/raw-pixels/#resize-imagedata', label: 'Resize and draw ImageData' },
  },
  {
    id: 'blur',
    name: 'blur',
    signature: 'blur(options?: BlurOptions): Image',
    summary:
      'Soften an image with a Gaussian blur. For a small preview, resize first so the blur width is measured in output pixels.',
    parameters: [sigma],
    returns:
      'A new Image with the same dimensions and 8-bit gray, RGB or straight RGBA format. Alpha stays unchanged.',
    example: `import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
await photo.autoOrient().resize({ width: 320 })
  .blur({ sigma: 2 })
  .jpeg({ quality: 85 }).toFile('soft.jpg')`,
    expected:
      'The sample produces `soft.jpg`, a 320 × 197 JPEG with softened edges. With `sigma: 2`, the filter reaches six pixels in each direction.',
    pitfall:
      'A sigma of 0.3 passes pixels through. Blur keeps the alpha edge sharp. Hidden colors in transparent pixels can bleed into visible pixels. For opaque output, flatten onto the final background before blurring.',
    memory:
      'The filter holds neighboring rows. Larger sigma values increase the number of rows it needs. Resizing first also shortens those rows.',
    related: ['sharpen', 'resize', 'modulate'],
    source: 'src/sharpen.ts',
    runtime: 'Node.js',
  },
  {
    id: 'grayscale',
    name: 'grayscale',
    signature: 'grayscale(): Image',
    summary:
      'Turn an 8-bit image into one gray channel. The value for each pixel is 0.2126 × red + 0.7152 × green + 0.0722 × blue, rounded to the nearest byte.',
    parameters: [],
    returns:
      'A new Image with the same dimensions in gray8. Existing gray8 pixels pass through unchanged.',
    example: `import { createImageLibrary } from 'purejsimage'

const images = createImageLibrary([])
const redAndGreen = images.fromRaw(
  Uint8Array.of(255, 0, 0, 255, 0, 255, 0, 0),
  { width: 2, height: 1, format: 'rgba8' },
)
const gray = await redAndGreen.grayscale().toRaw()
console.log(gray.format, gray.alpha, [...gray.data])`,
    expected:
      'The console shows `gray8`, `none` and `[54, 182]`. Even the fully transparent green pixel contributes its color.',
    pitfall:
      'Grayscale drops alpha. For a monochrome RGBA image with the original transparency, use `modulate({ saturation: 0 })`.',
    memory:
      'The filter processes one row at a time. A packed gray8 result takes one byte per pixel, compared with four for RGBA8.',
    related: ['modulate', 'lut', 'to-raw'],
    source: 'src/color-filters.ts',
    runtime: 'Node.js',
  },
  {
    id: 'modulate',
    name: 'modulate',
    signature: 'modulate(options?: ModulateOptions): Image',
    summary:
      'Change brightness, saturation, hue or lightness while keeping the original alpha. Use saturation zero for a monochrome image with transparent edges.',
    parameters: [
      {
        name: 'options.brightness',
        type: 'number',
        default: '1',
        description: 'Multiply color values by a factor from 0 to 10. A factor of 0.5 halves them.',
      },
      {
        name: 'options.saturation',
        type: 'number',
        default: '1',
        description:
          'Scale the color difference from gray by a factor from 0 to 10. Values above 1 intensify colors.',
      },
      {
        name: 'options.hue',
        type: 'number',
        default: '0',
        description:
          'Rotate the color channels in the Rec. 709 Cb/Cr plane by a finite number of degrees. Positive angles turn Cb toward Cr.',
      },
      {
        name: 'options.lightness',
        type: 'number',
        default: '0',
        description:
          'Add a value from −255 to 255 to luma after applying brightness. For example, 10 lifts black to gray level 10.',
      },
    ],
    returns:
      'A new Image with the same dimensions and 8-bit gray, RGB or straight RGBA format. With no options the pixels pass through.',
    example: `import { createImageLibrary } from 'purejsimage'

const images = createImageLibrary([])
const red = images.fromRaw(Uint8Array.of(255, 0, 0, 128), {
  width: 1, height: 1, format: 'rgba8',
})
const muted = await red.modulate({ saturation: 0 }).toRaw()
console.log([...muted.data])`,
    expected:
      'The console shows `[54, 54, 54, 128]`. The red becomes gray and the alpha remains 128.',
    pitfall:
      'Gray input responds only to brightness and lightness. Color values round and clip to the 0 to 255 range, so a large brightness increase can erase highlight detail.',
    memory:
      'The filter uses the current row and keeps the original number of channels. Use `grayscale()` if you only need one byte per pixel and can discard alpha.',
    related: ['grayscale', 'blur', 'to-raw'],
    source: 'src/color-filters.ts',
    runtime: 'Node.js',
  },
  {
    id: 'sharpen',
    name: 'sharpen',
    signature: 'sharpen(options?: SharpenOptions): Image',
    summary:
      'Make edges clearer after resizing. Each gray or RGB channel gains a fraction of the difference between the original value and a Gaussian blur.',
    parameters: [
      sigma,
      {
        name: 'options.amount',
        type: 'number',
        default: '1',
        description:
          'Multiply the difference by a factor from 0 to 10 before adding it back. Zero disables sharpening.',
      },
      {
        name: 'options.threshold',
        type: 'number',
        default: '0',
        description:
          'Skip differences smaller than this many byte levels, from 0 to 255. Raise the threshold to avoid amplifying small variations in smooth areas.',
      },
    ],
    returns:
      'A new Image with the same dimensions and 8-bit gray, RGB or straight RGBA format. The filter keeps alpha unchanged.',
    example: `import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
const small = photo.autoOrient().resize({ width: 640 })
await small.jpeg({ quality: 90 }).toFile('before.jpg')
await small.sharpen({ sigma: 1, amount: 0.7, threshold: 3 })
  .jpeg({ quality: 90 }).toFile('after.jpg')`,
    expected:
      'Compare `before.jpg` and `after.jpg` at 100% zoom. Both are 640 × 395 for the sample. Look at the edges of small text in `after.jpg`.',
    pitfall:
      'A large amount can create bright or dark outlines. Set the final dimensions before sharpening. Hidden colors in transparent pixels affect nearby edges. For opaque output, flatten onto the final background first.',
    memory:
      'The filter keeps neighboring rows for the Gaussian blur. The example runs the resize twice to save the comparison. For a single output, omit the first write.',
    related: ['blur', 'resize', 'modulate'],
    source: 'src/sharpen.ts',
    runtime: 'Node.js',
  },
  {
    id: 'text',
    name: 'text',
    signature: 'text(value: string, options: TextOptions): Image',
    summary:
      'Draw a caption or watermark with a font you supply. For the example, put a TrueType font named `caption.ttf` beside `photo.jpg`.',
    parameters: [
      {
        name: 'value',
        type: 'string',
        description:
          'Text to draw, up to 16,384 UTF-16 code units. Use a newline to start another line.',
      },
      {
        name: 'options.font',
        type: 'TextFont',
        description:
          'Pass TrueType or OpenType bytes to `loadFont()` from purejsimage/text. Reuse the returned font across images.',
      },
      {
        name: 'options.size',
        type: 'number',
        description:
          'Font em size in pixels. Use a positive number up to 4096. The visible letter height depends on the font.',
      },
      {
        name: 'options.color',
        type: 'Background',
        default: "'#000000'",
        description:
          'Use #RRGGBB, #RRGGBBAA or transparent. Opacity also applies to the color’s alpha.',
      },
      {
        name: 'options.maxWidth',
        type: 'number',
        default: 'Width of the longest line',
        description:
          'Width of the text box in pixels. A positive width enables wrapping. Without it only explicit line breaks start new lines.',
      },
      {
        name: 'options.align',
        type: "'left' | 'center' | 'right'",
        default: "'left'",
        description:
          'Align lines within the text box. Use gravity, left and top to position the box on the image.',
      },
      {
        name: 'options.lineHeight',
        type: 'number',
        default: 'From the font metrics',
        description: 'Positive distance between consecutive baselines in pixels.',
      },
      ...placement,
    ],
    returns:
      'A new Image with the text drawn on the existing 8-bit gray, RGB or straight RGBA pixels. The canvas size stays the same.',
    example: `import { readFile } from 'node:fs/promises'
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
  .jpeg({ quality: 90 }).toFile('proof.jpg')`,
    expected:
      'The sample creates a 640 × 395 `proof.jpg` with a red DRAFT label near the upper left. The text box starts 16 pixels from the top and left.',
    pitfall:
      'Load font bytes before calling text(). A CSS family name will fail. Position the box after resizing to keep a fixed pixel margin. Parts of letters outside the image are clipped.',
    memory:
      'The renderer stores one byte per pixel in the visible text bounds and blends the mask into image rows. A single mask can use at most 16 MiB, subject to the image limits.',
    related: ['composite', 'resize', 'to-file'],
    source: 'src/text/index.ts',
    runtime: 'Node.js',
    guide: { href: '/guides/text-watermark/#run', label: 'Place text on a translucent label' },
  },
  {
    id: 'composite',
    name: 'composite',
    signature: 'composite(overlay: Uint8Array, options?: CompositeOptions): Image',
    summary:
      'Place a logo or badge on an image. The overlay can be an encoded PNG with transparency. By default it sits in the bottom right corner.',
    parameters: [
      {
        name: 'overlay',
        type: 'Uint8Array',
        description:
          'Encoded image bytes, including a Node.js Buffer. Register the overlay codec alongside the base image codec.',
      },
      ...placement,
    ],
    returns:
      'A new Image with the overlay blended into the 8-bit gray, RGB or straight RGBA base. The output keeps the base dimensions.',
    example: `import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { pngCodec } from 'purejsimage/codecs/png'

const images = createImageLibrary([jpegCodec, pngCodec])
const badge = await images.fromRaw(Uint8Array.of(0, 80, 255), {
  width: 1, height: 1, format: 'rgb8',
}).resize({ width: 32, kernel: 'nearest' }).png().toBuffer()

const photo = await images.open('photo.jpg')
await photo.autoOrient().resize({ width: 640 })
  .composite(badge, { left: 12, top: 12, opacity: 0.75 })
  .jpeg({ quality: 90 }).toFile('badge.jpg')`,
    expected:
      'The sample produces `badge.jpg`, a 640 × 395 JPEG. A translucent blue 32 × 32 square starts 12 pixels from the top and left.',
    pitfall:
      'Encode raw overlay pixels before passing them here. Negative offsets clip the overlay. A box entirely outside the base has no visible effect.',
    memory:
      'The operation copies the encoded bytes. The blend stores only the visible overlay pixels as it processes base rows. The overlay decoder also needs working memory and uses the same input limits.',
    related: ['text', 'from-raw', 'resize'],
    source: 'src/composite.ts',
    runtime: 'Node.js',
    guide: {
      href: '/guides/text-watermark/#placement',
      label: 'Calculate the position of a watermark',
    },
  },
  {
    id: 'lut',
    name: 'lut',
    signature: 'lut(options: LutOptions): Image',
    summary:
      'Map each byte value through a 256-entry lookup table. Use it to invert gray values, color a grayscale image or adjust RGBA channels independently.',
    parameters: [
      {
        name: 'options.format',
        type: 'LutPixelFormat',
        description:
          'Choose gray8, rgb8 or rgba8 for gray8 input. With rgba8 input the output must also be rgba8.',
      },
      {
        name: 'options.table',
        type: 'Uint8Array',
        description:
          'Store all output channels together for each value from 0 through 255. Supply exactly 256 bytes for gray8, 768 for rgb8 or 1024 for rgba8.',
      },
    ],
    returns: 'A new Image with unchanged dimensions and the requested output format.',
    example: `import { createImageLibrary } from 'purejsimage'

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
console.log([...colored.data])`,
    expected:
      'The three pixels become blue, purple and red. The console shows `[0, 0, 255, 128, 0, 127, 255, 0, 0]`.',
    pitfall:
      'For an RGB photo, call `grayscale()` before applying a color palette. For RGBA, each channel uses its own index. Set `table[4 * i + 3]` to `i` for each value to preserve alpha.',
    memory:
      'The table takes at most 1024 bytes. The transform allocates output in pixel blocks. Calling `toRaw()` collects the complete result in memory.',
    related: ['grayscale', 'modulate', 'to-raw'],
    source: 'src/lut.ts',
    runtime: 'Node.js',
  },
]

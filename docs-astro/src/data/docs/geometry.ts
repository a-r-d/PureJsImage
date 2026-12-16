import type { Method } from './types.ts'

const photo = `import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')`

const grid = `import { createImageLibrary } from 'purejsimage'

const images = createImageLibrary([])
const pixels = Uint8Array.of(
  1, 2, 3,
  4, 5, 6,
)
const grid = images.fromRaw(pixels, { width: 3, height: 2, format: 'gray8' })`

const original = {
  name: 'image',
  type: 'Image',
  description:
    'A still image or selected frame. Pass it before calling `autoOrient()`, resizing or encoding. You can call `keepExif()` or `keepIcc()` first.',
}

const signal = {
  name: 'options.signal',
  type: 'AbortSignal',
  default: 'None',
  description:
    'Cancel the search. Pass a signal to the output method separately to cancel the later encode.',
}

export const geometry: readonly Method[] = [
  {
    id: 'resize',
    name: 'resize',
    signature: 'resize(options: ResizeOptions): Image',
    summary:
      'Make a thumbnail, fit a photo within maximum dimensions or crop it to fill a box. Supply one dimension to keep the proportions. With two dimensions, choose how to handle a different aspect ratio.',
    parameters: [
      {
        name: 'options.width',
        type: 'number',
        default: 'From height',
        description:
          'Target width in pixels. Supply at least one dimension. Each must be a positive safe integer.',
      },
      {
        name: 'options.height',
        type: 'number',
        default: 'From width',
        description:
          'Target height in pixels. With one dimension, the other rounds to the nearest pixel, with a minimum of one.',
      },
      {
        name: 'options.fit',
        type: 'ResizeFit',
        default: "'cover' with both dimensions",
        description:
          'Requires both dimensions. Use `cover` to crop, `contain` to pad or `fill` to stretch. To keep the whole image without padding, choose `inside` for a maximum size or `outside` for a minimum size.',
      },
      {
        name: 'options.position',
        type: 'ResizePosition',
        default: "'center'",
        description:
          'For `cover` or `contain`, choose `center` or a compass direction such as `north`, `east` or `southwest`. For `cover` you can also center the crop on a point like `{ x: 0.8, y: 0.5 }`. Both coordinates run from 0 to 1 from the top left. The crop stops at the image edges.',
      },
      {
        name: 'options.background',
        type: 'Background',
        default: "'transparent'",
        description:
          'Padding color for `contain` only. Use `transparent`, `#RRGGBB` or `#RRGGBBAA`. Save as PNG to keep transparent padding.',
      },
      {
        name: 'options.withoutEnlargement',
        type: "boolean | 'clamp'",
        default: 'false',
        description:
          'Cap the scale at 1 for a single dimension, `inside` or `outside`. With `contain`, small images keep their size and padding fills the box.',
      },
      {
        name: 'options.kernel',
        type: 'ResizeKernel',
        default: "'lanczos3'",
        description:
          'Use `lanczos3` for detail in a smaller photo, `bilinear` for a simpler interpolation or `nearest` for hard edges in pixel art.',
      },
      {
        name: 'options.colorSpace',
        type: "'encoded' | 'linear-light'",
        default: "'encoded'",
        description:
          'Average encoded samples by default. Choose `linear-light` to average light intensities. For 8-bit and 16-bit RGB this requires known sRGB or linear transfer and straight alpha if present.',
      },
    ],
    returns:
      'A new Image. Call `metadata()` on it to check the planned dimensions before encoding. Exceeding `maxWidth`, `maxHeight`, `maxPixels` or `maxDecodedBytes` raises `LIMIT_EXCEEDED`.',
    example: `${photo}

const preview = photo.autoOrient().resize({
  width: 480,
  height: 320,
  fit: 'inside',
  withoutEnlargement: true,
})
await preview.jpeg({ quality: 82 }).toFile('preview.jpg')`,
    expected:
      'The 1400 × 864 sample becomes a 480 × 296 JPEG in `preview.jpg`. A 96 × 64 input stays 96 × 64.',
    pitfall:
      'Both `cover` and `fill` can enlarge a small photo even with `withoutEnlargement: true`. Use `inside` to keep small uploads unchanged in size, or `contain` if the canvas must be exact.',
    memory:
      'Resizing works in rows. A JPEG decoder can often reduce resolution before resampling. Progressive JPEGs also need storage for coefficients between scans.',
    related: ['crop', 'smart-crop', 'auto-orient'],
    source: 'src/resize.ts',
    runtime: 'Node.js',
    guide: { href: '/resize-image-nodejs/#file', label: 'Resize a JPEG file in Node.js' },
  },
  {
    id: 'crop',
    name: 'crop',
    signature: 'crop(options: CropOptions): Image',
    summary:
      'Extract a known rectangle without scaling it. Use the coordinates of the image at this step, so a crop measured on an upright photo belongs after `autoOrient()`.',
    parameters: [
      {
        name: 'options.x',
        type: 'number',
        description: 'Whole pixels from the left edge to the first column to keep. Starts at 0.',
      },
      {
        name: 'options.y',
        type: 'number',
        description: 'Whole pixels from the top edge to the first row to keep. Starts at 0.',
      },
      {
        name: 'options.width',
        type: 'number',
        description:
          'Number of columns to keep. Use a positive integer with `x + width` at most the current image width.',
      },
      {
        name: 'options.height',
        type: 'number',
        description:
          'Number of rows to keep. Use a positive integer with `y + height` at most the current image height.',
      },
    ],
    returns:
      'A new Image with the requested width and height. The top left of the crop becomes (0, 0).',
    example: `${photo}

const banner = photo.autoOrient().crop({
  x: 380, y: 252, width: 640, height: 360,
})
await banner.jpeg({ quality: 90 }).toFile('banner.jpg')`,
    expected: '`banner.jpg` contains the center 640 × 360 pixels of the 1400 × 864 sample.',
    pitfall:
      'A rectangle extending past an edge raises `INVALID_INPUT`. For a user selection, check the dimensions with `await photo.autoOrient().metadata()` and convert preview coordinates to full-size pixels first.',
    memory:
      'An initial crop can let a decoder skip regions outside the rectangle. Other formats may still need to read the whole file. A later crop cannot undo the cost of an earlier transform.',
    related: ['auto-orient', 'resize', 'smart-crop'],
    source: 'src/crop.ts',
    runtime: 'Node.js',
    guide: {
      href: '/blog/sideways-phone-photos/#crop',
      label: 'Crop a phone photo in upright coordinates',
    },
  },
  {
    id: 'rotate',
    name: 'rotate',
    signature: 'rotate(degrees: number, options?: RotateOptions): Image',
    summary:
      'Turn a photo by a quarter turn or straighten a tilted horizon. Multiples of 90° move pixels exactly. Other angles use bilinear interpolation and expand the canvas to fit.',
    parameters: [
      {
        name: 'degrees',
        type: 'number',
        description:
          'Any finite angle in degrees. Positive turns clockwise, negative turns counterclockwise. A full turn leaves the pixels in place.',
      },
      {
        name: 'options.background',
        type: 'Background',
        default: "'transparent'",
        description:
          'Fill the exposed corners with `transparent`, `#RRGGBB` or `#RRGGBBAA`. Quarter turns expose no corners.',
      },
    ],
    returns:
      'A new Image. A 90° or 270° turn swaps the dimensions. Check the expanded width and height with `metadata()` for other angles.',
    example: `${photo}

const preview = photo.autoOrient()
  .resize({ width: 480 })
  .rotate(-8, { background: '#ffffff' })
await preview.jpeg().toFile('turned.jpg')`,
    expected: 'The sample produces a 517 × 360 JPEG turned 8° counterclockwise with white corners.',
    pitfall:
      'Use `autoOrient()` for a sideways phone photo tagged with EXIF orientation. Calling `rotate(90)` as well adds another turn. For transparent corners, choose an output such as PNG.',
    memory:
      'Reordering rows needs temporary storage. Resize first when the final view can be smaller. An expanded canvas can exceed the configured width, height or pixel limits even if the source fits.',
    related: ['auto-orient', 'flip', 'flop', 'resize'],
    source: 'src/rotate.ts',
    runtime: 'Node.js',
    guide: { href: '/guides/#crop', label: 'Crop, resize and rotate a photo' },
  },
  {
    id: 'flip',
    name: 'flip',
    signature: 'flip(): Image',
    summary:
      'Mirror an image from top to bottom. Use this when the first row of a pixel buffer belongs at the bottom of the display.',
    parameters: [],
    returns: 'A new Image with the same dimensions. Each row keeps its left-to-right order.',
    example: `${grid}

const result = await grid.flip().toRaw()
console.log(...result.data)`,
    expected: 'Prints `4 5 6 1 2 3`. The second row now appears first.',
    pitfall:
      'For a mirrored selfie, use `flop()`. To turn an image upside down and reverse both axes, use `rotate(180)`.',
    memory:
      'The last input row must become the first output row. Budget temporary storage for the pixels at this step. In Node.js that storage uses memory by default.',
    related: ['flop', 'rotate', 'from-raw'],
    source: 'src/orient.ts',
    runtime: 'Node.js',
  },
  {
    id: 'flop',
    name: 'flop',
    signature: 'flop(): Image',
    summary:
      'Mirror an image from left to right. Use this to make text readable in a mirrored selfie or to reverse a horizontal scan.',
    parameters: [],
    returns: 'A new Image with the same dimensions. The top row stays at the top.',
    example: `${grid}

const result = await grid.flop().toRaw()
console.log(...result.data)`,
    expected: 'Prints `3 2 1 6 5 4`. Each row runs in reverse order.',
    pitfall:
      'If the camera already marked the photo as mirrored in EXIF, try `autoOrient()` first. An extra `flop()` would mirror the corrected photo again.',
    memory:
      'Each block of rows can be mirrored as it arrives. This step needs no full-image store. The example collects all result pixels with `toRaw()`.',
    related: ['flip', 'auto-orient', 'rotate'],
    source: 'src/orient.ts',
    runtime: 'Node.js',
  },
  {
    id: 'smart-crop',
    name: 'smartCrop',
    signature:
      'smartCrop(image: Image, options: SmartCropOptions): Promise<{ region: CropOptions; image: Image }>',
    summary:
      'Make an avatar or banner when you know the output size but need help choosing the crop. Import this helper from `purejsimage/smart-crop`. It accounts for EXIF orientation before choosing what to keep.',
    parameters: [
      original,
      {
        name: 'options.width',
        type: 'number',
        description:
          'Required output width in pixels. Use a positive safe integer within the image limits.',
      },
      {
        name: 'options.height',
        type: 'number',
        description:
          'Required output height in pixels. Use a positive safe integer. The two dimensions set the crop aspect ratio.',
      },
      {
        name: 'options.position',
        type: "ResizePosition | 'attention'",
        default: "'attention'",
        description:
          'Attention favors local contrast and color in an upright preview. Skip that search with `center`, a compass direction such as `northwest`, or a focal point such as `{ x: 0.8, y: 0.5 }`. Both coordinates run from 0 to 1 from the top left of the upright image.',
      },
      signal,
    ],
    returns:
      'A promise for the crop rectangle in the original stored pixels and a new upright Image resized to the exact output dimensions. Save `region` if you need to reuse that selection on the original.',
    example: `import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { smartCrop } from 'purejsimage/smart-crop'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
const { image, region } = await smartCrop(photo, { width: 160, height: 160 })
console.log(region)
await image.jpeg().toFile('avatar.jpg')`,
    expected:
      'With the sample JPEG, 0.25.0 selects `{ x: 188, y: 0, width: 864, height: 864 }` and writes a 160 × 160 `avatar.jpg`.',
    pitfall:
      'Attention can favor a textured background over a face. If you know the subject position, pass a focal point. Calling `autoOrient()` or `resize()` before this helper raises `UNSUPPORTED_OPERATION`.',
    memory:
      'The attention preview is at most 128 × 128 pixels. Planning can read the source once and encoding reads it again. Keep the input available until both finish.',
    related: ['crop', 'resize', 'trim-transparent'],
    source: 'src/smart-crop.ts',
    runtime: 'Node.js',
    guide: { href: '/resize-image-nodejs/#crop', label: 'Choose a focal point for an avatar' },
  },
  {
    id: 'trim-transparent',
    name: 'trimTransparent',
    signature:
      'trimTransparent(image: Image, options?: TrimOptions): Promise<{ region: CropOptions; empty: boolean; image: Image }>',
    summary:
      'Remove transparent margins around a logo or sprite. Import this helper from `purejsimage/smart-crop`. It finds the smallest rectangle containing all visible pixels.',
    parameters: [
      original,
      {
        name: 'options.threshold',
        type: 'number',
        default: '0',
        description:
          'An integer from 0 to 255. A pixel counts only when its 8-bit alpha is strictly greater than the threshold. Increase it to ignore faint edge pixels. At 255 the result is always empty.',
      },
      signal,
    ],
    returns:
      'A promise for an upright cropped Image, the source rectangle in stored pixels and an `empty` flag. When no pixel qualifies, `empty` is true and the rectangle is the top-left 1 × 1 pixel.',
    example: `import { createImageLibrary } from 'purejsimage'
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
}`,
    expected: 'Prints `2 1`. Set `threshold: 64` to ignore the second pixel and get `1 1`.',
    pitfall:
      'Opaque white borders count as visible. The threshold only selects the rectangle. Pixels inside it keep their original alpha, including transparent holes.',
    memory:
      'The scan tracks four edges as rows arrive. Encoding the crop reads the source again. A known opaque source needs no scan at the default threshold.',
    related: ['crop', 'smart-crop', 'from-raw'],
    source: 'src/smart-crop.ts',
    runtime: 'Node.js',
  },
  {
    id: 'window',
    name: 'window',
    signature: 'window(options: WindowOptions): Image',
    summary:
      'Show detail in a narrow range of grayscale samples. Map a chosen interval to black through white, even when the original samples use more than 8 bits.',
    parameters: [
      {
        name: 'options.center',
        type: 'number',
        description: 'Finite midpoint in the source sample units. It maps to mid-gray.',
      },
      {
        name: 'options.width',
        type: 'number',
        description:
          'Finite positive span in the same units. Values at or below `center - width / 2` become black. Values at or above `center + width / 2` become white.',
      },
    ],
    returns:
      'A new Image with one `gray8` channel and unchanged dimensions. Keep the original Image for measurements or another display range.',
    example: `import { createImageLibrary } from 'purejsimage'

const images = createImageLibrary([])
const samples = Uint16Array.of(1000, 1500, 2000, 2500, 3000)
const image = images.fromRaw(samples, { width: 5, height: 1, format: 'gray16' })
const preview = await image.window({ center: 2000, width: 1000 }).toRaw()
console.log(preview.format, ...preview.data)`,
    expected: 'Prints `gray8 0 0 128 255 255`. The display range runs from 1500 to 2500.',
    pitfall:
      'Use one window on a grayscale source before resizing, turning the image or applying a lookup table. RGB input or a second window raises `UNSUPPORTED_OPERATION` during output.',
    memory:
      'The conversion produces one byte per pixel in blocks of rows. Collecting the whole preview with `toRaw()` takes an additional `width × height` bytes.',
    related: ['convert-pixel-format', 'lut', 'to-raw'],
    source: 'src/executor.ts',
    runtime: 'Node.js',
  },
  {
    id: 'convert-pixel-format',
    name: 'convertPixelFormat',
    signature: 'convertPixelFormat(options: ConvertPixelFormatOptions): Image',
    summary:
      'Change channel count or sample depth before reading pixels or encoding. For example, flatten transparent RGBA pixels onto white or scale 16-bit samples down to 8 bits.',
    parameters: [
      {
        name: 'options.format',
        type: 'ConvertiblePixelFormat',
        description:
          'Choose `gray8`, `gray16`, `rgb8`, `rgb16`, `rgba8` or `rgba16` for output. This method can read those formats plus `grayf32`, `rgbf32` and `rgbaf32`. Float output is unsupported in 0.25.0.',
      },
      {
        name: 'options.range',
        type: 'PixelConversionRange',
        description:
          'Required for float input only. Pass finite increasing endpoints like `{ minimum: 0, maximum: 1 }`. Values outside this interval clip to the output range. Omit it for integers, which use the source bit depth.',
      },
      {
        name: 'options.alpha',
        type: 'number',
        description:
          'Required when adding alpha. Use a number from 0 (transparent) to 1 (opaque). Omit it when keeping an existing alpha channel.',
      },
      {
        name: 'options.alphaRemoval',
        type: 'AlphaRemoval',
        description:
          'Required when removing alpha. Use `{ mode: "background", background: "#ffffff" }` to blend with a six-digit hex color or `{ mode: "discard" }` to keep the stored RGB values.',
      },
    ],
    returns:
      'A new Image with the requested pixel format and unchanged dimensions. Use `toRaw()` without a format to read the converted samples.',
    example: `import { createImageLibrary } from 'purejsimage'

const images = createImageLibrary([])
const rgba = Uint8Array.of(255, 0, 0, 128, 0, 0, 255, 0)
const image = images.fromRaw(rgba, { width: 2, height: 1, format: 'rgba8' })
const pixels = await image.convertPixelFormat({
  format: 'rgb8',
  alphaRemoval: { mode: 'background', background: '#ffffff' },
}).toRaw()
console.log(pixels.format, ...pixels.data)`,
    expected:
      'Prints `rgb8 255 127 127 255 255 255`. The half-transparent red becomes pink and the transparent blue becomes white.',
    pitfall:
      'Discarding alpha can reveal colors hidden in transparent pixels. Use straight alpha for conversion. To turn RGB into a gray channel, call `grayscale()` instead.',
    memory:
      'Conversion allocates one output block at a time. A packed `rgb8` result takes three bytes per pixel, compared with eight for `rgba16`. `toRaw()` collects the full result.',
    related: ['window', 'grayscale', 'to-raw', 'from-raw'],
    source: 'src/convert.ts',
    runtime: 'Node.js',
    guide: {
      href: '/blog/transparent-png-to-jpeg/#black',
      label: 'Choose a background for transparent pixels',
    },
  },
]

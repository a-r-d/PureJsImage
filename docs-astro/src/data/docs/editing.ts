import type { Method } from './types.ts'

const development = { runtime: 'Node.js', unreleased: true } as const
const imageMethod = { ...development, source: 'src/image-core.ts' }
const statsMethod = { ...development, source: 'src/statistics.ts' }
const beforeEncoding = {
  name: 'image',
  type: 'Image',
  description:
    'Use a still image before encoding, keepExif or keepIcc. Supply full-range gray8, rgb8 or straight rgba8 pixels.',
}
const canvas = `import { createImageLibrary } from 'purejsimage'
const images = createImageLibrary([])`
const photo = `import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')`

export const editing: readonly Method[] = [
  {
    ...imageMethod,
    id: 'create',
    name: 'create',
    signature: 'images.create(options: CreateImageOptions): Image',
    summary: 'Start a solid or transparent canvas for a badge, caption or watermark.',
    parameters: [
      {
        name: 'width, height',
        type: 'number',
        description:
          'Positive integer dimensions in pixels. Use limits to cap dimensions and decoded bytes.',
      },
      {
        name: 'background',
        type: 'Background',
        default: 'transparent',
        description:
          'Use #RRGGBB or #RRGGBBAA. For CSS names, pass cssColor(name) from purejsimage/drawing.',
      },
    ],
    returns: 'An Image with straight RGBA8 pixels, ready to edit.',
    example: `import { createImageLibrary } from 'purejsimage'
import { pngCodec } from 'purejsimage/codecs/png'
import { rectangle } from 'purejsimage/drawing'

const images = createImageLibrary([pngCodec])
const badge = images.create({ width: 160, height: 80, background: '#173160' })
  .composite(rectangle({ x: 8, y: 8, width: 144, height: 64 }, 'white', 2))
await badge.png().toFile('badge.png')`,
    expected: 'badge.png is a 160 × 80 navy rectangle with a thin white outline.',
    pitfall:
      'Register the output codec even when there is no input file. For raw output alone, createImageLibrary([]) is enough.',
    memory:
      'The source repeats a single pixel in bands up to 64 KiB or one wider row. Calling toRaw collects the full result.',
    related: ['layers', 'linear-gradient', 'to-file'],
  },
  {
    ...imageMethod,
    id: 'filter',
    name: 'filter',
    signature: 'image.filter(filter: ImageFilter): Image',
    summary:
      'Apply a reusable filter from purejsimage/filters to a still or to each selected 8-bit animation frame.',
    parameters: [
      {
        name: 'filter',
        type: 'ImageFilter',
        description:
          'Use adjust, tint, vibrance, threshold, recomb, sepia, invertLightness, invertValue, recolor, colorToAlpha, median, convolve, dilate, erode, orderedDither, grain or noise. Pass the result of calling the helper.',
      },
    ],
    returns: 'A new Image. Each render gets its own working buffers.',
    example: `import { adjust, median } from 'purejsimage/filters'
${photo}
await photo.autoOrient()
  .resize({ width: 320, kernel: 'mitchell', withoutEnlargement: 'clamp' })
  .filter(median(3))
  .filter(adjust({ gamma: 1.1, contrast: 0.15 }))
  .jpeg({ quality: 85 }).toFile('clean.jpg')`,
    expected:
      'clean.jpg is at most 320 pixels wide. A 3 × 3 median filter removes isolated specks before the contrast adjustment.',
    pitfall:
      'Use full-range 8-bit gray, RGB or straight RGBA. Tint, vibrance and recolor require color. On an RGB still, call ensureAlpha before changing opacity or using colorToAlpha. A 3 × 3 recomb matrix preserves alpha. Both 4 × 4 and 4 × 5 matrices require RGBA and can change alpha. A fifth column adds offsets in units of 255.',
    memory:
      'Point filters need only rows and small lookup tables. Passing raw pixels to recolor also copies the paint image once. Neighborhood filters keep a window of rows. Resize first when the radius should be in output pixels.',
    related: ['adjust', 'stats', 'ensure-alpha', 'resize'],
  },
  {
    ...development,
    source: 'src/filters.ts',
    id: 'adjust',
    name: 'adjust',
    signature: 'adjust(options: AdjustmentOptions): ImageFilter',
    summary: 'Combine color adjustments into one pass using purejsimage/filters.',
    parameters: [
      {
        name: 'gain, offset',
        type: 'number | [number, number, number]',
        description:
          'Multiply, then add in byte units. Pass one value for all colors or separate RGB values.',
      },
      {
        name: 'gamma',
        type: 'number',
        default: '1',
        description: 'A positive number. Values above 1 lighten midtones.',
      },
      {
        name: 'contrast',
        type: 'number',
        default: '0',
        description: 'Choose from -1 to 1. Zero leaves contrast unchanged.',
      },
      {
        name: 'invert, posterize',
        type: 'boolean, number',
        description: 'Invert before rounding each color to the nearest of 2 to 256 levels.',
      },
      {
        name: 'opacity',
        type: "number | 'opaque'",
        description: 'On RGBA, multiply alpha by 0 to 1 or set every pixel to opaque.',
      },
    ],
    returns: 'A filter for image.filter(). Operations run in the order shown above.',
    example: `import { adjust } from 'purejsimage/filters'
${canvas}
const swatch = images.create({ width: 1, height: 1, background: '#336699' })
const result = await swatch.filter(adjust({ invert: true, opacity: 0.5 })).toRaw()
console.log([...result.data])`,
    expected: 'The console shows [204, 153, 102, 127].',
    pitfall:
      'Jimp 1.7 posterize rounds down. Use a custom lookup table if existing output must match its levels exactly.',
    memory: 'Each active curve uses a 256-entry lookup table shared by all rows.',
    related: ['filter', 'lut', 'normalize'],
  },
  {
    ...imageMethod,
    id: 'warp',
    name: 'warp',
    signature: 'image.warp(transform: ImageWarp): Image',
    summary:
      'Apply an affine transform, rotate inside a fixed canvas, distort a still image or extend its borders.',
    parameters: [
      {
        name: 'transform',
        type: 'ImageWarp',
        description:
          'Import affine, rotateFixed, skew, fisheye, displace, extend or border from purejsimage/geometry. For affine, [a,b,c,d] maps (x,y) to (a*x+b*y+dx, c*x+d*y+dy). Pixel centers start at (0,0).',
      },
    ],
    returns:
      'A new Image. rotateFixed measures clockwise degrees and clips to the current canvas. extend and border enlarge the canvas.',
    example: `import { affine } from 'purejsimage/geometry'
${canvas}
const mask = images.fromRaw(Uint8Array.of(10, 20, 30), { width: 3, height: 1, format: 'gray8' })
const move = affine([1, 0, 0, 1], { dx: 1, interpolation: 'nearest' })
console.log([...(await mask.warp(move).toRaw()).data])`,
    expected: 'The console shows [0, 10, 20]. The rightmost sample falls outside the canvas.',
    pitfall:
      'Use nearest for labels. Bilinear is the default. Uncovered areas are black on gray and RGB. Call ensureAlpha first to retain transparency.',
    memory:
      'Forward warps can stream up to 256 rows and 8 MiB. Other mappings need tiled storage with a 64 MiB default memory cap. Set maxMemoryBytes on the transform. Temporary files require explicit opt-in.',
    related: ['rotate', 'ensure-alpha', 'trim'],
  },
  {
    ...development,
    source: 'src/smart-crop.ts',
    id: 'trim',
    name: 'trim',
    signature:
      'trim(image: Image, options?: BackgroundTrimOptions): Promise<{ image: Image; region: CropOptions; empty: boolean }>',
    summary: 'Find and crop away a uniform border after applying earlier edits.',
    parameters: [
      beforeEncoding,
      {
        name: 'background',
        type: 'Background',
        default: 'top left pixel',
        description: 'Compare alpha and premultiplied colors against this background.',
      },
      {
        name: 'threshold',
        type: 'number',
        default: '0',
        description:
          'Allow a difference of up to this many byte levels per channel, from 0 to 255.',
      },
      {
        name: 'padding, preserve',
        type: 'number, string[]',
        description:
          'Keep extra pixels around the content or preserve entire edges. Choose top, bottom, left or right.',
      },
    ],
    returns:
      'The measured region and an Image cropped in the current pixel coordinates. If every pixel matches, empty is true and the image stays the same size.',
    example: `import { trim } from 'purejsimage/smart-crop'
import { border } from 'purejsimage/geometry'
${canvas}
const card = images.create({ width: 8, height: 6, background: '#ff0000' })
const result = await trim(card.warp(border(2, '#ffffff')), { preserve: ['left'] })
console.log(result.region.width, result.region.height)`,
    expected: 'The console shows 10 6. Two white columns remain on the left.',
    pitfall:
      'Call autoOrient first if edge names refer to the upright image. Use trimTransparent for an alpha-only test.',
    memory:
      'Measurement scans rows once. Rendering replays the source, so keep it available and unchanged.',
    related: ['trim-transparent', 'smart-crop', 'warp'],
  },
  {
    ...statsMethod,
    id: 'stats',
    name: 'stats',
    signature: 'stats(image: Image, options?: PaletteOptions): Promise<ImageStatistics>',
    summary:
      'Measure the current pixels once with purejsimage/statistics. Use the same report for histograms, dominant colors and an automatic threshold.',
    parameters: [
      beforeEncoding,
      {
        name: 'colors',
        type: 'number',
        default: '8',
        description:
          'Choose a maximum of 1 to 256 palette entries. Fully transparent pixels do not contribute to the palette.',
      },
      { name: 'signal', type: 'AbortSignal', description: 'Cancel the measurement.' },
    ],
    returns:
      'Dimensions, channel and luma histograms, min, max, mean, sample standard deviation, entropy, sharpness, opacity, Otsu threshold, dominant color and palette.',
    example: `import { stats } from 'purejsimage/statistics'
${photo}
const report = await stats(photo.resize({ width: 128 }), { colors: 4 })
console.log(report.width, report.luma.histogram.length, report.palette.length)`,
    expected: 'The console shows 128, 256 histogram bins and up to four colors.',
    pitfall:
      'The histogram includes hidden RGB values. Palette entries average colors in four-bit RGB buckets. Use histogram, palette, dominantColor or otsuThreshold directly when you only need one result. For an alpha-weighted RGB mean, use averageColor. Pass ignoreBlack or ignoreWhite to dominantColor to skip dark or light backgrounds when other colors are present.',
    memory:
      'The statistics pass keeps fixed tables and three luma rows. The RGB palette table takes 128 KiB.',
    related: ['normalize', 'otsu', 'filter'],
  },
  {
    ...statsMethod,
    id: 'normalize',
    name: 'normalize',
    signature: 'normalize(image: Image, options?: NormalizeOptions): Promise<Image>',
    summary: 'Stretch a flat photo between two percentiles with purejsimage/statistics.',
    parameters: [
      beforeEncoding,
      {
        name: 'lower, upper',
        type: 'number',
        default: '0, 100',
        description:
          'Percentiles from 0 to 100. Keep lower below upper. Use 1 and 99 to reduce the effect of outliers.',
      },
      {
        name: 'mode',
        type: "'channels' | 'luma'",
        default: 'channels',
        description: 'Adjust colors separately or use the luma range for all three.',
      },
    ],
    returns: 'A new Image. Constant channels and alpha keep their original values.',
    example: `import { normalize } from 'purejsimage/statistics'
${canvas}
const gray = images.fromRaw(Uint8Array.of(40, 80, 120), { width: 3, height: 1, format: 'gray8' })
const stretched = await normalize(gray)
console.log([...(await stretched.toRaw()).data])`,
    expected: 'The endpoints become black and white. The middle pixel becomes 128.',
    pitfall:
      'Channel mode can shift the color balance. Use luma mode to keep the channels together.',
    memory:
      'Reads the image once to measure it and again to render. Keep the source unchanged between passes.',
    related: ['stats', 'adjust', 'otsu'],
  },
  {
    ...statsMethod,
    id: 'otsu',
    name: 'otsu',
    signature: 'otsu(image: Image, options?: AbortOptions): Promise<Image>',
    summary:
      'Choose a threshold from the brightness histogram and apply it with purejsimage/statistics.',
    parameters: [
      beforeEncoding,
      {
        name: 'signal',
        type: 'AbortSignal',
        description: 'Cancel the measurement. Supply a signal again to cancel the final render.',
      },
    ],
    returns:
      'An Image with black and white color values. To get only the cutoff, call otsuThreshold(image).',
    example: `import { otsu } from 'purejsimage/statistics'
${canvas}
const gray = images.fromRaw(Uint8Array.of(10, 10, 200), { width: 3, height: 1, format: 'gray8' })
const mask = await otsu(gray)
console.log([...(await mask.toRaw()).data])`,
    expected: 'The console shows [0, 0, 255].',
    pitfall:
      'A constant image uses 128. To reuse a previous stats report, call image.filter(threshold(report.otsuThreshold)) with threshold from purejsimage/filters.',
    memory:
      'The first pass counts luma values. Rendering repeats the source and earlier operations.',
    related: ['stats', 'filter', 'grayscale'],
  },
  {
    ...imageMethod,
    id: 'to-8-bit',
    name: 'to8Bit',
    signature: 'image.to8Bit(): Image',
    summary:
      'Map a still image to 8-bit display values for filters, masks and alpha edits. Keep the original image for native-depth output.',
    parameters: [],
    returns:
      'An Image with gray8, rgb8 or straight rgba8 pixels. Full-range byte samples pass through unchanged.',
    example: `${canvas}
const original = images.fromRaw(Uint16Array.of(0, 32896, 65535), {
  width: 3, height: 1, format: 'gray16',
})
const preview = original.to8Bit()
console.log([...(await preview.toRaw()).data], (await original.toRaw()).format)`,
    expected: 'The console shows [0, 128, 255] and gray16.',
    pitfall:
      'This step can lose precision. It uses decoder display ranges when available, otherwise the integer sample range or 0 to 1 for floats. CIE Y and XYZ use their display mapping. Use window for a custom grayscale range or convertPixelFormat for a custom float range. Planar samples and premultiplied conversion are unsupported.',
    memory:
      'Conversion works in bands of up to 64 KiB of output or one row if wider. Decoding and collecting the result have their own memory costs.',
    related: ['ensure-alpha', 'convert-pixel-format', 'filter'],
  },
  {
    ...imageMethod,
    id: 'ensure-alpha',
    name: 'ensureAlpha',
    signature: 'image.ensureAlpha(alpha?: number): Image',
    summary: 'Add coverage to a gray or RGB still. Existing alpha stays unchanged.',
    parameters: [
      {
        name: 'alpha',
        type: 'number',
        default: '1',
        description:
          'Use 0 for transparent or 1 for opaque. Values in between are rounded to the nearest byte.',
      },
    ],
    returns: 'An Image with straight RGBA8 pixels.',
    example: `${canvas}
const gray = images.fromRaw(Uint8Array.of(70), { width: 1, height: 1, format: 'gray8' })
console.log([...(await gray.ensureAlpha(0.5).toRaw()).data])`,
    expected: 'The console shows [70, 70, 70, 128].',
    pitfall:
      'To change existing coverage use the opacity filter. For higher-depth input call to8Bit first to opt into display values.',
    memory: 'The conversion uses rows and skips already compatible RGBA8 input.',
    related: ['remove-alpha', 'flatten', 'extract-channel'],
  },
  {
    ...imageMethod,
    id: 'remove-alpha',
    name: 'removeAlpha',
    signature: 'image.removeAlpha(): Image',
    summary: 'Discard transparency and retain the underlying colors of an 8-bit still.',
    parameters: [],
    returns: 'An RGB8 Image.',
    example: `${canvas}
const icon = images.create({ width: 1, height: 1, background: '#ff000000' })
console.log([...(await icon.removeAlpha().toRaw()).data])`,
    expected: 'The console shows [255, 0, 0]. The hidden red pixel is visible.',
    pitfall: 'Use flatten to blend translucent edges onto a background before JPEG encoding.',
    memory: 'Converts rows as they pass through the pipeline.',
    related: ['flatten', 'ensure-alpha'],
  },
  {
    ...imageMethod,
    id: 'flatten',
    name: 'flatten',
    signature: `image.flatten(options?: { background?: \`#\${string}\` }): Image`,
    summary: 'Blend transparency into a solid color before saving an opaque image.',
    parameters: [
      {
        name: 'background',
        type: 'string',
        default: '#000000',
        description: 'Supply an opaque six-digit hex color such as #ffffff.',
      },
    ],
    returns: 'An RGB8 Image.',
    example: `${canvas}
const icon = images.create({ width: 1, height: 1, background: '#ff000080' })
console.log([...(await icon.flatten({ background: '#ffffff' }).toRaw()).data])`,
    expected: 'The console shows [255, 127, 127].',
    pitfall:
      'Flattening loses the original alpha values. unflatten(image) from purejsimage/filters only clears pure white pixels.',
    memory: 'Blends and drops alpha in the same row pass.',
    related: ['ensure-alpha', 'remove-alpha', 'jpeg'],
  },
  {
    ...imageMethod,
    id: 'extract-channel',
    name: 'extractChannel',
    signature: 'image.extractChannel(channel: ImageChannel): Image',
    summary: 'Read one color channel or the alpha mask of a still image.',
    parameters: [
      {
        name: 'channel',
        type: "0 | 1 | 2 | 3 | 'red' | 'green' | 'blue' | 'alpha'",
        description: 'Channels start at zero in RGBA order. Gray accepts only the first channel.',
      },
    ],
    returns: 'A single gray8 channel.',
    example: `${canvas}
const icon = images.create({ width: 1, height: 1, background: '#12345680' })
console.log([...(await icon.extractChannel('alpha').toRaw()).data])`,
    expected: 'The console shows [128].',
    pitfall:
      'A missing channel fails at render time. Call ensureAlpha first if an opaque input should produce a white mask.',
    memory:
      'Copies one byte per pixel into a row buffer. Call toRaw only when you need the complete plane.',
    related: ['ensure-alpha', 'to-raw', 'layers'],
  },
  {
    ...development,
    source: 'src/layers.ts',
    id: 'layers',
    name: 'layers',
    signature: 'layers(items: readonly Layer[]): CompositeLayer',
    summary: 'Paint several raw images or shapes in one row pass with purejsimage/rgba.',
    parameters: [
      {
        name: 'items',
        type: 'readonly Layer[]',
        description:
          'Supply each input in paint order. Use left and top or gravity to position it. For a raw image, tile repeats it and operation selects a Porter-Duff operation.',
      },
    ],
    returns:
      'A layer for image.composite(). For encoded image bytes, call image.composite([{ input, left, top }]) directly.',
    example: `import { layers } from 'purejsimage/rgba'
import { rectangle, ellipse } from 'purejsimage/drawing'
${canvas}
const stack = layers([
  { input: rectangle({ x: 0, y: 0, width: 8, height: 8 }, 'navy') },
  { input: ellipse({ x: 1, y: 1, width: 6, height: 6 }, 'white') },
])
const icon = await images.create({ width: 8, height: 8 }).composite(stack).toRaw()
console.log([...icon.data.slice(0, 4)])`,
    expected: 'The top left pixel is navy [0, 0, 128, 255]. A white circle covers the center.',
    pitfall:
      'Porter-Duff operations act on the entire RGBA canvas. For a color blend such as multiply, use blendMode from purejsimage/rgba in the blend option.',
    memory:
      'The pipeline copies raw overlay pixels. The layered renderer works on rows of the base image.',
    related: ['create', 'composite', 'linear-gradient'],
  },
  {
    ...development,
    source: 'src/gradient.ts',
    id: 'linear-gradient',
    name: 'linearGradient',
    signature: 'linearGradient(from: Point, to: Point, stops: readonly GradientStop[]): Gradient',
    summary: 'Fill shapes or text with a gradient from purejsimage/drawing.',
    parameters: [
      {
        name: 'from, to',
        type: 'Point',
        description:
          'Give distinct points with x and y in canvas pixels. For a circular gradient use radialGradient(center, radius, stops).',
      },
      {
        name: 'stops',
        type: 'readonly GradientStop[]',
        description:
          'Supply 2 to 64 stops. Each has a CSS color and an offset from 0 to 1 in ascending order.',
      },
    ],
    returns:
      'A paint for rectangle, ellipse, polygon or path. For text, set gradient and omit color.',
    example: `import { linearGradient, path } from 'purejsimage/drawing'
import { createImageLibrary } from 'purejsimage'
import { pngCodec } from 'purejsimage/codecs/png'

const images = createImageLibrary([pngCodec])
const paint = linearGradient({ x: 0, y: 0 }, { x: 80, y: 0 }, [
  { offset: 0, color: 'navy' }, { offset: 1, color: 'cyan' },
])
await images.create({ width: 80, height: 40 })
  .composite(path('M0 0 H80 L40 40 Z', paint))
  .png().toFile('triangle.png')`,
    expected: 'triangle.png has a downward pointing triangle that changes from navy to cyan.',
    pitfall:
      'Coordinates refer to the canvas. A third argument to path draws a stroke of that width. Use two layers for both a fill and an outline.',
    memory: 'The gradient uses a table of about 4 KiB. Paths buffer one clipped color row.',
    related: ['create', 'layers', 'text'],
  },
  {
    ...development,
    source: 'src/rgba.ts',
    id: 'flood-fill',
    name: 'floodFill',
    signature:
      'floodFill(pixels: RawPixels, x: number, y: number, color: number, options?): RawPixels',
    summary:
      'Replace a connected region of an existing straight RGBA8 bitmap with purejsimage/rgba.',
    parameters: [
      {
        name: 'pixels, x, y',
        type: 'RawPixels, number, number',
        description:
          'Use a writable RGBA8 bitmap and a seed pixel inside it. The top left corner is (0, 0).',
      },
      { name: 'color', type: 'number', description: 'Pack the replacement bytes as 0xRRGGBBAA.' },
      {
        name: 'tolerance',
        type: 'number',
        default: '0',
        description: 'Allow a difference of 0 to 255 from the seed in each channel.',
      },
      {
        name: 'maxWorkingBytes',
        type: 'number',
        default: '16777216',
        description:
          'Cap scratch space in bytes. If the cap is exceeded, the bitmap stays unchanged.',
      },
    ],
    returns:
      'The same bitmap, edited in place. The fill follows horizontal and vertical neighbors.',
    example: `import { floodFill } from 'purejsimage/rgba'
${canvas}
const pixels = await images.create({ width: 2, height: 1 }).toRaw()
floodFill(pixels, 0, 0, 0xff0000ff)
console.log([...pixels.data])`,
    expected: 'Both pixels are opaque red, [255, 0, 0, 255, 255, 0, 0, 255].',
    pitfall:
      'This changes the supplied bitmap. Use fromRaw to start a new encoding pipeline with the edited pixels.',
    memory:
      'The bitmap is already in memory. The fill uses a visited bit per pixel plus a bounded stack of spans.',
    related: ['to-raw', 'from-raw', 'create'],
  },
  {
    ...development,
    source: 'src/placeholder.ts',
    id: 'decode-blur-hash',
    name: 'decodeBlurHash',
    signature:
      'decodeBlurHash(hash: string, width: number, height: number, punch?: number): RawPixels',
    summary: 'Turn a stored BlurHash into a small preview with purejsimage/placeholder.',
    parameters: [
      { name: 'hash', type: 'string', description: 'Pass the complete BlurHash string.' },
      {
        name: 'width, height',
        type: 'number',
        description: 'Choose integer dimensions up to 4,096 per side and 1,048,576 pixels total.',
      },
      {
        name: 'punch',
        type: 'number',
        default: '1',
        description: 'Adjust the strength of color variation.',
      },
    ],
    returns: 'Opaque RGBA8 pixels.',
    example: `import { decodeBlurHash } from 'purejsimage/placeholder'
const preview = decodeBlurHash('LEHV6nWB2yk8pyo0adR*.7kCMdnj', 32, 24)
console.log(preview.width, preview.height, preview.data.length)`,
    expected: 'The console shows 32 24 3072.',
    pitfall:
      'Match the aspect ratio of the final image. A BlurHash contains a low-detail approximation.',
    memory:
      'The preview uses four bytes per output pixel plus cosine tables. Choose small dimensions for thumbnails.',
    related: ['create-placeholder', 'from-raw'],
  },
  {
    ...development,
    source: 'src/streams.ts',
    id: 'stream-source',
    name: 'streamSource',
    signature:
      'streamSource(stream: ReadableStream<Uint8Array>, options?: StreamSourceOptions): Promise<ImageSource>',
    summary:
      'Read a Web byte stream once and reopen the encoded bytes for multiple edits with purejsimage/streams.',
    parameters: [
      {
        name: 'stream',
        type: 'ReadableStream<Uint8Array>',
        description:
          'Supply an unlocked binary stream. For a fetch response call responseSource(response, options). For Node streams import nodeSource from purejsimage/streams/node.',
      },
      {
        name: 'maxInputBytes',
        type: 'number',
        default: '33554432',
        description: 'Limit retained encoded bytes. Set pixel limits separately on images.open.',
      },
      {
        name: 'signal',
        type: 'AbortSignal',
        description:
          'Cancel ingestion and release the reader lock. Pass a signal again when processing the image.',
      },
    ],
    returns: 'A replayable source for images.open once the stream ends.',
    example: `import { streamSource } from 'purejsimage/streams'
const body = new Blob([Uint8Array.of(1, 2, 3)]).stream()
const input = await streamSource(body, { maxInputBytes: 1024 })
console.log(input.size, [...await input.read(1, 2)])`,
    expected: 'The console shows a three-byte source and the two requested bytes [2, 3].',
    pitfall:
      'responseSource also accepts a trusted URL and disables redirects. Check user-supplied URLs against your allowlist before fetching.',
    memory:
      'Reads the entire encoded input in pages up to 64 KiB. For larger files, open a local path or use a range source.',
    related: ['web-sink', 'open', 'node-sink'],
  },
  {
    ...development,
    source: 'src/streams.ts',
    id: 'web-sink',
    name: 'webSink',
    signature: 'webSink(stream: WritableStream<Uint8Array>, options?: AbortOptions): ImageSink',
    summary: 'Send an encoded image to a Web writable stream with purejsimage/streams.',
    parameters: [
      {
        name: 'stream',
        type: 'WritableStream<Uint8Array>',
        description: 'Pass a writable stream without an existing writer.',
      },
      {
        name: 'signal',
        type: 'AbortSignal',
        description:
          'When using image.toSink, you can pass the signal there. For direct writes pass it to webSink.',
      },
    ],
    returns: 'A sink that takes ownership of the writer and releases its lock on close or abort.',
    example: `import { webSink } from 'purejsimage/streams'
${photo}
let bytes = 0
const output = new WritableStream({ write(chunk) { bytes += chunk.length } })
const info = await photo.resize({ width: 160 }).jpeg()
  .toSink(webSink(output), { resolveWithObject: true })
console.log(bytes > 0, bytes === info.size, output.locked)`,
    expected:
      'The console shows true true false. All encoded bytes arrived and the lock was released.',
    pitfall:
      'Consume the readable side of a TransformStream concurrently. Backpressure can otherwise block the first write.',
    memory:
      'Waits for the destination and copies each chunk so queued data survives encoder buffer reuse. Downstream queues can still grow.',
    related: ['stream-source', 'node-sink', 'to-sink'],
  },
  {
    ...development,
    source: 'src/node-streams.ts',
    id: 'node-sink',
    name: 'nodeSink',
    signature: 'nodeSink(stream: Writable, options?: AbortOptions): ImageSink',
    summary: 'Write an image directly to a Node.js writable stream with purejsimage/streams/node.',
    parameters: [
      {
        name: 'stream',
        type: 'Writable',
        description:
          'Pass a file stream or a Node HTTP ServerResponse. For an HTTP response, set Content-Type before calling toSink. The sink ends the writable on success and destroys it on failure.',
      },
      {
        name: 'signal',
        type: 'AbortSignal',
        description:
          'For image.toSink pass the signal there. Pass it to nodeSink when using the adapter directly.',
      },
    ],
    returns: 'An ImageSink. Await toSink to wait for the destination to finish.',
    example: `import { createReadStream, createWriteStream } from 'node:fs'
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { nodeSource, nodeSink } from 'purejsimage/streams/node'

const images = createImageLibrary([jpegCodec])
const input = await nodeSource(createReadStream('photo.jpg'))
const image = await images.open(input)
const output = nodeSink(createWriteStream('small.jpg'))
const info = await image.resize({ width: 120 }).jpeg().toSink(output, { resolveWithObject: true })
console.log(info.width, info.size)`,
    expected: 'small.jpg is 120 pixels wide. The second number is the encoded byte count.',
    pitfall:
      'Use a fresh path. A writable you open yourself can truncate an existing file before the encoder starts. Use image.toFile for a normal file destination.',
    memory:
      'The sink waits for write callbacks. Duplex streams receive owned chunks. nodeSource retains up to 32 MiB by default. A file path avoids that input buffer.',
    related: ['stream-source', 'web-sink', 'to-file'],
  },
  {
    ...development,
    source: 'src/output.ts',
    id: 'to-data-url',
    name: 'toDataURL',
    signature: 'toDataURL(image: Image, options?: AbortOptions): Promise<string>',
    summary: 'Encode a small preview as a data URL with purejsimage/output.',
    parameters: [
      {
        name: 'image',
        type: 'Image',
        description:
          'Choose the output encoder before calling the helper. Its MIME type becomes the data URL prefix.',
      },
      { name: 'signal', type: 'AbortSignal', description: 'Cancel encoding.' },
    ],
    returns: 'A data URL. For only the Base64 text, call toBase64(image) from the same module.',
    example: `import { toDataURL } from 'purejsimage/output'
${photo}
const url = await toDataURL(photo.resize({ width: 32 }).jpeg())
console.log(url.startsWith('data:image/jpeg;base64,'))`,
    expected: 'The console shows true.',
    pitfall:
      'Use a Blob or byte stream for a large image. A data URL is a string that contains the whole image.',
    memory:
      'Encodes in chunks, then joins the complete Base64 string. The text has roughly four characters for every three source bytes.',
    related: ['web-sink', 'to-blob', 'to-buffer'],
  },
  {
    ...development,
    source: 'src/photo-metadata.ts',
    id: 'write-photo-metadata',
    name: 'writePhotoMetadata',
    signature:
      'writePhotoMetadata(data: Uint8Array, sink: ImageSink, options: PhotoMetadataOptions): Promise<void>',
    summary:
      'Replace or remove XMP and selected EXIF fields on a single JPEG, still PNG or still WebP without re-encoding pixels.',
    parameters: [
      {
        name: 'data, sink',
        type: 'Uint8Array, ImageSink',
        description:
          'Keep the encoded input available until the promise settles. The helper closes the sink on success and aborts it on failure.',
      },
      {
        name: 'xmp',
        type: 'string | null',
        description:
          'Use a complete UTF-8 packet that fits one standard JPEG APP1 segment. Pass null to remove it. Omit it to keep the existing packet.',
      },
      {
        name: 'exif',
        type: 'JpegTags | null',
        description:
          'Replace the whole directory with printable ASCII artist, description, copyright, software and orientation 1 to 8. Pass null to remove EXIF. Omit the option to preserve it.',
      },
      { name: 'signal', type: 'AbortSignal', description: 'Cancel the write.' },
    ],
    returns:
      'Resolves when the sink closes. Read the packet with readXmp(data) from the same module.',
    example: `import { Uint8ArraySink } from 'purejsimage'
import { readXmp, writePhotoMetadata } from 'purejsimage/photo-metadata'
${photo}
const encoded = await photo.resize({ width: 160 }).jpeg().toBuffer()
const sink = new Uint8ArraySink()
await writePhotoMetadata(encoded, sink, { exif: { artist: 'Studio' }, xmp: null })
console.log(await readXmp(sink.toUint8Array()))`,
    expected: 'The console shows undefined because the output has no XMP packet.',
    pitfall:
      'Replacing EXIF discards omitted fields. Metadata can include personal data. Removing these two segments does not remove every possible metadata field.',
    memory:
      'Copies encoded ranges to the sink. This example collects the output. To set JPEG tags during encoding, use jpegMetadataSink from purejsimage/jpeg-metadata.',
    related: ['read-xmp', 'keep-exif', 'node-sink'],
  },
  {
    ...development,
    source: 'src/photo-metadata.ts',
    id: 'read-xmp',
    name: 'readXmp',
    signature: 'readXmp(data: Uint8Array, options?: AbortOptions): Promise<string | undefined>',
    summary:
      'Read a standard XMP packet from a single JPEG, still PNG or still WebP with purejsimage/photo-metadata.',
    parameters: [
      {
        name: 'data',
        type: 'Uint8Array',
        description:
          'Pass the encoded file. The helper returns raw UTF-8 text and does not parse the XML.',
      },
      { name: 'signal', type: 'AbortSignal', description: 'Cancel the read.' },
    ],
    returns: 'A string, or undefined if the packet is absent.',
    example: `import { readFile } from 'node:fs/promises'
import { readXmp } from 'purejsimage/photo-metadata'
const packet = await readXmp(await readFile('photo.jpg'))
console.log(packet === undefined ? 'No XMP' : 'XMP present')`,
    expected:
      'The console reports whether the sample carries XMP without printing any personal information.',
    pitfall:
      'Multiple packets and extended JPEG XMP are unsupported. Compressed PNG text needs DecompressionStream.',
    memory:
      'The input file stays in memory. The packet must fit one JPEG APP1 segment. Compressed PNG text input is capped at 128 KiB.',
    related: ['write-photo-metadata', 'keep-photo-credits'],
  },
]

// Keep additions to published methods out of the pinned npm reference.
export const developmentNotes: Readonly<Record<string, string>> = {
  open: 'For GIF, APNG, WebP and supported HEIC sequences, use `{ animated: true, frameRange: { start: 2, count: 4 }, delayMs: 100 }` to edit frames 2 through 5. Indices start at zero. Omit `count` to continue to the end. Omit `delayMs` to preserve timing, or pass an integer from 0 to 655350 or an array with one integer per selected frame. GIF rounds to 10 ms. An explicit range or delay counts a still PNG or HEIC as one frame. Source limits include skipped frames. For HEIC, register `experimentalHeicCodec` from `purejsimage/codecs/experimental/heic`. Use `frame: 0` for the first visible frame, which may differ from the cover photo. Use `resolutionLevel: 1` for a linked thumbnail of a photo or a linked thumbnail track with `frame` or `animated: true`. Hidden references and expanded playback count toward `maxFrames` and `maxAnimationPixels`. A dependent frame can also hit the pixel limit during a seek. Compatible 8-bit filters, text and overlays run per frame. Use a still for warps, LUTs, pixel format conversion and metadata preservation.',
  resize:
    'Additional kernels are `cubic` (also `bicubic`), `mitchell` and `lanczos2`. Lanczos3 remains the default. For cover or fill, `withoutEnlargement: true` keeps the requested output box. Use `withoutEnlargement: "clamp"` to cap each dimension at the source size. Contain can still pad the image. Use `withoutReduction: true` to avoid shrinking content. Cover can crop it. The browser worker accepts these settings.',
  'smart-crop':
    'Use `position: "entropy"` to choose a region with varied brightness. The search runs on an upright preview up to 128 pixels per side. Ties favor the center.',
  composite:
    'Pass an array of 1 to 64 overlays in paint order, for example `image.composite([{ input: logo, left: 0, top: 0 }])`. Use `blend: blendMode("multiply")` from purejsimage/rgba for a color blend. For raw images and drawing layers, `layers` can combine several operations in one pass. Animation renders can cache up to 8 MiB of small clipped encoded overlays, capped by maxDecodedBytes.',
  text: 'Use `loadBitmapFont` from purejsimage/text for a text BMFont descriptor and decoded pages. Use `fontStack([primary, fallback])` to try up to 16 loaded fonts per code point. The first font sets the baseline and line spacing. Set letterSpacing in pixels. For gradient text, omit color and pass a gradient from purejsimage/drawing. Stroke uses width and color. Shadow uses dx, dy and color.',
  'rasterize-svg':
    'Pass one of `width`, `height` or `scale` to choose the output size. Supply `fontStack([primary, fallback])` from purejsimage/text as `font` for labels. Use local styles and references, symbols, gradients, dashed strokes, clips, masks and group opacity. Filters support blur, offset and drop shadow. Scripts and external resources remain unsupported. Group effects, masks and filters can use up to 64 MiB of extra RGBA layers combined. They also count toward `maxDecodedBytes`.',
  avif: "Use `image.avif({ lossless: 'rgb' })` to preserve exact 8-bit RGB and alpha, including colors under transparent pixels. This mode stores 4:4:4 color. Omit `quality`, `effort`, `alpha` and `background`. Color and alpha use 64-row bands with four preceding rows. The encoder checks the padded image size and keeps the compressed data until it writes the file.",
  'to-buffer':
    'Use `const { data, info } = await image.toBuffer({ resolveWithObject: true })` for encoded bytes, width, height, channels, format, MIME type and size in bytes. This reads the encoded header. Calling toBuffer without options still returns only the bytes.',
  'to-file':
    'Use `toFile("thumb.png", { inferFormat: true })` to select a registered encoder by extension. An explicit encoder wins. Without inferFormat the extension has no effect. Use a fresh destination. Node file inputs cannot overwrite the same file through toFile. Pass `resolveWithObject: true` for the same output details as toSink.',
  'to-sink':
    'Use `resolveWithObject: true` to get planned width, height, format, mimeType and the number of bytes sent to the sink. A sink that edits metadata can change the final size. The default return value is still undefined. Pass a signal to cancel blocked nodeSink or webSink writes.',
}

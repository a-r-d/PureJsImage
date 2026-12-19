import type { Method } from './types.ts'

export const encoders: readonly Method[] = [
  {
    id: 'jpeg',
    name: 'jpeg',
    signature: 'jpeg(options?: JpegEncodeOptions): Image',
    summary:
      'Save a photo as a JPEG. For a thumbnail, orient and resize the photo first. If you need to rotate a JPEG without another round of compression, use `preserveCoefficients`.',
    parameters: [
      {
        name: 'options.quality',
        type: 'number',
        default: '80',
        description:
          'Integer from 1 to 100. Higher values preserve more detail and usually cost more bytes. Even 100 can change pixels.',
      },
      {
        name: 'options.background',
        type: 'Background',
        default: "'#ffffff'",
        description:
          'Color behind transparent pixels. Use `#RRGGBB` or `#RRGGBBAA`. JPEG uses the RGB part only. The value `transparent` also gives a white background.',
      },
      {
        name: 'options.chromaSubsampling',
        type: "'420' | '422' | '444'",
        default: "'420' unless optimized at quality 95 or higher",
        description:
          'Choose `444` to keep full color detail around text and sharp edges. `422` halves horizontal color resolution. `420` halves it in both directions. Optimized JPEG defaults to `444` at quality 95 and above.',
      },
      {
        name: 'options.optimize',
        type: 'boolean',
        default: 'false',
        description:
          'Spend more time looking for a smaller file. This changes how the encoder rounds coefficients, so compare the resulting image as well as its size.',
      },
      {
        name: 'options.progressive',
        type: 'boolean',
        default: 'false',
        description:
          'Write several scans so viewers can show a coarse preview as the file arrives. The default writes a baseline JPEG.',
      },
      {
        name: 'options.restartInterval',
        type: 'number',
        default: '0',
        description:
          'Insert a restart marker every 1 to 65,535 minimum coded units (MCUs). A decoder can resume at a marker. Zero disables markers.',
      },
      {
        name: 'options.preserveCoefficients',
        type: 'boolean',
        default: 'false',
        description:
          'Reorder the original quantized JPEG coefficients and write a sequential JPEG. Supports eligible 8-bit Huffman grayscale and YCbCr JPEGs, including progressive input. Use only with orientation, quarter turns, flips and aligned crops. The only other JPEG option allowed is `trimEdges`. To retain EXIF or an ICC profile, call `keepExif()` or `keepIcc()` before encoding.',
      },
      {
        name: 'options.trimEdges',
        type: 'boolean',
        default: 'false',
        description:
          'With `preserveCoefficients: true`, allow the transform to drop a partial block that would move to the top or left edge. This can reduce the output dimensions. Crop origins must still align with the current MCU grid. For 4:2:0 use multiples of 16 on both axes. For 4:2:2 use multiples of 16 horizontally and 8 vertically. A quarter turn swaps these axes.',
      },
    ],
    returns:
      'A new image pipeline. Call `toFile()` to write the JPEG in Node.js or `toUint8Array()` to collect the bytes in either runtime.',
    example: `import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
await photo.autoOrient()
  .resize({ width: 350, withoutEnlargement: true })
  .jpeg({ quality: 82, optimize: true })
  .toFile('thumbnail.jpg')`,
    expected: 'The sample photo produces a 350 × 216 baseline JPEG named `thumbnail.jpg`.',
    pitfall:
      'A fixed quality cannot guarantee an upload size. Use `encodeToSize()` for a byte limit. To keep transparency, choose PNG or WebP.',
    memory:
      'Baseline encoding works in rows. With `optimize`, it samples up to 1 MiB of coefficients. Progressive output and coefficient transforms retain a full image of 16-bit coefficients. A progressive JPEG input also needs coefficient storage while decoding.',
    related: ['auto-orient', 'resize', 'encode-to-size', 'to-file'],
    source: 'src/image-core.ts',
    runtime: 'Node.js',
    guide: {
      href: '/blog/transparent-png-to-jpeg/#white',
      label: 'Put a transparent PNG on white',
    },
  },
  {
    id: 'png',
    name: 'png',
    signature: 'png(options?: PngEncodeOptions): Image',
    summary:
      'Write an 8-bit or 16-bit PNG. Keep the default for exact pixel values, compare lossless filters with `optimize`, or reduce the color count with `quantize`. Open an animation with `animated: true` to write APNG.',
    parameters: [
      {
        name: 'options.compressionLevel',
        type: 'number',
        default: '6',
        description:
          'In Node.js choose an integer from 0 to 9. Zero skips compression and higher levels spend more time compressing. The browser CompressionStream path supports level 6.',
      },
      {
        name: 'options.palette',
        type: 'boolean',
        default: 'true',
        description:
          'For still 8-bit RGB or RGBA with at most 256 distinct colors, use an indexed PNG if it is smaller. This preserves each color and its alpha. Set to `false` to disable indexed output.',
      },
      {
        name: 'options.optimize',
        type: 'boolean',
        default: 'false',
        description:
          'For a still image, compare three lossless filter choices before writing. This takes more time and memory.',
      },
      {
        name: 'options.quantize',
        type: "PngEncodeOptions['quantize']",
        default: 'off',
        description:
          'Pass an object to reduce 8-bit gray, RGB or RGBA data to a palette. An APNG shares one palette across all frames. Omit `optimize` and leave `palette` enabled.',
      },
      {
        name: 'options.quantize.colors',
        type: 'number',
        default: '256',
        description: 'Maximum number of palette entries, an integer from 2 to 256.',
      },
      {
        name: 'options.quantize.dither',
        type: 'number',
        default: '0',
        description:
          'Error diffusion strength from 0 to 1. Increase it to smooth gradients. Keep it at zero for flat colors and crisp edges.',
      },
      {
        name: 'options.quantize.maxWorkingBytes',
        type: 'number',
        default: '67,108,864 (64 MiB)',
        description:
          'Positive integer limit for sample storage and quantizer scratch buffers. It excludes compression and output storage.',
      },
    ],
    returns:
      'A new pipeline for PNG or APNG output. For APNG, the first frame is also the default still image.',
    example: `import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { pngCodec } from 'purejsimage/codecs/png'

const images = createImageLibrary([jpegCodec, pngCodec])
const photo = await images.open('photo.jpg')
const preview = photo.resize({ width: 175 })
await preview.png({ optimize: true }).toFile('full-color.png')
await preview.png({ quantize: { colors: 64, dither: 0.4 } }).toFile('palette.png')`,
    expected:
      'Both files measure 175 × 108 pixels with the sample. `full-color.png` keeps the resized pixels. `palette.png` uses at most 64 colors.',
    pitfall:
      'Quantization can change transparency as well as color. For a logo with translucent edges, check it on light and dark backgrounds or use lossless output.',
    memory:
      'The automatic palette check holds compressed bytes until a 257th color appears or the image ends. Filter comparison can stage up to 16 MiB per candidate. APNG uses an extra canvas to detect changes. Quantization retains every input frame.',
    related: ['gif', 'webp', 'resize', 'to-file'],
    source: 'src/image-core.ts',
    runtime: 'Node.js',
    guide: { href: '/raw-pixels/#rgba-to-png', label: 'Write RGBA pixels to a PNG' },
  },
  {
    id: 'webp',
    name: 'webp',
    signature: 'webp(options?: WebpEncodeOptions): Image',
    summary:
      'Encode a photo as lossy WebP or keep screen text and graphics exact with lossless WebP. To convert an animation, open the input with `animated: true`.',
    parameters: [
      {
        name: 'options.quality',
        type: 'number',
        default: '80',
        description:
          'Integer from 1 to 100 for lossy VP8 output. Higher values generally keep more detail. For exact pixels use `lossless: true`.',
      },
      {
        name: 'options.lossless',
        type: 'boolean',
        default: 'false',
        description:
          'Write VP8L instead of VP8. Omit `nearLossless` to keep the input samples unchanged.',
      },
      {
        name: 'options.effort',
        type: 'number',
        default: '4 for lossless, standard search for lossy',
        description:
          'Integer from 0 to 6. Higher lossless settings try more compression choices. For lossy WebP, 6 enables extra predictor, quantization and filter searches.',
      },
      {
        name: 'options.nearLossless',
        type: 'number',
        default: '100',
        description:
          'Requires `lossless: true`. An integer from 0 to 99 lets the encoder change pixels before VP8L compression. Zero makes the strongest adjustments. At 100 this step is off.',
      },
      {
        name: 'options.lowMemory',
        type: 'boolean',
        default: 'false',
        description:
          'For lossy output, choose encoding settings from the first band of rows. The file size and decoded pixels can differ from the default.',
      },
      {
        name: 'options.loop',
        type: 'number',
        default: 'source play count',
        description:
          'For animated output, total plays including the first, from 0 to 65,535. Zero repeats forever. Use 1 to play once.',
      },
    ],
    returns: 'A new pipeline that writes a still or animated WebP when you request output.',
    example: `import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { webpCodec } from 'purejsimage/codecs/webp'

const images = createImageLibrary([jpegCodec, webpCodec])
const photo = await images.open('photo.jpg')
await photo.resize({ width: 350 })
  .webp({ quality: 80, lowMemory: true })
  .toFile('preview.webp')`,
    expected: 'The sample produces a 350 × 216 lossy WebP file named `preview.webp`.',
    pitfall:
      'Combining `lowMemory` with `lossless` raises an error. For uploads with a hard byte limit, pass a lossy WebP pipeline to `encodeToSize()`.',
    memory:
      'Lossy output normally stores full YUV planes. Low memory mode keeps 144 luma rows and 72 rows per chroma plane. Both retain compressed output and may need a full alpha plane. Lossless encoding keeps a 32-bit frame, up to 4 MiB for matching and the encoded payload. Animation keeps two frames and every compressed frame until it knows the file size.',
    related: ['encode-to-size', 'png', 'gif', 'jpeg'],
    source: 'src/image-core.ts',
    runtime: 'Node.js',
    guide: { href: '/compress-image-before-upload/#webp', label: 'Set a WebP upload limit' },
  },
  {
    id: 'gif',
    name: 'gif',
    signature: 'gif(options?: GifEncodeOptions): Image',
    summary:
      'Save a still GIF or resize all frames of an animation. To keep the animation, pass `animated: true` to `open()`. The encoder writes only the rectangle that changed in each subsequent frame.',
    parameters: [
      {
        name: 'options.dither',
        type: 'number',
        default: '1',
        description:
          'Floyd-Steinberg dithering strength from 0 to 1. This applies when a frame needs more than 256 colors. Use zero for flat graphics and increase it to smooth gradients in photos.',
      },
      {
        name: 'options.loop',
        type: 'number',
        default: 'source repeat count, otherwise 0',
        description:
          'Number of repeats after the first play, from 0 to 65,535. Zero repeats forever. A value of 1 plays twice. Omit it to keep the source animation’s play count.',
      },
    ],
    returns: 'A new pipeline that writes GIF89a output with a palette for each frame.',
    example: `import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { gifCodec } from 'purejsimage/codecs/gif'

const images = createImageLibrary([jpegCodec, gifCodec])
const photo = await images.open('photo.jpg')
await photo.resize({ width: 175 })
  .gif({ dither: 0.6 })
  .toFile('preview.gif')`,
    expected: 'The sample produces a single 175 × 108 GIF frame in `preview.gif`.',
    pitfall:
      'GIF has one transparent palette entry. Alpha values below 128 become transparent and the rest become opaque. Use APNG or WebP for partially transparent edges.',
    memory:
      'The encoder keeps the current input frame and the previous frame to choose a palette and locate changes. Animated decoding also needs a canvas for combining frames.',
    related: ['open', 'resize', 'png', 'webp'],
    source: 'src/image-core.ts',
    runtime: 'Node.js',
  },
  {
    id: 'avif',
    name: 'avif',
    signature: 'avif(options?: AvifEncodeOptions): Image',
    summary:
      'Encode an AVIF still, grid or animation. Color photos default to 8-bit YUV 4:2:0. Transparent pixels get separate alpha unless you specify a solid background.',
    parameters: [
      {
        name: 'options.bitDepth',
        type: '8 | 10 | 12',
        default: '8',
        description: 'Scale 8-bit or 16-bit samples to this precision before encoding.',
      },
      {
        name: 'options.chromaSubsampling',
        type: "'420' | '444'",
        description:
          'Choose 444 for full color resolution in lossy stills. Odd-sized color grids require 444.',
      },
      {
        name: 'options.tileSize',
        type: 'number',
        description:
          'Write a still as a grid. Choose a multiple of 64 from 64 to 2048, such as 512.',
      },
      {
        name: 'options.keyFrameInterval',
        type: 'number',
        default: '1',
        description:
          'Animation frames are independent by default. Set 2 to 65535 to predict intervening frames from a reference frame.',
      },
      {
        name: 'options.loop',
        type: 'number',
        default: 'source play count',
        description: 'Total animation plays from 1 to 65535. Use 0 to repeat forever.',
      },
      {
        name: 'options.quality',
        type: 'number',
        default: '72',
        description:
          'Lossy color quality, an integer from 1 to 100. Higher settings keep more detail. The scale differs from JPEG and WebP.',
      },
      {
        name: 'options.effort',
        type: 'number',
        default: '1',
        description:
          'Choose 1 for fast quantization or 2 to try more color predictors and weigh detail against the number of bytes.',
      },
      {
        name: 'options.lossless',
        type: "boolean | 'rgb'",
        default: 'false',
        description:
          'Use `true` to preserve the converted 4:2:0 planes and alpha. Use `rgb` to preserve RGB and alpha at the chosen bit depth.',
      },
      {
        name: 'options.alpha',
        type: 'number',
        default: 'exact',
        description:
          'For lossy AVIF, set an integer from 1 to 100 to compress alpha with some loss. Omit this option to keep sharp transparency edges.',
      },
      {
        name: 'options.background',
        type: 'Background',
        default: 'keep alpha',
        description:
          'Flatten onto an opaque background such as `#ffffff` or `#ffffffff`. Translucent backgrounds are rejected. Omit this option to preserve transparency.',
      },
    ],
    returns:
      'A new AVIF output pipeline. To check whether the file contains alpha, reopen the encoded bytes and call `metadata()`. Before encoding, metadata describes the input.',
    example: `import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { avifCodec } from 'purejsimage/codecs/avif'

const images = createImageLibrary([jpegCodec, avifCodec])
const photo = await images.open('photo.jpg')
await photo.resize({ width: 96, height: 64, fit: 'cover' })
  .avif({ quality: 72, effort: 1 })
  .toFile('preview.avif')`,
    expected: 'The example crops the photo to fill a 96 × 64 AVIF named `preview.avif`.',
    pitfall:
      'Converting RGB to 4:2:0 reduces color resolution before compression. Even `lossless: true` can change RGB values. For exact 8-bit RGB pixels, use the `rgb` mode.',
    memory:
      'Use a grid for large stills. Lossless 4:2:0 encoding uses up to 72 luma rows. Exact alpha uses up to 68 padded rows. The encoder retains compressed data until it writes the container. Predicting animation frames keeps a reference picture per track.',
    related: ['resize', 'metadata', 'png', 'webp'],
    source: 'src/image-core.ts',
    runtime: 'Node.js',
    guide: { href: '/quality/#avif', label: 'Compare AVIF size and quality on five images' },
  },
  {
    id: 'jpegxl',
    name: 'jpegxl',
    signature: 'jpegxl(options?: JpegXlEncodeOptions): Image',
    summary:
      'Save a still image as JPEG XL. The default preserves supported pixel values. For a smaller photo, choose lossy mode and adjust `distance`.',
    parameters: [
      {
        name: 'options.mode',
        type: "'lossless' | 'lossy'",
        default: "'lossless'",
        description:
          'Use lossless for exact samples. Choose lossy for VarDCT photo compression. Only lossy mode accepts `distance` and `progressive`.',
      },
      {
        name: 'options.distance',
        type: 'number',
        default: '1 in lossy mode',
        description:
          'A value from 0.25 to 25. Lower values ask the encoder to preserve more detail. The result depends on the image.',
      },
      {
        name: 'options.progressive',
        type: 'boolean',
        default: 'false',
        description: 'In lossy mode, let compatible viewers display the image in stages.',
      },
      {
        name: 'options.effort',
        type: '1 | 3 | 5 | 7 | 9',
        default: '1 for lossless, 3 for lossy',
        description:
          'Higher effort spends more time searching for a smaller encoding. Lossy effort 9 tries additional complete encodes and can be slow.',
      },
      {
        name: 'options.container',
        type: 'boolean',
        default: 'true',
        description:
          'Write the JPEG XL container. Set to `false` for a bare codestream when the image and metadata allow it.',
      },
      {
        name: 'options.gainMap',
        type: 'boolean',
        description:
          'Keep a compatible JPEG XL gain map by default. Use true to require a map or false to strip it. A bare codestream cannot carry a map.',
      },
      {
        name: 'options.codestreamLevel',
        type: "'auto' | 5 | 10",
        default: "'auto'",
        description:
          'Automatically choose the lowest valid level. Forcing level 5 rejects images that need level 10. Level 10 requires the container.',
      },
      {
        name: 'options.maxWorkingBytes',
        type: 'number',
        default: 'maxDecodedBytes (normally 1 GiB)',
        description:
          'Positive integer limit for buffers owned by the encoder, including staged pixels, temporary storage and output buffers.',
      },
      {
        name: 'options.maxOutputBytes',
        type: 'number',
        default: '134,217,728 (128 MiB)',
        description:
          'Positive integer limit on the complete file including container and metadata, up to 128 MiB. The encoder fails if the output exceeds it.',
      },
      {
        name: 'options.sampleBitDepth',
        type: "JpegXlEncodeOptions['sampleBitDepth']",
        default: 'input storage depth',
        description:
          'Declare the number of meaningful bits when it differs from the storage depth. For example, set 12 for unscaled values from 0 to 4,095 in 16-bit storage. Samples must fit the declared range.',
      },
      {
        name: 'options.alphaBitDepth',
        type: "JpegXlEncodeOptions['alphaBitDepth']",
        default: 'color depth',
        description: 'Declare a separate alpha precision for compatible RGBA input.',
      },
      {
        name: 'options.orientation',
        type: '1 | 2 | 3 | 4 | 5 | 6 | 7 | 8',
        default: '1',
        description:
          'Store a display orientation in the header. To rotate the pixels based on the source tag, use `autoOrient()` before encoding.',
      },
      {
        name: 'options.intrinsicSize',
        type: "JpegXlEncodeOptions['intrinsicSize']",
        description:
          'Declare intrinsic `width` and `height` as positive integers. This writes metadata. Call `resize()` to change pixel dimensions.',
      },
      {
        name: 'options.toneMapping',
        type: "JpegXlEncodeOptions['toneMapping']",
        description:
          'Supply luminance metadata with `intensityTarget`, `minNits`, `relativeToMaxDisplay` and `linearBelow`. Numbers must fit finite half precision. The minimum luminance cannot exceed the target.',
      },
    ],
    returns: 'A new pipeline that encodes JPEG XL when you write or collect the output.',
    example: `import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { jpegxlCodec } from 'purejsimage/codecs/jpegxl'

const images = createImageLibrary([jpegCodec, jpegxlCodec])
const photo = await images.open('photo.jpg')
await photo.resize({ width: 96, height: 64, fit: 'cover' })
  .jpegxl({ mode: 'lossy', distance: 1, effort: 1 })
  .toFile('preview.jxl')`,
    expected: 'The example writes a 96 × 64 lossy JPEG XL image to `preview.jxl`.',
    pitfall:
      'Pixel losslessness does not preserve the source JPEG file byte for byte. To recover an eligible JPEG exactly, use `transcodeJpegToJpegXl()` from `purejsimage/jpegxl` with `reconstruction: "required"`.',
    memory:
      'The encoder holds the complete image it receives. Resize before encoding to reduce that cost. The working limit excludes caller buffers, sink storage and the JavaScript heap.',
    related: ['jpeg', 'png', 'resize', 'auto-orient'],
    source: 'src/image-core.ts',
    runtime: 'Node.js',
    guide: {
      href: '/jpeg-xl/jpeg-recompression/#exact-code',
      label: 'Recover the original JPEG bytes',
    },
  },
  {
    id: 'encode-to-size',
    name: 'encodeToSize',
    signature: 'encodeToSize(image: Image, options: SizeTargetOptions): Promise<SizeTargetResult>',
    summary:
      'Fit a still JPEG or lossy WebP into an upload limit. Import `encodeToSize` from `purejsimage/encode-to-size`. It runs the pipeline and returns the highest tested quality that fits at the selected dimensions.',
    parameters: [
      {
        name: 'image',
        type: 'Image',
        description:
          'Pass a pipeline with one JPEG or lossy WebP output. Its `quality` sets the upper bound. Omit quality to start at 100, even though a normal JPEG or WebP encode defaults to 80.',
      },
      {
        name: 'options.maxBytes',
        type: 'number',
        description:
          'Required positive integer. The entire encoded file must fit, including metadata and container overhead. A decimal 100 KB limit is 100,000 bytes.',
      },
      {
        name: 'options.minQuality',
        type: 'number',
        default: '1',
        description:
          'Lowest allowed quality, an integer from 1 up to the quality on the output pipeline.',
      },
      {
        name: 'options.maxAttempts',
        type: 'number',
        default: '10',
        description:
          'Total number of trial encodes across both sizes, from 1 to 100. A single attempt tests only the highest quality.',
      },
      {
        name: 'options.fallbackWidth',
        type: 'number',
        default: 'keep dimensions',
        description:
          'Allow a second, proportionally smaller width in pixels. Choose a positive integer below the first output width. The search tries it if the minimum quality misses the target and attempts remain.',
      },
      {
        name: 'options.maxCacheBytes',
        type: 'number',
        default: '8,388,608 (8 MiB)',
        description:
          'Limit cached downsized pixels for repeat trials. Use zero to disable reuse. The cache also respects `maxDecodedBytes`.',
      },
      {
        name: 'options.sink',
        type: 'ImageSink',
        default: 'return bytes in data',
        description:
          'Write only the selected file to the sink. If no candidate fits, the sink stays untouched.',
      },
      {
        name: 'options.signal',
        type: 'AbortSignal',
        description: 'Pass an AbortController signal to cancel the search.',
      },
    ],
    returns:
      'A promise for `format`, `width`, `height`, `quality`, `bytes` and `attempts`. Without a sink, the result also includes `data` as a Uint8Array. If no tested file fits, the promise rejects with `LIMIT_EXCEEDED`.',
    example: `import { writeFile } from 'node:fs/promises'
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
console.log(upload.width, upload.height, upload.quality, upload.bytes)`,
    expected:
      'With the sample in 0.27.0, the first size exceeds the limit. The console prints `640 395 90 87677`. That means `upload.jpg` is 640 × 395 at quality 90 and uses 87,677 bytes.',
    pitfall:
      'File size can rise or fall between adjacent quality settings. A limited search can miss a better fit. Allow enough attempts for the smaller width, or lower the minimum quality.',
    memory:
      'During the search, the best file and current trial can each use up to `maxBytes`. Cached pixels and codec buffers are additional. A sink avoids collecting the selected chunks into another Uint8Array.',
    related: ['jpeg', 'webp', 'resize'],
    source: 'src/encode-to-size.ts',
    runtime: 'Node.js',
    guide: {
      href: '/blog/jpeg-file-size/#bytes',
      label: 'Compare JPEG output at three byte limits',
    },
  },
]

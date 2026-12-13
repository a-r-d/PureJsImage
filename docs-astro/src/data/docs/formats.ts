import type { Method } from './types.ts'

export const formats: readonly Method[] = [
  {
    id: 'bmp',
    name: 'bmp',
    signature: 'bmp(options?: BmpEncodeOptions): Image',
    summary:
      'Write an uncompressed Windows bitmap for older desktop software. Use 24-bit RGB for opaque photos or 32-bit RGBA for transparency.',
    parameters: [
      {
        name: 'options.alpha',
        type: 'boolean',
        default: 'true for RGBA input, false otherwise',
        description:
          'Write a 32-bit bitmap with an alpha channel. Set this to `false` for a 24-bit bitmap.',
      },
    ],
    returns:
      'A new image pipeline. Call `toBuffer()` to get BMP bytes or `toFile()` to save a `.bmp` file.',
    example: `import { createImageLibrary } from 'purejsimage'
import { bmpCodec } from 'purejsimage/codecs/bmp'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec, bmpCodec])
const photo = await images.open('photo.jpg')
const bmp = await photo.resize({ width: 320 }).bmp({ alpha: false }).toBuffer()

const result = await images.open(bmp)
const { bitDepth, hasAlpha } = await result.metadata()
console.log(bitDepth, hasAlpha)`,
    expected: 'Prints `24 false`. The preview has 24 bits per pixel and no alpha channel.',
    pitfall:
      'Setting `alpha` to `false` drops transparency and keeps the underlying RGB values. To put the image on a solid background, use `convertPixelFormat()` with `alphaRemoval` first.',
    memory:
      'The encoder writes rows from top to bottom. An uncompressed file can be large, so use `toFile()` or `toSink()` to avoid collecting it in memory.',
    related: ['convert-pixel-format', 'to-file', 'tga'],
    source: 'src/image-core.ts',
    runtime: 'Node.js',
  },
  {
    id: 'ico',
    name: 'ico',
    signature: 'ico(options?: IcoEncodeOptions): Image',
    summary:
      'Make a favicon or Windows icon with several sizes in one file. Each size fits the picture inside a transparent square.',
    parameters: [
      {
        name: 'options.sizes',
        type: 'readonly number[]',
        default: '[16, 32, 48]',
        description:
          'Supply 1 to 16 whole numbers from 1 to 256 pixels. The encoder removes duplicates and sorts the sizes. Entries below 256 use 32-bit BMP. A 256-pixel entry uses PNG.',
      },
    ],
    returns: 'A new image pipeline. Call `toFile("favicon.ico")` to write the icon in Node.js.',
    example: `import { createImageLibrary } from 'purejsimage'
import { icoCodec } from 'purejsimage/codecs/ico'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec, icoCodec])
const photo = await images.open('photo.jpg')
const icon = await photo
  .resize({ width: 256, height: 256, fit: 'cover' })
  .ico({ sizes: [16, 32, 48, 256] })
  .toBuffer()

const result = await images.open(icon)
console.log((await result.metadata()).frames)`,
    expected:
      'Prints `4`. The icon contains 16, 32, 48 and 256 px versions of the same square crop.',
    pitfall:
      'A wide photo leaves transparent space above and below the image. Use `fit: "cover"` before `ico()` to crop it to a square.',
    memory:
      'The encoder holds one full RGBA frame and the encoded entries. Resize a large photo to the largest icon size first.',
    related: ['resize', 'png', 'to-file'],
    source: 'src/image-core.ts',
    runtime: 'Node.js',
  },
  {
    id: 'hdr',
    name: 'hdr',
    signature: 'hdr(options?: HdrEncodeOptions): Image',
    summary:
      'Write a Radiance HDR image from floating-point RGB samples. RGBE stores the three color channels with a shared exponent, so it can represent highlights above 1.',
    parameters: [
      {
        name: 'options.exposure',
        type: 'number',
        default: 'omitted',
        description:
          'Write a positive, finite exposure value in the file header. This does not multiply the pixels.',
      },
      {
        name: 'options.gamma',
        type: 'number',
        default: 'omitted',
        description:
          'Write a positive, finite gamma value in the header. This does not apply a gamma curve.',
      },
    ],
    returns: 'A new image pipeline that encodes Radiance RGBE when you request output.',
    example: `import { createImageLibrary } from 'purejsimage'
import { hdrCodec } from 'purejsimage/codecs/hdr'

const images = createImageLibrary([hdrCodec])
const pixels = new Float32Array([4, 0.5, 0, 0, 1, 2])
const image = images.fromRaw(pixels, { width: 2, height: 1, format: 'rgbf32' })
const hdr = await image.hdr({ exposure: 1.25 }).toBuffer()

const result = await images.open(hdr)
const { format, data } = await result.toRaw()
console.log(format, data[0])`,
    expected:
      'Prints `rgbf32 4.015625`. The red value stays above 1. RGBE rounding changes it slightly.',
    pitfall:
      'Radiance RGBE cannot store transparency or negative values. Negative or non-finite samples fail during encoding. Starting with an 8-bit photo cannot recover clipped highlights.',
    memory:
      'The encoder processes one scanline at a time. `toBuffer()` also holds the complete encoded file.',
    related: ['from-raw', 'to-raw', 'netpbm'],
    source: 'src/image-core.ts',
    runtime: 'Node.js',
  },
  {
    id: 'qoi',
    name: 'qoi',
    signature: 'qoi(options?: QoiEncodeOptions): Image',
    summary:
      'Save 8-bit RGB or RGBA pixels without loss for an application that reads Quite OK Image (QOI) files.',
    parameters: [
      {
        name: 'options.channels',
        type: '3 | 4',
        default: '4 for RGBA input, 3 otherwise',
        description: 'Use `3` for RGB or `4` for RGBA. Choosing `3` discards the alpha channel.',
      },
      {
        name: 'options.colorspace',
        type: "'srgb' | 'linear'",
        default: "'srgb'",
        description: 'Label RGB samples as sRGB or linear in the QOI header.',
      },
    ],
    returns: 'A new image pipeline. Call `toBuffer()` to get the encoded QOI bytes.',
    example: `import { createImageLibrary } from 'purejsimage'
import { qoiCodec } from 'purejsimage/codecs/qoi'

const images = createImageLibrary([qoiCodec])
const pixel = new Uint8Array([30, 120, 210, 128])
const image = images.fromRaw(pixel, { width: 1, height: 1, format: 'rgba8' })
const bytes = await image.qoi({ channels: 4 }).toBuffer()
const restored = await images.open(bytes)
const raw = await restored.toRaw()

console.log(Array.from(raw.data))`,
    expected:
      'Prints `[30, 120, 210, 128]`. The round trip keeps all four channel values, including partial transparency.',
    pitfall:
      'The colorspace flag only labels the samples. Setting it to `linear` does not convert sRGB pixels to linear light.',
    memory:
      'The encoder works in rows with a 64-entry color index. `toBuffer()` stores the full encoded output.',
    related: ['from-raw', 'to-raw', 'png'],
    source: 'src/image-core.ts',
    runtime: 'Node.js',
  },
  {
    id: 'netpbm',
    name: 'netpbm',
    signature: 'netpbm(options?: NetpbmEncodeOptions): Image',
    summary:
      'Write pixel values in a simple format for tests or scientific tools. Use plain text to inspect a small image or binary output for larger arrays.',
    parameters: [
      {
        name: 'options.format',
        type: "'pbm' | 'pgm' | 'ppm' | 'pam' | 'pfm'",
        default: 'Chosen from pixel format',
        description:
          'PBM is black and white. The defaults are PGM for grayscale, PPM for RGB, PAM for RGBA and PFM for floating-point samples.',
      },
      {
        name: 'options.ascii',
        type: 'boolean',
        default: 'false',
        description: 'Use plain text for PBM, PGM or PPM. PAM and PFM are binary.',
      },
      {
        name: 'options.bitDepth',
        type: '8 | 16',
        default: '16 for 16-bit input, 8 otherwise',
        description: 'Bits per sample for PGM, PPM and PAM. PBM uses one bit per pixel.',
      },
      {
        name: 'options.endian',
        type: "'little' | 'big'",
        default: "'little'",
        description: 'Byte order for PFM floating-point samples.',
      },
      {
        name: 'options.scale',
        type: 'number',
        default: '1',
        description:
          'Positive, finite PFM scale. Each stored float is the input value divided by this number.',
      },
    ],
    returns:
      'A new image pipeline. You can also call `pbm()`, `pgm()`, `ppm()`, `pam()` or `pfm()` directly.',
    example: `import { createImageLibrary } from 'purejsimage'
import { netpbmCodec } from 'purejsimage/codecs/netpbm'

const images = createImageLibrary([netpbmCodec])
const pixels = new Uint8Array([0, 64, 128, 255])
const image = images.fromRaw(pixels, { width: 2, height: 2, format: 'gray8' })
const pgm = await image.netpbm({ format: 'pgm', ascii: true }).toBuffer()

console.log(new TextDecoder().decode(pgm))`,
    expected:
      'Prints a plain PGM file. The `P2` header, dimensions `2 2` and maximum `255` precede the two rows `0 64` and `128 255`.',
    pitfall:
      'Omit both `ascii` and `bitDepth` for PFM. Even `ascii: false` is rejected for that format.',
    memory:
      'Integer formats write rows in order. PFM stores a full floating-point frame to write the rows from bottom to top.',
    related: ['from-raw', 'hdr', 'to-buffer'],
    source: 'src/image-core.ts',
    runtime: 'Node.js',
  },
  {
    id: 'tga',
    name: 'tga',
    signature: 'tga(options?: TgaEncodeOptions): Image',
    summary:
      'Write a TGA texture for software that expects 24-bit RGB or 32-bit RGBA. Run-length encoding can save space when neighboring pixels repeat.',
    parameters: [
      {
        name: 'options.alpha',
        type: 'boolean',
        default: 'true for RGBA input, false otherwise',
        description: 'Use 32-bit output to include alpha. Set this to `false` for 24-bit RGB.',
      },
      {
        name: 'options.rle',
        type: 'boolean',
        default: 'false',
        description: 'Use lossless run-length encoding (RLE) to store repeated pixels together.',
      },
    ],
    returns: 'A new image pipeline that writes a TGA file when you request output.',
    example: `import { createImageLibrary } from 'purejsimage'
import { tgaCodec } from 'purejsimage/codecs/tga'

const images = createImageLibrary([tgaCodec])
const pixels = new Uint8Array(64).fill(128)
const image = images.fromRaw(pixels, { width: 64, height: 1, format: 'gray8' })
const plain = await image.tga().toBuffer()
const compressed = await image.tga({ rle: true }).toBuffer()

console.log(plain.length, compressed.length)`,
    expected: 'Prints `236 48`. For this solid row, RLE reduces the file from 236 to 48 bytes.',
    pitfall:
      'RLE can increase file size on photographs or noisy textures. Compare both outputs when size matters.',
    memory:
      'The encoder holds a row of pixels and, for RLE, its encoded bytes. This example also keeps both output buffers for comparison.',
    related: ['bmp', 'qoi', 'to-buffer'],
    source: 'src/image-core.ts',
    runtime: 'Node.js',
  },
  {
    id: 'tiff',
    name: 'tiff',
    signature: 'tiff(options?: TiffEncodeOptions): Image',
    summary:
      'Write an 8-bit RGB or RGBA TIFF. Use strips to read rows in sequence or tiles when a reader needs to zoom in on small areas.',
    parameters: [
      {
        name: 'options.layout',
        type: "'strips' | 'tiles'",
        default: "'strips'",
        description: 'Split the image into full-width strips or a grid of tiles.',
      },
      {
        name: 'options.rowsPerStrip',
        type: 'number',
        default: 'About 128 KiB per strip',
        description:
          'Positive whole number of rows for strip output. The default uses the uncompressed row size and includes at least one row.',
      },
      {
        name: 'options.tileWidth',
        type: 'number',
        default: '256',
        description: 'Tile width in pixels. Use a positive multiple of 16 with `layout: "tiles"`.',
      },
      {
        name: 'options.tileHeight',
        type: 'number',
        default: '256',
        description: 'Tile height in pixels. Use a positive multiple of 16 with `layout: "tiles"`.',
      },
      {
        name: 'options.format',
        type: "'classic' | 'bigtiff' | 'auto'",
        default: "'classic'",
        description:
          'BigTIFF uses 64-bit file offsets. With `auto`, the writer tries Classic TIFF first and switches to BigTIFF if needed.',
      },
      {
        name: 'options.compression',
        type: "'deflate'",
        default: "'deflate'",
        description: 'Compress each strip or tile independently with Deflate.',
      },
      {
        name: 'options.compressionLevel',
        type: 'number',
        default: '6',
        description:
          'Use a whole number from 0 to 9 in Node.js. The browser requires `CompressionStream` and accepts only level 6.',
      },
      {
        name: 'options.predictor',
        type: "'horizontal'",
        default: "'horizontal'",
        description: 'Store changes between adjacent samples in each row before compression.',
      },
    ],
    returns:
      'A new image pipeline. To write multiple pages or a pyramid, use `encodeTiffDocument()` from `purejsimage/tiff`.',
    example: `import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { tiffCodec } from 'purejsimage/codecs/tiff'

const images = createImageLibrary([jpegCodec, tiffCodec])
const photo = await images.open('photo.jpg')
const tiff = await photo
  .tiff({ layout: 'tiles', tileWidth: 256, tileHeight: 256, format: 'auto' })
  .toBuffer()

const result = await images.open(tiff)
const { width, height } = await result.metadata()
console.log(width, height)`,
    expected:
      'Prints `1400 864` for the sample photo. The tiled TIFF keeps the original dimensions.',
    pitfall:
      'Tile dimensions require `layout: "tiles"`. Omit `rowsPerStrip` when writing tiles. This encoder does not write 16-bit samples.',
    memory:
      'The encoder keeps compressed strips or tiles until it knows their file offsets. It avoids storing the full uncompressed image. `toBuffer()` also collects the encoded file.',
    related: ['png', 'to-file', 'to-sink'],
    source: 'src/image-core.ts',
    runtime: 'Node.js',
    guide: {
      href: '/tiff/#encode',
      label: 'Choose a TIFF layout',
    },
  },
  {
    id: 'encode',
    name: 'encode',
    signature: "encode(format: 'jpeg', options?: JpegEncodeOptions): Image",
    summary:
      'Choose the output codec by name. For example, `encode("jpeg", options)` works like `jpeg(options)`. Each supported format has its own TypeScript overload.',
    parameters: [
      {
        name: 'format',
        type: "'avif' | 'bmp' | 'gif' | 'hdr' | 'ico' | 'jpeg' | 'jpegxl' | 'netpbm' | 'png' | 'qoi' | 'tga' | 'tiff' | 'webp'",
        description:
          'Use an output format name registered with `createImageLibrary()`. For JPEG, use `jpeg`, even if your filename ends in `.jpg`.',
      },
      {
        name: 'options',
        type: 'Depends on format',
        default: 'Encoder defaults',
        description:
          'Pass the same options as the matching method, such as `JpegEncodeOptions` for JPEG or `PngEncodeOptions` for PNG.',
      },
    ],
    returns:
      'A new image pipeline with the selected output format. You can reuse the original pipeline for another format.',
    example: `import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { pngCodec } from 'purejsimage/codecs/png'

const images = createImageLibrary([jpegCodec, pngCodec])
const photo = await images.open('photo.jpg')
const thumb = photo.resize({ width: 320 })
const jpeg = await thumb.encode('jpeg', { quality: 80 }).toBuffer()
const png = await thumb.encode('png').toBuffer()

console.log(jpeg.length, png.length)`,
    expected: 'Prints the JPEG and PNG sizes in bytes for the same 320-pixel-wide thumbnail.',
    pitfall:
      'A filename extension does not choose the encoder. Register the input and output codecs and select the format before calling `toFile()`.',
    memory:
      'Selecting the encoder does not process pixels. Each output runs the pipeline separately. This example keeps both encoded files in memory.',
    related: ['formats', 'jpeg', 'png', 'to-file'],
    source: 'src/image-core.ts',
    runtime: 'Node.js',
  },
]

import type { Problem } from './types.ts'

const setup =
  'In an empty folder with Node.js 22 or newer, run `npm install purejsimage@0.22.0`. Save the code as `check.mjs` and run `node check.mjs`.'
const withPhoto =
  'Save the sample JPEG as `photo.jpg` in an empty folder. With Node.js 22 or newer, run `npm install purejsimage@0.22.0`. Save the code as `check.mjs` and run `node check.mjs`.'

export const server: readonly Problem[] = [
  {
    id: 'sharp-lambda-linux',
    title: 'Why can’t AWS Lambda load Sharp on linux-x64 or linux-arm64?',
    keywords:
      'Could not load the sharp module using the linux-x64 runtime linux-arm64 libvips Lambda layer zip native addon npm',
    answer:
      'Check the function architecture and package the matching Linux builds of Sharp and libvips. If the function only creates JPEG thumbnails, you can also run that step in JavaScript without native binaries.',
    cause:
      'A laptop install can include binaries for the wrong operating system or CPU. Even an ARM Mac and an ARM Lambda need different binaries. Omitting optional dependencies can leave the ZIP without the native code.',
    steps: [
      'Check the Lambda architecture. Choose `linux-x64` for `x86_64` or `linux-arm64` for `arm64`.',
      'To keep Sharp, install the production dependencies with optional packages enabled in a clean Linux build matching the function. Include the resulting modules in the ZIP or use a layer for that architecture.',
      'Test the unpacked ZIP in a matching Lambda runtime. If you only need a JPEG preview, try the local example below before changing the handler.',
    ],
    runtime: 'Node.js',
    setup: withPhoto,
    code: `import { readFile } from 'node:fs/promises'
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
async function thumbnail(input) {
  const photo = await images.open(input, {
    limits: { maxInputBytes: 12_000_000, maxPixels: 24_000_000 },
  })
  return photo.autoOrient()
    .resize({ width: 320, withoutEnlargement: true })
    .jpeg({ quality: 80 })
    .toBuffer()
}

const bytes = await thumbnail(await readFile('photo.jpg'))
const result = await images.open(bytes)
const { width, height } = await result.metadata()
console.log(width, height, bytes.length)`,
    check:
      'The local JavaScript example prints `320 197 16784` for width, height and JPEG bytes. For the Sharp fix, confirm the deployed handler can load Sharp and process a sample image.',
    links: [
      {
        href: '/blog/sharp-aws-lambda/#sharp',
        label: 'Install the matching binaries or test a JavaScript ZIP',
      },
      {
        href: 'https://sharp.pixelplumbing.com/install/#aws-lambda',
        label: 'Sharp installation on Lambda',
      },
      {
        href: 'https://docs.aws.amazon.com/lambda/latest/dg/foundation-arch.html',
        label: 'Check the Lambda architecture',
      },
    ],
  },
  {
    id: 'jimp-out-of-memory',
    title: 'Why does Jimp run out of memory making a thumbnail?',
    keywords:
      'Jimp.read heap out of memory JavaScript allocation failed Lambda RSS big JPEG full bitmap',
    answer:
      'Resize the original JPEG before creating a Jimp bitmap. You can pass just the smaller RGBA buffer to Jimp and keep using your existing plugins.',
    cause:
      'A 6000 × 4000 photo takes 96 million bytes as an RGBA bitmap even if the JPEG is only a few megabytes. `Jimp.read()` creates that bitmap before resizing. Simultaneous uploads multiply the memory needed.',
    steps: [
      'Pass the original file or encoded bytes to `images.open()`. Set limits for compressed bytes and pixels before you request any output.',
      'Call `resize()` before `toRaw()`. For a baseline JPEG, the decoder can process rows as it resizes. Progressive JPEGs still need coefficient storage across scans.',
      'If you need a Jimp plugin, pass the resulting bitmap to `Jimp.fromBitmap(bitmap)`. If you only want JPEG bytes, call `jpeg().toBuffer()` on the resized image and skip the bitmap.',
    ],
    runtime: 'Node.js',
    setup: withPhoto,
    code: `import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg', {
  limits: { maxInputBytes: 12_000_000, maxPixels: 24_000_000 },
})
const preview = photo.autoOrient().resize({
  width: 320, height: 320, fit: 'inside', withoutEnlargement: true,
})
const bitmap = await preview.toRaw({ format: 'rgba8' })
console.log(bitmap.width, bitmap.height, bitmap.data.length)`,
    check:
      'The sample prints `320 197 252160`. That last number is the size of the small RGBA bitmap. Measure peak process memory separately with your largest photos and usual number of concurrent requests.',
    links: [
      { href: '/guides/migrate-from-jimp/#avatar', label: 'Move an avatar crop out of Jimp' },
      {
        href: '/tools/image-memory-calculator/',
        label: 'Estimate memory for simultaneous uploads',
      },
      { href: '/docs/memory/', label: 'Estimate working memory for a JPEG resize' },
      {
        href: 'https://jimp-dev.github.io/jimp/api/jimp/classes/jimp/#frombitmap',
        label: 'Pass an RGBA bitmap to Jimp',
      },
    ],
  },
  {
    id: 'jimp-webp',
    title: 'Why does Jimp report an unsupported MIME type for WebP?',
    keywords:
      'Jimp.read Unsupported MIME type image/webp Could not find MIME for Buffer plugin convert WebP to PNG',
    answer:
      'Give Jimp a WebP decoder or convert the WebP to PNG before calling `Jimp.read()`. The PNG route works when a dependency creates the Jimp instance for you.',
    cause:
      'Jimp chooses a decoder from the formats registered on its image class. Changing a WebP filename to end in `.png` leaves the bytes unchanged.',
    steps: [
      'If you control the Jimp class, register a WebP format using the JavaScript adapter or Jimp’s WASM plugin linked below.',
      'If a dependency accepts an encoded image, convert one still WebP to PNG and pass the resulting buffer to it. Use `Jimp.read(png)` if you call Jimp yourself.',
      'Use PNG for transparency. This example preserves alpha and rejects files containing more than one frame.',
    ],
    runtime: 'Node.js',
    setup: `${setup} The first block creates a two-pixel WebP so you can test the conversion without a download.`,
    code: `import { createImageLibrary } from 'purejsimage'
import { webpCodec } from 'purejsimage/codecs/webp'
import { pngCodec } from 'purejsimage/codecs/png'

const images = createImageLibrary([webpCodec, pngCodec])
const pixels = Uint8Array.of(255, 0, 0, 255, 0, 0, 255, 128)
const sample = images.fromRaw(pixels, { width: 2, height: 1, format: 'rgba8' })
const webp = await sample.webp({ lossless: true }).toBuffer()

const image = await images.open(webp, {
  limits: { maxInputBytes: 8_000_000, maxPixels: 4_000_000, maxFrames: 1 },
})
const png = await image.png().toBuffer()
const reopened = await images.open(png)
const { data } = await reopened.toRaw({ format: 'rgba8' })
console.log((await reopened.metadata()).format, data[3], data[7])`,
    check:
      'The sample prints `png 255 128`. The first pixel is opaque and the second is half transparent. Replace `webp` in `images.open(webp, …)` with the original encoded bytes from your app.',
    links: [
      { href: '/guides/jimp-webp/#format', label: 'Register a WebP format in Jimp' },
      { href: 'https://jimp-dev.github.io/jimp/guides/webp/', label: 'Use Jimp’s WASM plugin' },
    ],
  },
  {
    id: 'worker-memory-limit',
    title: 'Why does a Cloudflare Worker hit error 1102 while resizing images?',
    keywords:
      'Cloudflare Workers exceededMemory exceededCpu Worker exceeded resource limits 1102 memory limit would be exceeded before EOF',
    answer:
      'Check whether the invocation exceeded memory or CPU time. For a memory failure, limit the incoming body before buffering it and resize directly from the compressed image.',
    cause:
      'Error 1102 can mean either limit. Cloudflare allows 128 MB per isolate. Several requests can share that space, including their input bytes, decoded pixels, output buffers and other application data.',
    steps: [
      'Look for `exceededMemory` or `exceededCpu` in the invocation outcome. For CPU time, start by measuring decode and encode time on the failing input.',
      'For memory, check the declared length and count actual bytes as you read the request stream. Calling `request.arrayBuffer()` first can use the space you meant to protect.',
      'Use `purejsimage/browser` inside the Worker. Set `maxInputBytes` and `maxPixels` on `open()`. Resize directly from the encoded image so you can skip the full-size RGBA buffer.',
      'Repeat with concurrent requests. A successful local resize tests the code path, but only deployment measurements show how much space your app has left.',
    ],
    runtime: 'Node.js',
    setup: `${withPhoto} The Worker can reuse the PureJsImage imports, the \`images\` setup and the \`preview()\` function. Node reads the sample file for this local test.`,
    code: `import { readFile } from 'node:fs/promises'
import { createImageLibrary } from 'purejsimage/browser'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
async function preview(bytes) {
  const image = await images.open(bytes, {
    limits: { maxInputBytes: 2_000_000, maxPixels: 12_000_000 },
  })
  return image.autoOrient().resize({
    width: 480, height: 480, fit: 'inside', withoutEnlargement: true,
  }).jpeg({ quality: 80 }).toUint8Array()
}

const jpeg = await preview(await readFile('photo.jpg'))
console.log(jpeg.byteLength)`,
    check:
      'The sample returns a 37,296-byte JPEG. Change `maxPixels` to `1_000_000` to see a controlled `LIMIT_EXCEEDED` error for this 1400 × 864 image. That error comes from the library before the resize.',
    links: [
      {
        href: '/guides/upgrade-from-0-17/#limit',
        label: 'Limit the request stream in a complete Worker',
      },
      { href: '/docs/input-limits/', label: 'Choose byte and pixel limits' },
      {
        href: 'https://developers.cloudflare.com/workers/platform/limits/#memory',
        label: 'Check Cloudflare Worker limits',
      },
    ],
  },
  {
    id: 'multipage-tiff',
    title: 'Why does my multipage TIFF only show the first page?',
    keywords:
      'multipage TIFF TIF document scan second page frame index pages IFD SubIFD resolutionLevel',
    answer:
      'Pass `{ frame: 1 }` to `open()` for the second page. Check `(await first.metadata()).frames` to count the top-level pages.',
    cause:
      'The default frame is zero. Some scans also store smaller copies of a page. Those copies are resolution levels within a page, so changing the resolution does not turn the page.',
    steps: [
      'Check the frame count before selecting a page. Subtract one from the page number you see in a document viewer.',
      'Open the same file with the chosen `frame` and export that image. For a long scan, process one page at a time.',
      'If there is only one frame, check `resolutionLevels` or inspect the TIFF directories to see how the scanner organized the file.',
    ],
    runtime: 'Node.js',
    setup: `${setup} The sample contains two one-pixel pages. To read your own scan, run \`node check.mjs scan.tif\`.`,
    code: `import { inflateSync } from 'node:zlib'
import { createImageLibrary } from 'purejsimage'
import { tiffCodec } from 'purejsimage/codecs/tiff'
import { pngCodec } from 'purejsimage/codecs/png'

// A compressed two-page TIFF with a black page and a white page.
const sample = 'eJzz9NRi4GBgYOBkYGBkZmBkYIBgJDYTlA1SxYwkzobEFmRkAdNvGBgYRJHExZDY4kjsKqrZ+JZIG8HgPwA9DAVh'
const input = process.argv[2] ?? inflateSync(Buffer.from(sample, 'base64'))
const images = createImageLibrary([tiffCodec, pngCodec])
const first = await images.open(input)
const { frames = 1 } = await first.metadata()
if (frames < 2) throw new Error('No second page')
const second = await images.open(input, { frame: 1 })
await second.png().toFile('page-2.png')
console.log(frames, 'pages')`,
    check:
      'The sample prints `2 pages` and writes one white pixel to `page-2.png`. Change `frame` to `0` and rerun to get a black pixel in the same file.',
    links: [
      { href: '/docs/api/open/', label: 'Select a frame when opening an image' },
      { href: '/api/#tiff-documents', label: 'Inspect TIFF directories and tags' },
      { href: '/guides/image-js/', label: 'Read a scanned page into image-js' },
      { href: '/tiff/#decode', label: 'Check supported TIFF layouts' },
    ],
  },
  {
    id: 'jpeg-icc-profile',
    title: 'Why did my resized JPEG lose its ICC color profile?',
    keywords:
      'JPEG jpg colors washed out Display P3 sRGB embedded profile keepIcc keepExif color management metadata',
    answer:
      'Check whether the original JPEG contains an ICC profile. For a tagged RGB JPEG, call `keepIcc()` before writing another RGB JPEG and compare the embedded profile bytes.',
    cause:
      'PureJsImage omits ICC profiles by default. Camera tags and color profiles are separate, so `keepExif()` alone leaves the profile out.',
    steps: [
      'Read the original profile. An untagged JPEG has no profile for `keepIcc()` to copy.',
      'Keep the profile when the output uses the same color space and channels. An RGB profile cannot describe grayscale output.',
      'Reopen the result and compare the profile bytes. If the profile matches but the image looks different, compare both images in the same color-managed viewer.',
    ],
    runtime: 'Node.js',
    setup: `${withPhoto} To check a local RGB JPEG with a known profile, run \`node check.mjs tagged.jpg\`.`,
    code: `import { readFile } from 'node:fs/promises'
import { createImageLibrary, defaultImageLimits, MemorySource } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

async function profile(bytes) {
  const tags = await jpegCodec.preservedMetadata(
    new MemorySource(bytes), defaultImageLimits,
  )
  return tags.icc
}

const images = createImageLibrary([jpegCodec])
const input = await readFile(process.argv[2] ?? 'photo.jpg')
const source = await images.open(input)
const output = await source.autoOrient()
  .resize({ width: 480, withoutEnlargement: true })
  .keepIcc().jpeg().toBuffer()
const before = await profile(input)
const after = await profile(output)
if (!before) console.log('No embedded profile')
else if (after && Buffer.from(before).equals(after)) console.log('Profile preserved')
else console.log('Profile missing or changed')`,
    check:
      'The untagged sample prints `No embedded profile`. With a tagged RGB JPEG, expect `Profile preserved`. Remove `keepIcc()` and rerun on the same tagged photo to see `Profile missing or changed`.',
    links: [
      { href: '/docs/api/keep-icc/', label: 'Keep a compatible color profile' },
      { href: '/api/#preservation', label: 'Compare ICC and EXIF preservation' },
    ],
  },
]

import type { Problem } from './types.ts'

const setup =
  'Use Node.js 22 or newer. In an empty folder, run `npm install purejsimage@0.22.0`. Save the sample as `photo.jpg` and this code as `check.mjs`. Run `node check.mjs`.'

export const uploads: readonly Problem[] = [
  {
    id: 'jpeg-byte-limit',
    title: 'Why can’t I compress a JPEG below 100 KB?',
    keywords:
      '100kb 100000 upload too large LIMIT_EXCEEDED no output fit maxBytes minQuality fallbackWidth JPG',
    answer:
      'If the JPEG still exceeds the limit at the lowest quality you can accept, try fewer pixels. Give `encodeToSize()` a smaller `fallbackWidth` when the upload rules allow it.',
    cause:
      'A quality setting controls how much detail the encoder keeps. Even at quality 45, the sample needs 135,043 bytes at its original dimensions. A search that finds no file within `maxBytes` raises `LIMIT_EXCEEDED`.',
    steps: [
      'Check the exact byte limit and any minimum dimensions. This example uses 100,000 bytes.',
      'Try the required dimensions first. If a smaller photo is acceptable, include `fallbackWidth` in that same call. The two calls below show the difference.',
      'If no attempt fits, ask for a different image or let the user choose a smaller size. Check which limit failed before changing settings.',
    ],
    check:
      'The first search prints `LIMIT_EXCEEDED`. With a 640-pixel fallback, the sample prints `640 395 90 87677` for width, height, quality and bytes.',
    links: [
      { href: '/compress-image-before-upload/#try', label: 'Try a different byte limit' },
      { href: '/docs/api/encode-to-size/', label: 'Choose a quality range and attempt count' },
    ],
    runtime: 'Node.js',
    setup,
    code: `import { createImageLibrary, ImageError } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { encodeToSize } from 'purejsimage/encode-to-size'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
const preview = photo.autoOrient()
  .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
  .jpeg({ quality: 90 })
const budget = { maxBytes: 100_000, minQuality: 45 }

try {
  const full = await encodeToSize(preview, budget)
  console.log(full.bytes)
} catch (error) {
  if (!(error instanceof ImageError) || error.code !== 'LIMIT_EXCEEDED') throw error
  console.log(error.code)
}

const file = await encodeToSize(preview, { ...budget, fallbackWidth: 640 })
console.log(file.width, file.height, file.quality, file.bytes)`,
  },
  {
    id: 'jpeg-got-bigger',
    title: 'Why is my JPEG bigger after compression?',
    keywords: 'jpg larger grows after recompressing quality 90 file size double compression',
    answer:
      'Compare the actual byte counts. If the original already meets your requirements, keep it. Otherwise, choose a lower quality or reduce the dimensions and check the result.',
    cause:
      'A second JPEG encode starts with decoded pixels. At high quality the encoder can spend extra bytes preserving artifacts from the first encode. That cannot restore detail the camera discarded.',
    steps: [
      'Keep the width and height fixed while testing quality so you can tell which change saved bytes.',
      'Compare both versions at full size. Look closely at small text and edges.',
      'Reuse the original only if you can also keep its orientation and metadata. If you must remove location data, create a new file even when it is larger.',
    ],
    check:
      'The sample starts at 231,879 bytes. Quality 90 produces 318,616 bytes and quality 75 produces 224,378 bytes. The quality at which the file shrinks depends on the picture.',
    links: [
      { href: '/blog/jpeg-file-size/#quality', label: 'Compare seven JPEG quality settings' },
      { href: '/docs/api/jpeg/', label: 'Choose JPEG output options' },
      {
        href: '/tools/compare-image-formats/',
        label: 'Compare the size and detail of three formats',
      },
    ],
    runtime: 'Node.js',
    setup,
    code: `import { readFile } from 'node:fs/promises'
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const input = await readFile('photo.jpg')
const images = createImageLibrary([jpegCodec])
const photo = await images.open(input)
console.log('Original', input.byteLength)

for (const quality of [90, 75]) {
  const jpeg = await photo.jpeg({ quality }).toBuffer()
  console.log(quality, jpeg.byteLength)
}`,
  },
  {
    id: 'http-413',
    title: 'Why do I get HTTP 413 when my photo is under the limit?',
    keywords:
      'payload too large content too large request entity multipart formdata file size exceeds limit server proxy upload',
    answer:
      'Check whether the server limits the file or the whole request body. A multipart form adds bytes for the filename, part headers, boundaries and other fields.',
    cause:
      'A file that fits on its own can exceed a request limit after you add it to `FormData`. A proxy can reject that request before your upload handler sees it. An application may also return 413 for a separate pixel limit.',
    steps: [
      'Find which component returned 413. Check its limit in bytes and whether it applies to one part or the full body.',
      'Make sure the form contains the compressed file only once. Use `form.set()` to replace an existing file field.',
      'If the endpoint accepts a raw JPEG, send the file directly with `Content-Type: image/jpeg`. Otherwise reserve space for the rest of the form and measure again.',
    ],
    check:
      'The JPEG is 89,868 bytes, below the 90,000-byte cap. The form exceeds it. The exact overhead varies. This local test buffers a small request body and sends nothing.',
    links: [
      {
        href: '/guides/react-image-upload/#upload',
        label: 'Replace the original file in a React form',
      },
      {
        href: '/guides/image-endpoints/#errors',
        label: 'Check why a thumbnail endpoint rejects a request',
      },
    ],
    runtime: 'Node.js',
    setup,
    code: `import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
const bytes = await photo.autoOrient()
  .resize({ width: 640 })
  .jpeg({ quality: 90 })
  .toBuffer()
const file = new File([bytes], 'preview.jpg', { type: 'image/jpeg' })
const form = new FormData()
form.set('photo', file)

const body = new Request('https://example.org/upload', { method: 'POST', body: form })
const size = (await body.arrayBuffer()).byteLength
console.log('JPEG', file.size, file.size <= 90_000)
console.log('Multipart', size, size <= 90_000)`,
  },
  {
    id: 'max-pixels',
    title: 'Why does a small JPEG thumbnail exceed the pixel limit?',
    keywords:
      'LIMIT_EXCEEDED image has pixels maxPixels upload maxDecodedBytes megapixels resize limit',
    answer:
      'Multiply the original width by its height. PureJsImage checks that number against `maxPixels` even when you only need a tiny thumbnail.',
    cause:
      'The compressed file size, original pixel count and output dimensions are three separate measurements. The sample fits in 232 KB but contains 1,209,600 pixels. A one-megapixel input limit rejects it before a 120-pixel preview can be written.',
    steps: [
      'Read the error message to identify which limit failed. A byte limit can also produce `LIMIT_EXCEEDED`.',
      'If the input exceeds your policy, ask for a smaller original. Reducing the requested thumbnail width alone leaves the input unchanged.',
      'If larger originals are expected, test the memory cost before raising `maxPixels`. Keep separate limits for request bytes and decoded data.',
    ],
    check:
      'The one-million-pixel limit prints `LIMIT_EXCEEDED`. The two-million-pixel limit accepts the same photo and prints `1209600 3054` for source pixels and thumbnail bytes.',
    links: [
      { href: '/docs/input-limits/', label: 'Set limits for uploaded images' },
      { href: '/docs/memory/', label: 'Check a JPEG resize memory budget' },
    ],
    runtime: 'Node.js',
    setup,
    code: `import { createImageLibrary, ImageError } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
for (const maxPixels of [1_000_000, 2_000_000]) {
  try {
    const photo = await images.open('photo.jpg', { limits: { maxPixels } })
    const { width, height } = await photo.metadata()
    const thumb = await photo.resize({ width: 120 }).jpeg().toBuffer()
    console.log(width * height, thumb.byteLength)
  } catch (error) {
    if (!(error instanceof ImageError) || error.code !== 'LIMIT_EXCEEDED') throw error
    console.log(error.code, error.message)
  }
}`,
  },
  {
    id: 'truncated-input',
    title: 'Why does a JPEG open but fail with TRUNCATED_INPUT?',
    keywords:
      'truncated input JPEG entropy data is truncated interrupted upload missing bytes incomplete file metadata decode stream',
    answer:
      'Check that the upload finished. A JPEG header can reveal the dimensions even when half the picture is missing. Catch errors around the output call as well as `open()`.',
    cause:
      'Reading metadata needs only part of the file. The decoder may first reach the missing bytes when you request pixels or write the result.',
    steps: [
      'Wait for the upload stream to finish and handle read failures before decoding. Keep a running byte limit while reading.',
      'Compare the received file length with the original file length if you know it. For multipart uploads, count the bytes in the file part alone.',
      'If the upload stopped early, retry from the original. If the complete file fails too, try exporting it again from the source application.',
    ],
    check:
      'Both inputs report a width of 1400. Only the first 4,096-byte fragment raises `TRUNCATED_INPUT`. The complete JPEG reaches `Decoded`.',
    links: [
      { href: '/guides/image-endpoints/#handler', label: 'Read a bounded request stream' },
      { href: '/tools/jpeg-inspector/', label: 'Inspect the JPEG scan structure' },
      { href: '/docs/errors/#retry', label: 'Decide when to retry an image operation' },
    ],
    runtime: 'Node.js',
    setup,
    code: `import { readFile } from 'node:fs/promises'
import { createImageLibrary, ImageError } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const bytes = await readFile('photo.jpg')
const images = createImageLibrary([jpegCodec])
for (const input of [bytes.subarray(0, 4096), bytes]) {
  try {
    const photo = await images.open(input)
    console.log('Width', (await photo.metadata()).width)
    await photo.jpeg().toBuffer()
    console.log('Decoded')
  } catch (error) {
    if (!(error instanceof ImageError) || error.code !== 'TRUNCATED_INPUT') throw error
    console.log(error.code)
  }
}`,
  },
  {
    id: 'unsupported-format',
    title: 'Why does a .png upload fail with UNSUPPORTED_FORMAT?',
    keywords:
      'missing codec not registered wrong extension mime type JPEG input was recognized pngCodec jpegCodec unsupported format',
    answer:
      'Check the file contents and the codecs you registered. Renaming a JPEG to `.png` leaves its bytes unchanged. A library with only the PNG codec cannot open that JPEG.',
    cause:
      'PureJsImage inspects the input bytes. A filename or a browser-provided MIME type can disagree with those bytes. The same error code can also mean the format is unknown.',
    steps: [
      'Call `images.formats()` to see which codecs your library instance has.',
      'If the message names a missing codec and your app accepts that format, register it. If your form accepts only PNG, ask for a PNG export instead.',
      'Check `(await photo.metadata()).format` after opening the file. To convert a JPEG to PNG, register both codecs and request PNG output.',
    ],
    check:
      'The PNG-only library prints `UNSUPPORTED_FORMAT`. With both codecs registered, the same file reports `photo.png image/png jpeg`. The last value is the detected format.',
    links: [
      { href: '/docs/api/formats/', label: 'List the registered formats' },
      { href: '/docs/convert/', label: 'Convert an image to a different format' },
      { href: '/codecs/', label: 'Check which formats the library can read' },
    ],
    runtime: 'Node.js',
    setup,
    code: `import { readFile } from 'node:fs/promises'
import { createImageLibrary, ImageError } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { pngCodec } from 'purejsimage/codecs/png'

const bytes = await readFile('photo.jpg')
const file = new File([bytes], 'photo.png', { type: 'image/png' })
const pngOnly = createImageLibrary([pngCodec])
console.log(pngOnly.formats())
try {
  await pngOnly.open(file)
} catch (error) {
  if (!(error instanceof ImageError) || error.code !== 'UNSUPPORTED_FORMAT') throw error
  console.log(error.code)
}

const images = createImageLibrary([jpegCodec, pngCodec])
const photo = await images.open(file)
console.log(file.name, file.type, (await photo.metadata()).format)`,
  },
  {
    id: 'upload-retry',
    title: 'How do I retry an upload without compressing the photo twice?',
    keywords:
      'uppy addPreProcessor retry reencode recompress duplicated double compression original blob file image quality loss',
    answer:
      'Keep the prepared JPEG for the lifetime of the upload. On a network retry, build a fresh request from the same bytes. Start from the original again if the user changes the crop or quality.',
    cause:
      'Some uploaders run their preprocessing hooks on every attempt. If a hook replaced the original with a JPEG preview, a second pass can compress the preview again and lose more detail.',
    steps: [
      'Prepare the JPEG once per selection and set of output settings. Keep the original until edits are complete.',
      'For a retry, reuse the prepared file. In Uppy, mark each replacement file in a `WeakSet` and skip it when the preprocessor runs again.',
      'Release the saved bytes when the upload finishes or the user cancels it.',
    ],
    check:
      'The sample prints `Encoded` once. Both simulated requests contain 89,868 bytes and the comparison prints `true`. No network request is sent.',
    links: [
      {
        href: '/compress-image-before-upload/#uppy',
        label: 'Skip a prepared file in an Uppy preprocessor',
      },
      {
        href: '/guides/react-image-upload/#upload',
        label: 'Upload the same photo the user previewed',
      },
    ],
    runtime: 'Node.js',
    setup,
    code: `import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
const jpeg = await photo.autoOrient()
  .resize({ width: 640 })
  .jpeg({ quality: 90 })
  .toBuffer()
console.log('Encoded')

function makeRequest() {
  return new Request('https://example.org/upload', {
    method: 'POST',
    headers: { 'Content-Type': 'image/jpeg' },
    body: jpeg,
  })
}

const first = Buffer.from(await makeRequest().arrayBuffer())
const retry = Buffer.from(await makeRequest().arrayBuffer())
console.log(first.byteLength, retry.byteLength, first.equals(retry))`,
  },
]

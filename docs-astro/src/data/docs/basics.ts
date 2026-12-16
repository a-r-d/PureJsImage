import type { Chapter } from './types.ts'

const photo = {
  href: '/assets/readme/whole-slide-viewer.jpg',
  label: 'Sample JPEG (1400 × 864)',
}

export const basics: readonly Chapter[] = [
  {
    id: 'installation',
    title: 'Install PureJsImage',
    summary: 'Install one npm package and check which image formats your code can use.',
    runtime: 'Node.js',
    sections: [
      {
        id: 'install',
        title: 'Install the package',
        text: 'PureJsImage supports Node.js 22 and newer. We test on Node.js 22, 24 and 26 and recommend Node.js 26 LTS for new projects. Run `npm install purejsimage@0.25.0` in your project folder to use the version in these examples. The default JavaScript implementation needs no native addons.',
      },
      {
        id: 'register',
        title: 'Register the formats you need',
        text: 'A codec reads or writes an image format. Pass the codecs for your input and output to `createImageLibrary()`. Save this example as `check.mjs` and run `node check.mjs`.',
        code: `import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { pngCodec } from 'purejsimage/codecs/png'

const images = createImageLibrary([jpegCodec, pngCodec])
console.log(images.formats().join(', '))`,
        expected: 'The terminal prints `jpeg, png`.',
      },
      {
        id: 'imports',
        title: 'Choose the import for your app',
        text: 'Use `purejsimage` in Node.js to open a file by its path. In a browser bundle, import `createImageLibrary` from `purejsimage/browser` and open a `File` or `Blob`. The codec imports stay the same.',
        links: [{ href: '/codecs/', label: 'Check which formats each codec reads and writes' }],
      },
    ],
    related: ['formats', 'open'],
  },
  {
    id: 'first-image',
    title: 'Resize a JPEG file',
    summary: 'Resize a JPEG in Node.js and save a separate file up to 480 pixels wide.',
    runtime: 'Node.js',
    sections: [
      {
        id: 'sample',
        title: 'Start with a JPEG',
        text: 'In a new folder, run `npm install purejsimage@0.25.0` with Node.js 22 or newer. Save the sample as `photo.jpg` in that folder. The script writes to `thumb.jpg` and replaces any file with that name.',
        links: [photo],
      },
      {
        id: 'thumbnail',
        title: 'Resize and save',
        text: 'Save this as `resize.mjs`. Run `node resize.mjs` from the folder containing `photo.jpg`. Both file paths are relative to that folder.',
        code: `import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
await photo.autoOrient()
  .resize({ width: 480, withoutEnlargement: true })
  .jpeg({ quality: 82 })
  .toFile('thumb.jpg')`,
        expected:
          'Open `thumb.jpg`. The sample gives a 480 × 296 JPEG. The original stays 1400 × 864.',
      },
      {
        id: 'dimensions',
        title: 'Try a photo from your phone',
        text: 'Replace the sample with another JPEG. `autoOrient()` applies the camera orientation before resizing. Giving only a width keeps the proportions. With `withoutEnlargement: true`, a photo already 300 pixels wide stays 300 pixels wide.',
        links: [
          { href: '/blog/sideways-phone-photos/', label: 'Check a sideways or mirrored photo' },
        ],
      },
    ],
    related: ['open', 'auto-orient', 'resize', 'jpeg', 'to-file'],
  },
  {
    id: 'browser',
    title: 'Preview a JPEG in the browser',
    summary: 'Open a photo as a Blob and display a smaller copy without uploading it.',
    runtime: 'Browser',
    sections: [
      {
        id: 'setup',
        title: 'Serve the sample',
        text: 'Run `npm install purejsimage@0.25.0` in your web project. Serve the sample at `/photo.jpg` on the same site. For example, in Vite, save it as `public/photo.jpg`.',
        links: [photo],
      },
      {
        id: 'preview',
        title: 'Show the preview',
        text: 'Put this in a JavaScript module that your bundler loads on the page. Browsers can open a response body or a file the user selects. They cannot open a local disk path.',
        code: `import { createImageLibrary } from 'purejsimage/browser'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const response = await fetch('/photo.jpg')
if (!response.ok) throw new Error('Could not load photo.jpg')
const photo = await images.open(await response.blob())
const thumbnail = await photo.autoOrient()
  .resize({ width: 480, withoutEnlargement: true })
  .jpeg({ quality: 82 })
  .toBlob()

const preview = document.createElement('img')
preview.alt = 'Resized photo'
preview.src = URL.createObjectURL(thumbnail)
document.body.append(preview)`,
        expected:
          'The page shows the sample as a 480 × 296 image. The JPEG in `thumbnail` has the MIME type `image/jpeg`.',
      },
      {
        id: 'file-input',
        title: 'Use a file picker',
        text: 'Once the user selects a file, pass the `File` directly to `images.open()` in place of the fetched Blob. When you remove the preview, call `URL.revokeObjectURL(preview.src)` to release its URL.',
        links: [
          { href: '/compress-image-before-upload/#browser', label: 'Compress a selected file' },
          { href: '/compress-image-before-upload/#worker', label: 'Move resizing to a Web Worker' },
        ],
      },
    ],
    related: ['open', 'resize', 'to-blob'],
  },
  {
    id: 'nodejs',
    title: 'Resize a Node.js Buffer',
    summary:
      'Limit the size of a JPEG upload and return a thumbnail in memory for an HTTP response.',
    runtime: 'Node.js',
    sections: [
      {
        id: 'input',
        title: 'Try a local buffer',
        text: 'Use Node.js 22 or newer and run `npm install purejsimage@0.25.0`. Save the sample as `photo.jpg`. This example reads it into a `Buffer` so you can try the same code you would use for an upload.',
        links: [photo],
      },
      {
        id: 'buffer',
        title: 'Check the dimensions and encode the result',
        text: 'Save this as `upload.mjs` and run `node upload.mjs` in the same folder. The limits allow up to 5,000,000 input bytes and 12 million pixels. A small compressed file can still contain many pixels.',
        code: `import { readFile } from 'node:fs/promises'
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const upload = await readFile('photo.jpg')
const photo = await images.open(upload, {
  limits: { maxInputBytes: 5_000_000, maxPixels: 12_000_000 },
})
const upright = photo.autoOrient()
const { width, height } = await upright.metadata()
const thumbnail = await upright
  .resize({ width: 320, withoutEnlargement: true })
  .jpeg({ quality: 82 })
  .toBuffer()

console.log(width, height, thumbnail.length)`,
        expected:
          'The sample prints `1400 864 17812`. The first two numbers are the upright input dimensions. The last is the byte length of the 320 × 197 JPEG in `thumbnail`.',
      },
      {
        id: 'response',
        title: 'Connect the upload handler',
        text: 'Limit the request body before buffering it. Replace `readFile()` with the uploaded JPEG bytes from your handler. Send `thumbnail` as the response body with `Content-Type: image/jpeg`.',
        links: [{ href: '/guides/image-endpoints/', label: 'Build an HTTP image endpoint' }],
      },
    ],
    related: ['open', 'metadata', 'resize', 'to-buffer'],
  },
]

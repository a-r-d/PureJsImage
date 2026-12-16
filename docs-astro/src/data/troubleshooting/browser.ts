import type { Problem } from './types.ts'

const moduleSetup =
  'Run `npm install purejsimage@0.22.0` in a browser project with an ES module bundler. Run this code in the page entry module.'

export const browser: readonly Problem[] = [
  {
    id: 'vercel-413',
    title: 'How do I fix 413 FUNCTION_PAYLOAD_TOO_LARGE on Vercel?',
    keywords:
      'Vercel upload Next.js Sharp request body limit 4.5 MB 20 MiB HTTP 413 payload too large server action JPEG',
    answer:
      'If Vercel rejects the request before your function runs, resize the photo in the browser or upload the original directly to storage. Sharp inside the function never sees those bytes.',
    cause:
      'Vercel Functions accept 4.5 MB by default. A multipart body includes every field and file. Your framework, Server Action or handler can also impose a smaller limit.',
    steps: [
      'In the browser Network panel, check the failing URL, status, response code and request size. Compare a small JPEG with the failing upload. Look for a matching invocation in the function logs. If your own handler returned 413, check its byte and pixel limits.',
      'If you only need a preview, send the smaller JPEG below. For a form, replace the original field with `form.set("photo", file)`. Check that the form does not also send the original.',
      'If you need the original, have the server authorize a direct upload to storage. Send the resulting object key to the function. Verify access to that object before processing it.',
      'For eligible Node.js projects, Vercel also documents a 20 MiB public beta. It requires Fluid compute, Performance memory and `VERCEL_SUPPORT_LARGE_REQUEST_BODY=1` followed by a redeploy. Check the current plan requirements and middleware restrictions. Edge retains the 4.5 MB limit.',
    ],
    runtime: 'Browser',
    setup: `${moduleSetup} Serve the sample JPEG at \`/photo.jpg\`. This example prepares a request locally and sends nothing to Vercel.`,
    code: `import { createImageLibrary } from 'purejsimage/browser'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { encodeToSize } from 'purejsimage/encode-to-size'

const images = createImageLibrary([jpegCodec])
const source = await fetch('/photo.jpg')
if (!source.ok) throw new Error('Missing photo.jpg')
const original = await source.blob() // Use the selected File in your app
const photo = await images.open(original, {
  limits: { maxInputBytes: 12_000_000, maxPixels: 24_000_000 },
})
const preview = photo.autoOrient().resize({
  width: 1200, height: 1200, fit: 'inside', withoutEnlargement: true,
})
const result = await encodeToSize(preview.jpeg({ quality: 90 }), {
  maxBytes: 500_000, minQuality: 50, fallbackWidth: 640,
})
const file = new File([result.data], 'preview.jpg', { type: 'image/jpeg' })
const request = new Request('/api/thumbnail', { method: 'POST', body: file })
console.log(request.headers.get('content-type'), file.size <= 500_000)
// With the linked route installed, send it with await fetch(request)`,
    check:
      'Expect `image/jpeg true`. With the thumbnail route installed, send the request and check for 200. If encoding throws `LIMIT_EXCEEDED`, inspect the input limits and try a smaller output. Keep server checks in place.',
    links: [
      { href: '/guides/sharp-vercel/#jpeg', label: 'Add the Next.js thumbnail route' },
      { href: '/troubleshooting/http-413/', label: 'Measure multipart overhead' },
      {
        href: 'https://vercel.com/docs/functions/limitations#request-body-size',
        label: 'Check the current Vercel limits and beta conditions',
      },
      {
        href: 'https://vercel.com/docs/vercel-blob/client-upload',
        label: 'Upload directly to Vercel Blob',
      },
    ],
  },
  {
    id: 'sideways-phone-photo',
    title: 'Why does my phone photo turn sideways after resizing?',
    keywords: 'iPhone Android EXIF orientation rotated JPEG thumbnail upload portrait 90 degrees',
    answer:
      'Open the original JPEG and call `autoOrient()` before cropping or resizing. The resulting thumbnail has upright pixels, so it can display correctly even without the camera tag.',
    cause:
      'A phone can store a portrait sideways and leave a turn instruction in EXIF. A browser preview may follow that instruction. If a thumbnailer resizes the stored pixels and removes the tag, the thumbnail looks rotated.',
    steps: [
      'Compare the dimensions from `metadata()` before and after `autoOrient()`. A quarter turn swaps width and height.',
      'Measure the crop on the upright photo. If your input already came from an upright canvas, skip any manual rotation based on the original EXIF tag.',
      'Open the finished thumbnail and check an asymmetric detail. A mirror can put a subject on the wrong side without changing the dimensions.',
    ],
    runtime: 'Browser',
    setup: `${moduleSetup} Download the orientation 6 JPEG below and serve it at \`/fixtures/exif/orientation-6.jpg\`.`,
    code: `import { createImageLibrary } from 'purejsimage/browser'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const response = await fetch('/fixtures/exif/orientation-6.jpg')
if (!response.ok) throw new Error('Missing orientation-6.jpg')
const photo = await images.open(await response.blob())
const stored = await photo.metadata()
const jpeg = await photo.autoOrient().resize({ width: 192 })
  .jpeg({ quality: 85 }).toBlob()

const preview = new Image()
preview.src = URL.createObjectURL(jpeg)
await preview.decode()
URL.revokeObjectURL(preview.src)
document.body.append(preview)
console.log(stored.width, stored.height, preview.naturalWidth, preview.naturalHeight)`,
    check:
      'The console prints `256 384 192 128`. The thumbnail shows a yellow sun at the upper left and a sailboat at the lower right.',
    links: [
      { href: '/fixtures/exif/orientation-6.jpg', label: 'Orientation 6 JPEG' },
      { href: '/docs/api/auto-orient/', label: 'How autoOrient() handles mirrored photos' },
      { href: '/blog/sideways-phone-photos/', label: 'Crop an upright phone photo' },
    ],
  },
  {
    id: 'mirrored-canvas-crop',
    title: 'Why does Canvas crop the wrong part of a mirrored JPEG?',
    keywords:
      'Safari WebKit EXIF flip mirrored drawImage nine arguments crop rectangle preview incorrect area',
    answer:
      'For a crop at the original resolution, draw the whole upright image at `(-x, -y)` on a canvas the size of the crop. The canvas clips everything outside the box.',
    cause:
      'A preview and a source rectangle can use different coordinates. On Linux, Playwright WebKit 27.2 gave a different crop from the full upright JPEG in 18 of 24 tests with the nine-argument form of `drawImage()`. We have yet to verify that result on an iPhone.',
    steps: [
      'Convert the selection in the preview to whole pixels in the upright image. Account for any padding or cropping applied by CSS.',
      'Draw at a negative offset and compare the result with the same pixels on a full-size canvas. If you need a smaller output, scale the clipped canvas afterward.',
      'Repeat with both a mirrored image and a rotated image on your target device.',
    ],
    runtime: 'Browser',
    setup:
      'Download the orientation 2 JPEG below and serve it at `/fixtures/exif/orientation-2.jpg`. Run this in a browser module on the same site. No packages are needed.',
    code: `const image = new Image()
image.src = '/fixtures/exif/orientation-2.jpg'
await image.decode()

function crop(x, y, width, height) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas 2D unavailable')
  ctx.drawImage(image, -x, -y)
  return canvas
}

document.body.append(crop(0, 0, 96, 96))`,
    check:
      'The 96 × 96 crop contains the yellow sun. If the image itself looks mirrored before cropping, check the orientation of the source first.',
    links: [
      { href: '/fixtures/exif/orientation-2.jpg', label: 'Mirrored orientation 2 JPEG' },
      {
        href: '/blog/browser-exif-orientation/#canvas-crop',
        label: 'Compare all 24 crops by browser',
      },
      { href: '/exif-orientation-test/#samples', label: 'Download all eight orientations' },
    ],
  },
  {
    id: 'transparent-png-black',
    title: 'Why does my transparent PNG turn black when I save a JPEG?',
    keywords:
      'black background dark edges outline halo white logo transparency PNG JPEG JPG alpha flatten canvas',
    answer:
      'JPEG cannot store transparency. Blend the original PNG onto a solid color with `jpeg({ background: "#ffffff" })` for white, or keep the result as PNG if the background must show through.',
    cause:
      'A transparent pixel can contain black RGB values. When an exporter drops alpha, those hidden colors become visible. Partly transparent pixels along the edge can leave a dark outline.',
    steps: [
      'Start from the original transparent image. An opaque JPEG has already lost the alpha values.',
      'Choose the background your viewer will use and apply it during JPEG encoding. A CSS background changes how the canvas looks on the page only.',
      'Inspect the corners and the antialiased edges against the page background.',
    ],
    runtime: 'Browser',
    setup: `${moduleSetup} It creates a transparent PNG with a blue center for the test.`,
    code: `import { createImageLibrary } from 'purejsimage/browser'
import { pngCodec } from 'purejsimage/codecs/png'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([pngCodec, jpegCodec])
const canvas = document.createElement('canvas')
canvas.width = canvas.height = 96
const ctx = canvas.getContext('2d')
if (!ctx) throw new Error('Canvas 2D unavailable')
ctx.fillStyle = 'blue'
ctx.fillRect(24, 24, 48, 48)

const png = await images.fromCanvas(canvas).png().toBlob()
const logo = await images.open(png)
const jpeg = await logo.jpeg({ background: '#ffffff' }).toBlob()
const saved = await images.open(jpeg)
const pixels = await saved.toImageData()
console.log(jpeg.type, ...pixels.data.slice(0, 4))`,
    check:
      'The console shows `image/jpeg` and a white, opaque corner. The first three bytes should each be near 255 and the fourth should be 255.',
    links: [
      { href: '/blog/transparent-png-to-jpeg/', label: 'Compare three logo backgrounds' },
      { href: '/tools/alpha-debugger/', label: 'Read the alpha values along an edge' },
      { href: '/docs/api/jpeg/', label: 'Choose a JPEG background and quality' },
    ],
  },
  {
    id: 'canvas-webp-fallback',
    title: 'Why does canvas.toBlob() give me PNG when I ask for WebP?',
    keywords:
      'image/png image/webp mime type unsupported browser Safari toBlob format fallback canvas convert',
    answer:
      'Check the returned `Blob.type`. If the browser cannot export the requested format, Canvas can return PNG. When the output must be WebP, use an explicit WebP encoder on the original canvas.',
    cause:
      'A browser can display WebP without offering a WebP encoder through Canvas. Renaming the result to `.webp` leaves the original file contents intact.',
    steps: [
      'Request `image/webp` and inspect the result before assigning a filename. A null result means the browser failed to create a file.',
      'Keep the native output if its type is correct. Otherwise take a snapshot of the readable 2D canvas and encode it as WebP.',
      'Reopen the resulting bytes to verify both the file format and dimensions.',
    ],
    runtime: 'Browser',
    setup: `${moduleSetup} The example draws a small rectangle and tries the browser encoder first.`,
    code: `import { createImageLibrary } from 'purejsimage/browser'
import { webpCodec } from 'purejsimage/codecs/webp'

const images = createImageLibrary([webpCodec])
const canvas = document.createElement('canvas')
canvas.width = 64
canvas.height = 32
const ctx = canvas.getContext('2d')
if (!ctx) throw new Error('Canvas 2D unavailable')
ctx.fillRect(8, 8, 48, 16)

const native = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp'))
const output = native?.type === 'image/webp'
  ? native
  : await images.fromCanvas(canvas).webp({ lossless: true }).toBlob()
const saved = await images.open(output)
const { mimeType, width, height } = await saved.metadata()
console.log(native?.type, mimeType, width, height)`,
    check:
      'The first value depends on the browser. The final three values should be `image/webp 64 32`. To test the fallback on a browser with WebP support, change only the requested type in `canvas.toBlob()` to `image/png`.',
    links: [
      { href: '/docs/api/from-canvas/', label: 'Read pixels from a canvas' },
      { href: '/tools/browser-image-test/', label: 'Test what this browser can save' },
      { href: '/docs/api/webp/', label: 'Choose lossy or lossless WebP' },
    ],
  },
  {
    id: 'tainted-canvas',
    title: 'Why does exporting a canvas throw SecurityError?',
    keywords:
      'tainted canvases may not be exported getImageData SecurityError CORS cross-origin fromCanvas UNSUPPORTED_OPERATION could not read canvas pixels',
    answer:
      'Set `image.crossOrigin = "anonymous"` before setting `image.src`, and make sure the image server allows your origin. Redraw the image on a fresh canvas before reading or exporting it.',
    cause:
      'A page can display an image from another site without permission to read its pixels. Drawing that image can taint the entire canvas. The browser blocks readback, and `fromCanvas()` reports `UNSUPPORTED_OPERATION` when it cannot read the pixels.',
    steps: [
      'Start with a same-origin JPEG as a control. Then try your remote URL with `crossOrigin` set before loading.',
      'If the remote image fails to load, inspect its response in the Network panel. For an anonymous request, the server must allow the page origin with `Access-Control-Allow-Origin` or allow all origins for a public resource.',
      'If you cannot change that server, use a local file selected by the user or an image you can host on your own site. A different encoder cannot grant read permission.',
    ],
    runtime: 'Browser',
    setup:
      'Serve the sample JPEG at `/photo.jpg` and load this as a browser module on the same site. No packages are needed.',
    code: `const image = new Image()
image.crossOrigin = 'anonymous'
image.src = '/photo.jpg'
await image.decode()

const canvas = document.createElement('canvas')
canvas.width = 80
canvas.height = 49
const ctx = canvas.getContext('2d')
if (!ctx) throw new Error('Canvas 2D unavailable')
ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
const output = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
if (!output) throw new Error('PNG export failed')
console.log(output.type, output.size > 0)`,
    check:
      'The control prints `image/png true`. A permitted remote image gives the same result. If a fresh canvas works but the original fails, check every other image drawn into the original.',
    links: [
      { href: '/docs/api/from-canvas/', label: 'Read a 2D canvas with PureJsImage' },
      { href: '/docs/browser/', label: 'Use a file from the browser instead' },
    ],
  },
  {
    id: 'stale-preview',
    title: 'Why does the previous photo reappear after I pick a new one?',
    keywords:
      'race condition stale preview freeze slow UI thread web worker AbortController cancel resize image upload second selection',
    answer:
      'Cancel the previous resize when a new file arrives. Check the signal again before updating the preview. Use a Web Worker so a large resize leaves the file picker responsive.',
    cause:
      'Changing the selected file leaves the first request running. An older result can replace the new preview, and a busy main thread can delay the next selection.',
    steps: [
      'Keep one worker client for the picker. Give each selection its own `AbortController` and pass the signal to `run()`.',
      'Abort the old request before starting the new one. Ignore a canceled result, but report errors from the current request.',
      'Close the client when the picker goes away. Set `autoOrient: true` to apply the camera orientation before resizing phone photos.',
    ],
    runtime: 'Browser',
    setup:
      'Run `npm install purejsimage@0.22.0` and `npm install -D esbuild`. Save the code as `demo.js` and run `npx esbuild demo.js --bundle --format=esm --outfile=preview.js`. Serve the bundle and sample JPEG at `/preview.js` and `/photo.jpg`. Load `<script type="module" src="/preview.js"></script>` in the page.',
    code: `import { createImageLibrary } from 'purejsimage/browser'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { createImageWorker, serveImageWorker } from 'purejsimage/worker'

if (typeof document === 'undefined') {
  serveImageWorker(createImageLibrary([jpegCodec]), {
    limits: { maxPixels: 12_000_000, maxInputBytes: 12_000_000 },
  })
} else {
  const client = createImageWorker(() => new Worker(import.meta.url, { type: 'module' }))
  let current
  async function preview(file, width) {
    current?.abort()
    const controller = new AbortController()
    current = controller
    const { signal } = controller
    try {
      const bytes = await client.run(file, {
        format: 'jpeg', autoOrient: true, resize: { width }, quality: 80,
      }, { signal })
      if (!signal.aborted) console.log('Preview', width, bytes.byteLength)
    } catch (error) {
      if (!signal.aborted) throw error
    }
  }

  try {
    const response = await fetch('/photo.jpg')
    if (!response.ok) throw new Error('Missing photo.jpg')
    const file = await response.blob()
    await Promise.all([preview(file, 700), preview(file, 350)])
  } finally {
    client.close()
  }
}`,
    check:
      'Only the 350-pixel request should print a result. The sample prints `Preview 350 20480` with the pinned package and `Preview 350 20537` with the current source. The last number is the JPEG size in bytes. In your picker, update the preview where the example logs that result.',
    links: [
      { href: '/docs/workers/', label: 'Run a resize off the main thread' },
      {
        href: '/guides/react-image-upload/#worker',
        label: 'Handle orientation in a React upload worker',
      },
    ],
  },
  {
    id: 'wrong-rgba-colors',
    title: 'Why are my raw RGBA colors reversed or too dark?',
    keywords:
      'BGRA RGBA8 red blue channels swapped wrong colors stride premultiplied alpha transparent ImageData Uint8Array',
    answer:
      'Check the byte order and the alpha convention at the source. For `rgba8`, supply red, green, blue and alpha in that order. Set `alpha: "premultiplied"` only when the source already multiplied the color channels by opacity.',
    cause:
      'A BGRA source puts blue in the first byte. Reading it as red swaps those colors. Premultiplied colors look dark when the display applies opacity a second time.',
    steps: [
      'Use a pixel whose color you know. In straight RGBA, half-transparent red is `[255, 0, 0, 128]`. Premultiplied RGBA stores it as `[128, 0, 0, 128]`.',
      'If the source is BGRA, swap the first and third bytes of each pixel. For rows with padding, pass the source row length in bytes as `stride`.',
      'Check the array before painting. Canvas can round translucent samples. When the source is already a browser `ImageData`, use `fromImageData()` directly.',
    ],
    runtime: 'Browser',
    setup: `${moduleSetup} It starts with two pixels in premultiplied BGRA order.`,
    code: `import { createImageLibrary } from 'purejsimage/browser'

const images = createImageLibrary([])
const bgra = Uint8Array.of(0, 0, 128, 128, 255, 0, 0, 255)
const rgba = bgra.slice()
for (let i = 0; i < rgba.length; i += 4) {
  rgba[i] = bgra[i + 2]
  rgba[i + 2] = bgra[i]
}

const image = images.fromRaw(rgba, {
  width: 2, height: 1, format: 'rgba8', alpha: 'premultiplied',
})
const pixels = await image.toImageData()
console.log(...pixels.data)`,
    check:
      'The console prints `255 0 0 128 0 0 255 255`. The first pixel is half-transparent red and the second is opaque blue.',
    links: [
      { href: '/raw-pixels/#buffers', label: 'Check channel order, stride and alpha' },
      { href: '/docs/api/from-image-data/', label: 'Use browser ImageData directly' },
    ],
  },
]

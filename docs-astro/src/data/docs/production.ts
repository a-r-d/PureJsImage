import type { Chapter } from './types.ts'

const sample = {
  href: '/assets/readme/whole-slide-viewer.jpg',
  label: 'Sample JPEG (1400 × 864)',
}

export const production: readonly Chapter[] = [
  {
    id: 'memory',
    title: 'Plan memory for JPEG thumbnails',
    summary:
      'Resize the original JPEG before asking for pixels. You can check the buffers a thumbnail needs and reject a job that exceeds your budget.',
    runtime: 'Node.js',
    sections: [
      {
        id: 'rows',
        title: 'Keep the original file as input',
        text: 'A 4000 × 3000 photo occupies 48 million bytes as RGBA8 pixels. Calling `toRaw()` first allocates that full image. For a typical baseline JPEG, PureJsImage can decode a strip of rows, resize them and reuse the space. A progressive JPEG also needs to retain coefficients between scans.',
      },
      {
        id: 'budget',
        title: 'Check and enforce an 8 MiB budget',
        text: 'Run `npm install purejsimage@0.24.0` and save the sample as `photo.jpg`. Save this as `budget.mjs` and run `node budget.mjs`. The alpha `explainImage()` API shows the plan. Use `encodeWithBudget()` to enforce the limit during encoding.',
        links: [sample],
        code: `import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { explainImage } from 'purejsimage/evidence'
import { encodeWithBudget } from 'purejsimage/variants'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
const preview = photo.autoOrient()
  .resize({ width: 350, withoutEnlargement: true })
  .jpeg({ quality: 80 })

const budget = { maxWorkingBytes: 8 * 1024 * 1024 }
const { workingMemory } = await explainImage(preview, budget)
console.log(workingMemory.requiredBytes, workingMemory.fits)
if (workingMemory.fits) {
  const bytes = await encodeWithBudget(preview, budget)
  console.log(bytes.byteLength)
}`,
        expected:
          'With 0.24.0, the sample prints `4581708 true` for the buffers, then `20480` for the encoded JPEG. Change 8 to 4 and it prints `4581708 false` and skips the encode.',
      },
      {
        id: 'capacity',
        title: 'Leave room for the rest of the app',
        text: 'This budget covers managed buffers for one single-threaded JPEG resize with optional orientation and JPEG output. The decoder needs at least 2 MiB to inspect the header. Your input buffer, JavaScript objects and other requests also use memory. Measure peak process memory (RSS) with the number of photos you expect to process at once.',
        links: [
          { href: '/api/#entry-evidence', label: 'Check which JPEG operations support a budget' },
          {
            href: '/guides/upgrade-from-0-17/#memory',
            label: 'Compare memory use on a large photo',
          },
        ],
      },
    ],
    related: ['open', 'resize', 'jpeg', 'to-raw'],
  },
  {
    id: 'input-limits',
    title: 'Set limits for image uploads',
    summary:
      'Limit the request body before reading it into memory. Then check the image dimensions and decoded size before processing the upload.',
    runtime: 'Node.js',
    sections: [
      {
        id: 'body',
        title: 'Count uploaded bytes as they arrive',
        text: 'Set a request limit in your server or upload handler. A small JPEG can expand into millions of pixels, so use a separate pixel limit too. If you pass an existing Buffer to `open()`, your app has already allocated that memory.',
      },
      {
        id: 'policy',
        title: 'Accept JPEGs up to 12 megapixels',
        text: 'These are example settings for a photo service. Run `npm install purejsimage@0.24.0`, save the sample as `photo.jpg` and run this file with `node inspect.mjs`. Read `metadata()` to check the header. A damaged file can still fail later when the decoder reads the pixels.',
        links: [sample],
        code: `import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg', {
  limits: {
    maxInputBytes: 12_000_000,
    maxWidth: 6000,
    maxHeight: 6000,
    maxPixels: 12_000_000,
    maxDecodedBytes: 48_000_000,
    maxFrames: 1,
  },
})
const { format, width, height } = await photo.metadata()
console.log(format, width, height)`,
        expected:
          'The sample prints `jpeg 1400 864`. Its 1,209,600 pixels exceed a lower `maxPixels` setting of 1,000,000, which raises `LIMIT_EXCEEDED`.',
      },
      {
        id: 'defaults',
        title: 'Choose limits for your service',
        text: 'The library defaults allow 128 MiB of input, 268,435,456 pixels and 1 GiB of decoded bytes. `maxDecodedBytes` checks the size of the decoded pixels. Decoder tables, intermediate buffers and the output can use more memory. A small output resize still has to pass the source checks.',
        links: [
          { href: '/api/#limits', label: 'Review all limit defaults' },
          { href: '/docs/memory/', label: 'Budget for a JPEG resize' },
          { href: '/docs/errors/', label: 'Handle rejected uploads' },
        ],
      },
    ],
    related: ['open', 'metadata', 'resize'],
  },
  {
    id: 'errors',
    title: 'Handle image errors',
    summary:
      'Catch errors around the whole job, from opening the input through writing the result. Use the error code to decide what to do next.',
    runtime: 'Node.js',
    sections: [
      {
        id: 'catch',
        title: 'Reject a photo over the pixel limit',
        text: 'Run `npm install purejsimage@0.24.0` and save the sample as `photo.jpg`. Run this example with `node check.mjs`. It deliberately sets the limit below the sample size. Import `ImageError` and `createImageLibrary` from the same entry point.',
        links: [sample],
        code: `import { createImageLibrary, ImageError } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
try {
  const photo = await images.open('photo.jpg', {
    limits: { maxPixels: 1_000_000 },
  })
  const bytes = await photo.resize({ width: 350 }).jpeg().toBuffer()
  console.log(bytes.byteLength)
} catch (error) {
  if (!(error instanceof ImageError)) throw error
  if (error.code !== 'LIMIT_EXCEEDED') throw error
  console.log('Choose a smaller image.')
}`,
        expected:
          'The sample prints `Choose a smaller image.` Other errors reach the caller, so a missing input file can be diagnosed separately.',
      },
      {
        id: 'retry',
        title: 'Decide when to retry',
        text: 'For `TRUNCATED_INPUT`, check that the upload finished before asking for the file again. For `INVALID_INPUT`, check your options as well as the file. For `LIMIT_EXCEEDED`, identify the limit that stopped the job before changing it. Retrying the same bytes with the same settings will usually fail again.',
      },
      {
        id: 'support',
        title: 'Check the format and the requested operation',
        text: 'For `UNSUPPORTED_FORMAT`, check the actual file format and the codecs you registered. For `UNSUPPORTED_OPERATION`, the requested feature may be unavailable even when the library recognizes the file. Offer a supported conversion or ask for a different export.',
        links: [
          { href: '/troubleshooting/', label: 'Find a fix by error message or symptom' },
          { href: '/codecs/', label: 'Check format support' },
          { href: '/docs/input-limits/', label: 'Choose upload limits' },
        ],
      },
    ],
    related: ['open', 'formats', 'to-buffer'],
  },
  {
    id: 'workers',
    title: 'Resize photos in a Web Worker',
    summary:
      'Move image processing off the page so the file picker stays responsive. Reuse one dedicated worker for repeated jobs and cancel previews you no longer need.',
    runtime: 'Browser',
    sections: [
      {
        id: 'setup',
        title: 'Load one module in two places',
        text: 'Run `npm install purejsimage@0.24.0` and `npm install -D esbuild`. Save the example as `demo.js` and run `npx esbuild demo.js --bundle --format=esm --outfile=worker-demo.js`. Serve the bundle and the sample JPEG as `/worker-demo.js` and `/photo.jpg` on the same development server.',
        links: [sample],
      },
      {
        id: 'run',
        title: 'Transfer the JPEG and receive the thumbnail',
        text: 'Add `<script type="module" src="/worker-demo.js"></script>` to your page. The page starts a worker from the same URL. Only the worker processes the image. It checks the pixel count and stops writing if the output exceeds 500,000 bytes.',
        code: `import { createImageLibrary } from 'purejsimage/browser'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { createImageWorker, serveImageWorker } from 'purejsimage/worker'

const maxInputBytes = 12_000_000

if (typeof document === 'undefined') {
  serveImageWorker(createImageLibrary([jpegCodec]), {
    limits: { maxInputBytes, maxPixels: 12_000_000 },
    maxOutputBytes: 500_000,
  })
} else {
  const client = createImageWorker(
    () => new Worker(import.meta.url, { type: 'module' }),
    { maxInputBytes, maxQueuedJobs: 0 },
  )
  try {
    const response = await fetch('/photo.jpg')
    if (!response.ok) throw new Error('Could not load photo.jpg')
    const input = await response.arrayBuffer()
    const bytes = await client.run(input, {
      format: 'jpeg',
      resize: { width: 350, withoutEnlargement: true },
      quality: 80,
    }, { transfer: true })
    console.log(bytes.byteLength)
  } finally {
    client.close()
  }
}`,
        expected:
          'The browser console prints the JPEG size in bytes, `20480` with 0.24.0 or `20537` with the current source. The returned Uint8Array contains a 350 × 216 JPEG. The original ArrayBuffer detaches as soon as the client accepts the job.',
      },
      {
        id: 'phone',
        title: 'Check orientation before resizing phone photos',
        text: 'The sample JPEG is already upright. For phone photos, set `autoOrient: true` in the job options to apply EXIF orientation before cropping or resizing.',
        links: [
          {
            href: '/guides/react-image-upload/#worker',
            label: 'Use a separate worker for phone photos',
          },
        ],
      },
      {
        id: 'lifecycle',
        title: 'Handle another selection',
        text: 'For a file picker, keep the client until the picker closes. Pass an AbortController’s `signal` in the third argument to `run()`. Abort the previous job before starting its replacement. With `maxQueuedJobs: 0`, a second job while the first is active raises `LIMIT_EXCEEDED`. Omit `transfer` if you still need the original bytes.',
        links: [{ href: '/api/#entry-worker', label: 'Review worker inputs and progress events' }],
      },
    ],
    related: ['open', 'resize', 'jpeg'],
  },
]

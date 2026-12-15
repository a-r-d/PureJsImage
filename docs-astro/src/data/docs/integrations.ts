import type { Chapter } from './types.ts'

export const integrations: readonly Chapter[] = [
  {
    id: 'integrations',
    title: 'Use PureJsImage in a web app',
    summary:
      'Resize in the browser to send fewer bytes. Resize on the server when you need the original or want every client to get the same thumbnail. For photos that ship with your site, generate the sizes at build time when possible.',
    sections: [
      {
        id: 'packages',
        title: 'Try a package in an existing app',
        text: 'Choose the tool your app already uses. Each guide shows the installation command, a working example and the default settings. Installing the core library alone leaves out the integrations and their frameworks.',
        links: [
          { href: '/integrations/', label: 'Compare integrations and core examples' },
          { href: '/integrations/jimp-webp/', label: 'Read and write WebP in Jimp' },
          { href: '/integrations/express/', label: 'Validate a Multer upload in Express' },
          { href: '/integrations/uppy/', label: 'Enforce an upload byte limit in Uppy' },
          { href: '/integrations/node-red/', label: 'Process images in Node-RED' },
          { href: '/integrations/webpack/', label: 'Set a JPEG size limit in webpack' },
          { href: '/integrations/vite/', label: 'Compress JPEGs during a Vite build' },
          { href: '/integrations/astro/', label: 'Serve JPEG thumbnails on demand in Astro' },
        ],
      },
      {
        id: 'react',
        title: 'Preview the upload in React',
        text: 'Read the selected File and let a Web Worker resize it. Show a preview of the returned JPEG and submit that same File. The file input still holds the original. If your form has a 500 KB limit, leave room for multipart headers or send the JPEG directly if your server accepts it.',
        links: [
          {
            href: '/guides/react-image-upload/#try',
            label: 'Try the React picker at three size limits',
          },
          {
            href: '/guides/react-image-upload/#upload',
            label: 'Send a File or replace a form field',
          },
          {
            href: '/recipes/upload.md',
            label: 'Browser upload with a 500 KB JPEG limit (Markdown)',
          },
        ],
      },
      {
        id: 'endpoint',
        title: 'Return a thumbnail from Express or Next.js',
        text: 'Start with the shared JPEG handler. In Express, register the route before middleware that consumes the body. In the Next.js App Router, put the POST handler in `app/api/thumbnail/route.ts`. Both examples accept up to 2,000,000 bytes and 4 million pixels. Send the JPEG itself with `Content-Type: image/jpeg`. A multipart form gets HTTP 415.',
        links: [
          {
            href: '/guides/image-endpoints/#run',
            label: 'Run the local server and send a sample with curl',
          },
          { href: '/guides/image-endpoints/#handler', label: 'Limit incoming bytes and pixels' },
          { href: '/guides/image-endpoints/#express', label: 'Mount the Express route' },
          { href: '/guides/image-endpoints/#nextjs', label: 'Add a Next.js route on Vercel' },
          { href: '/guides/image-endpoints/#errors', label: 'Diagnose HTTP 400, 413, 415 and 422' },
        ],
      },
      {
        id: 'workers',
        title: 'Resize uploads in Cloudflare Workers',
        text: 'Use `purejsimage/browser` in the Worker to process bytes without Node.js file APIs. Run the same thumbnail request locally with Wrangler. Check CPU time and memory with your largest accepted uploads on your target plan. A browser Web Worker solves a different problem by keeping the file picker responsive.',
        links: [
          {
            href: '/guides/image-endpoints/#workers',
            label: 'Connect a Cloudflare Worker to the JPEG handler',
          },
          { href: '/guides/upgrade-from-0-17/#limit', label: 'Cap a Worker response at 100 KB' },
          {
            href: '/guides/react-image-upload/#worker',
            label: 'Move compression off the browser UI thread',
          },
        ],
      },
      {
        id: 'astro',
        title: 'Choose when Astro generates thumbnails',
        text: 'Keep Sharp at build time if your static pages already work. If the deployed Node server blocks native addons, configure a separate runtime service for on-demand pages. The example accepts one local JPEG at widths of 160 and 320 pixels. Test the built server because the development server uses the build service.',
        links: [
          {
            href: '/guides/astro-image-service/#config',
            label: 'Split the build and runtime services',
          },
          {
            href: '/guides/astro-image-service/#runtime',
            label: 'Serve the two sizes with getImage()',
          },
          {
            href: '/guides/astro-image-service/#limits',
            label: 'Check which requests the service rejects',
          },
        ],
      },
    ],
    related: ['open', 'resize', 'encode-to-size', 'to-blob', 'to-uint8-array'],
  },
  {
    id: 'migration',
    title: 'Move from Jimp, Sharp or image-js',
    summary:
      'Start with one job, such as making an avatar. Keep the old output for comparison and change only the steps that solve your problem.',
    sections: [
      {
        id: 'jimp',
        title: 'Move the thumbnail step out of Jimp',
        text: 'If the original photo is large, pass the encoded file or Buffer directly to `images.open()` before Jimp creates a full bitmap. Replace `cover()` with `resize()` using `fit: "cover"`. Chain the calls because each returns a new image. If you need a Jimp plugin first, pass its bitmap to `fromRaw()` and keep that part of the app.',
        links: [
          { href: '/guides/migrate-from-jimp/#avatar', label: 'Compare the two avatar functions' },
          { href: '/recipes/jimp.md', label: 'Make a 128 × 128 avatar (Markdown)' },
          { href: '/guides/migrate-from-jimp/#bitmap', label: 'Use an existing Jimp bitmap' },
          { href: '/guides/jimp-webp/#format', label: 'Keep Jimp and add WebP' },
        ],
      },
      {
        id: 'sharp',
        title: 'Replace Sharp for a JPEG preview',
        text: 'Use `autoOrient()` before resizing. To keep small inputs at their original size, combine `fit: "inside"` with `withoutEnlargement: true`. If the caller uses Sharp’s `resolveWithObject`, read the planned dimensions with `metadata()` and the byte count from the finished output. Keep Sharp when you need its Node stream interface or its automatic crop strategies.',
        links: [
          { href: '/guides/migrate-from-sharp/#calls', label: 'Translate common Sharp calls' },
          { href: '/recipes/sharp.md', label: 'Return JPEG bytes and an info object (Markdown)' },
          { href: '/guides/migrate-from-sharp/#verify', label: 'Compare small and rotated inputs' },
          {
            href: '/blog/sharp-aws-lambda/#sharp',
            label: 'Check the Lambda ZIP before replacing Sharp',
          },
        ],
      },
      {
        id: 'image-js',
        title: 'Export a preview after analysis in image-js',
        text: 'Keep segmentation and measurements in image-js. For an image-js 1.7.0 image, check `image.colorModel` and read `{ data, width, height, bitDepth }` from `image.getRawImage()`. Pass the typed array to `images.fromRaw(data, { width, height, format })`. For 8-bit GREY, RGB or RGBA, choose `gray8`, `rgb8` or `rgba8`. For 16-bit samples use a Uint16Array and the matching `gray16`, `rgb16` or `rgba16`. A packed binary mask needs unpacking first.',
        links: [
          { href: '/raw-pixels/#rgba-to-png', label: 'Save a typed array as PNG' },
          { href: '/raw-pixels/#buffers', label: 'Check row stride, types and ownership' },
          {
            href: '/docs/api/convert-pixel-format/',
            label: 'Choose an output depth or alpha policy',
          },
        ],
      },
      {
        id: 'compare',
        title: 'Check the result before switching',
        text: 'Try a rotated phone photo, a small upload and a transparent logo. Decode each result and check dimensions, subject position and background. Measure output bytes separately because JPEG quality numbers vary between encoders. If memory or speed drove the switch, measure both versions with the same inputs and concurrency.',
        links: [
          { href: '/exif-orientation-test/#compare', label: 'Test all eight EXIF orientations' },
          {
            href: '/blog/transparent-png-to-jpeg/#black',
            label: 'Fix a black background after JPEG conversion',
          },
          {
            href: '/blog/javascript-image-processing-benchmarks-2026/#measurements',
            label: 'Compare JPEG timings and peak memory',
          },
        ],
      },
    ],
    related: ['open', 'from-raw', 'auto-orient', 'resize', 'metadata'],
  },
  {
    id: 'lambda',
    title: 'Make JPEG thumbnails on AWS Lambda',
    summary:
      'Test a JPEG thumbnail handler locally, then package it as a single JavaScript file. The local test needs no AWS account.',
    sections: [
      {
        id: 'choose',
        title: 'Decide whether to replace Sharp',
        text: 'If Lambda fails while loading Sharp, check whether the ZIP or layer contains the Linux builds of Sharp and libvips for the function’s architecture. Fixing the package may be enough. Try PureJsImage when you only need JPEG previews and want one JavaScript bundle for x64 and ARM64.',
        links: [
          {
            href: '/blog/sharp-aws-lambda/#sharp',
            label: 'Fix linux-x64 and linux-arm64 load errors',
          },
          { href: '/blog/sharp-aws-lambda/#choice', label: 'Decide when to keep Sharp' },
        ],
      },
      {
        id: 'event',
        title: 'Match the handler to your input',
        text: 'For direct invocation the example takes a JSON object with a `jpegBase64` string and returns the same shape. Send standard base64 without a data URL prefix. The handler accepts a JPEG up to 3,000,000 bytes and 12 million pixels. For an S3 notification, read the object with a download limit first and pass the bytes to the thumbnail function.',
        links: [
          { href: '/blog/sharp-aws-lambda/#handler', label: 'Inspect the event and size checks' },
          { href: '/recipes/lambda.md', label: 'Run a direct invocation locally (Markdown)' },
          { href: '/recipes/thumbnail.md', label: 'Resize a downloaded Buffer (Markdown)' },
        ],
      },
      {
        id: 'zip',
        title: 'Test the archive before deploying',
        text: 'Build the Node.js 24 example with esbuild. Put `index.mjs` at the root of the ZIP and set the handler to `index.handler`. Unpack the ZIP in a fresh directory outside the project so local dependencies cannot hide a missing file. Run it with the sample JPEG and inspect `thumb.jpg`.',
        expected: 'The 1400 × 864 sample produces an upright 320 × 197 JPEG.',
        links: [
          {
            href: '/blog/sharp-aws-lambda/#zip',
            label: 'Build the ZIP and test the extracted handler',
          },
          { href: '/assets/readme/whole-slide-viewer.jpg', label: 'Get the sample JPEG' },
        ],
      },
      {
        id: 'memory',
        title: 'Size the function with your own photos',
        text: 'Compare cold and warm calls at the same memory setting. Include progressive JPEGs and photos that need a quarter turn. Leave room for the event, the decoded base64 bytes and the encoded response. A local run checks output and packaging. Measure actual duration and peak memory on Lambda before choosing a memory setting.',
        links: [
          { href: '/guides/#lambda', label: 'Compare memory settings and temporary storage' },
          { href: '/performance/#lambda', label: 'Review the Lambda measurements' },
        ],
      },
    ],
    related: ['open', 'auto-orient', 'resize', 'jpeg', 'to-buffer'],
  },
]

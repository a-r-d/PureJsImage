import { docsVersion } from '../docs/catalog.ts'
import type { Problem } from './types.ts'

export const deployment: readonly Problem[] = [
  {
    id: 'sharp-linux-x64',
    title: 'How do I fix “Could not load the "sharp" module using the linux-x64 runtime”?',
    keywords:
      'sharp not working on Vercel Node.js Linux x86_64 optional dependency Cannot find module libvips ERR_DLOPEN_FAILED npm ci',
    answer:
      'Run the checks below where the app fails. On Linux x64 with glibc, Sharp needs a matching native addon and libvips. On Alpine, check for the musl packages instead.',
    cause:
      'Node can find the JavaScript package even when its native files are missing. A lockfile created on another platform, an install that skips optional dependencies or a bundler that only copies JavaScript can produce the same error.',
    steps: [
      'Run the first two commands in the app directory. If `require.resolve` fails, add `sharp` as a direct dependency of the app that imports it. If the app runs in an Edge runtime, move the Sharp call to Node.js.',
      'For a Linux x64 glibc target, look for both `@img/sharp-linux-x64` and `@img/sharp-libvips-linux-x64` in a Sharp 0.35 install. An ARM64 target needs the corresponding arm64 packages. Check your actual deployment architecture.',
      'In a clean build directory on the target platform, run `npm ci --include=optional` with the project lockfile. If the target packages are absent from the lockfile, review the cross-platform install notes below and correct the lockfile before building again.',
      'Repeat the last command in the final deployment directory. If it only fails after bundling, inspect which files made it into the function. Marking Sharp external still leaves Node responsible for loading those files.',
    ],
    runtime: 'Terminal',
    setup:
      'Use Node.js 24 and npm in the app that uses Sharp. The test creates a small image in memory.',
    code: `node -p "process.platform + ' ' + process.arch"
node -p "require.resolve('sharp')"
npm ls sharp @img/sharp-linux-x64 @img/sharp-libvips-linux-x64
node -e "const sharp = require('sharp')
sharp({ create: { width: 8, height: 6, channels: 3, background: 'red' } })
  .resize(4).jpeg().toBuffer({ resolveWithObject: true })
  .then(({ info }) => console.log(sharp.versions.vips, info.width, info.height))"`,
    check:
      'The last line should print a libvips version followed by `4 3`. If it works but a real image fails in the same process, try a known JPEG and check the failing file’s format.',
    links: [
      { href: '/guides/sharp-vercel/#trace', label: 'Inspect a Next.js route on Vercel' },
      { href: '/troubleshooting/sharp-docker-alpine/', label: 'Build for Alpine Linux' },
      { href: '/blog/sharp-aws-lambda/#sharp', label: 'Check a Lambda ZIP or layer' },
      {
        href: 'https://sharp.pixelplumbing.com/install/#cross-platform',
        label: 'Sharp cross-platform installs',
      },
    ],
  },
  {
    id: 'sharp-docker-alpine',
    title: 'Why does Sharp fail in a Docker image based on Alpine Linux?',
    keywords:
      'linuxmusl-x64 linuxmusl-arm64 node alpine Dockerfile musl glibc libvips-cpp.so cannot open shared object file native dependencies',
    answer:
      'Install dependencies inside a stage that matches the final image’s CPU and C library. Alpine uses musl. A Debian build can leave you with a glibc binary for the same CPU.',
    cause:
      'Copying `node_modules` from the host or from a different build stage also copies the native binaries. A bind mount can hide a working container install when you start the app.',
    steps: [
      'Check the final FROM line and the target CPU. On Alpine x64, Sharp 0.35 uses `@img/sharp-linuxmusl-x64` and `@img/sharp-libvips-linuxmusl-x64`. On ARM64 the suffix is `linuxmusl-arm64`.',
      'Put `node_modules` in `.dockerignore`. For an npm app, copy its manifest and lockfile into the target stage and run `npm ci --omit=dev --include=optional` there. Declare Sharp in production dependencies.',
      'If you build for several CPUs, run the native install for each target. Copy compiled app code separately. Test the final image without mounts, then repeat with your normal mounts.',
      'If the service only makes thumbnails, compare a JavaScript resize with your current output before adding a native build step.',
    ],
    runtime: 'Terminal',
    setup:
      'With Docker and a POSIX shell, run this in a clean directory. It builds a small test image from standard input. It leaves your app files untouched.',
    code: `docker build -t sharp-alpine-check - <<'DOCKERFILE'
FROM node:24-alpine
WORKDIR /app
RUN npm init -y && npm install --include=optional sharp@0.35.5
DOCKERFILE

docker run --rm sharp-alpine-check node -e "
const sharp = require('sharp')
console.log(process.arch, sharp.versions.vips)
sharp({ create: { width: 16, height: 8, channels: 3, background: 'red' } })
  .resize(8).png().toBuffer({ resolveWithObject: true })
  .then(({ info }) => console.log(info.format, info.width, info.height))"`,
    check:
      'Expect a CPU name and libvips version, then `png 8 4`. Run the same Node command in your final app image from the app directory. If only that image fails, compare installed packages, copy steps and mounts.',
    links: [
      {
        href: 'https://sharp.pixelplumbing.com/install/#cross-platform',
        label: 'Sharp builds for musl and glibc',
      },
      {
        href: '/troubleshooting/sharp-linux-x64/',
        label: 'Check the native package and load libvips',
      },
      { href: '/guides/migrate-from-sharp/#preview', label: 'Make a JPEG preview in JavaScript' },
    ],
  },
  {
    id: 'sharp-cloudflare-workers',
    title: 'What can I use instead of Sharp in a Cloudflare Worker?',
    keywords:
      'Cloudflare Workers sharp alternative native addon nodejs_compat workerd wrangler JPEG resize thumbnail Images binding',
    answer:
      'For a small JPEG thumbnail, use `purejsimage/browser` and register the JPEG codec. For frequent or expensive transforms, consider Cloudflare Images or make the thumbnail once at upload time.',
    cause:
      'Sharp’s usual Node.js install loads a platform-specific native library. The Workers Node.js compatibility flag supplies APIs, but it cannot load that Linux binary.',
    steps: [
      'Find the import that brings Sharp into the Worker. If it runs only during a site build, keep it there and serve the finished file. Keep the Worker entry separate from modules that import Sharp.',
      'For request-time resizing, open the example’s `worker.ts` and `thumbnail.ts`. The handler counts incoming bytes, checks the original pixel count and returns a JPEG with `toUint8Array()`. It uses no Node filesystem calls.',
      'Start the local Worker below. In a second terminal, send the sample using the curl command. Stop the local server with Ctrl+C.',
      'Check CPU time and memory on your target plan before enabling this route. The Free plan allows 10 ms of CPU time per HTTP request. Even one resize can exceed that. Cache repeated sizes where access rules allow it.',
    ],
    runtime: 'Terminal',
    setup:
      'Use Git, curl and Node.js 24 in a fresh directory. The example project pins PureJsImage 0.22.0. Run the two blocks separately. Add authentication and rate limits before exposing the endpoint.',
    code: `# Terminal 1
git clone --depth 1 --filter=blob:none --sparse https://github.com/PureJsImage/PureJsImage.git
git -C PureJsImage sparse-checkout set examples/image-endpoints
cp -R PureJsImage/examples/image-endpoints jpeg-api
cd jpeg-api
npm install
npm run worker

# Terminal 2
curl -fsS https://purejsimage.com/assets/readme/whole-slide-viewer.jpg -o photo.jpg
curl -sS -D - -H 'Content-Type: image/jpeg' --data-binary @photo.jpg \\
  http://127.0.0.1:3000/api/thumbnail -o thumb.jpg`,
    check:
      'Our local Wrangler test returned HTTP 200 and a 320 × 197 JPEG. Change the content type to `image/png` to check for 415. The example rejects uploads above 2,000,000 bytes or 4 million pixels with 413. A local run cannot establish hosted CPU usage.',
    links: [
      { href: '/guides/image-endpoints/#workers', label: 'Copy the Worker and shared handler' },
      { href: '/troubleshooting/worker-memory-limit/', label: 'Diagnose Worker error 1102' },
      {
        href: 'https://developers.cloudflare.com/workers/platform/limits/#cpu-time',
        label: 'Check the current CPU budget',
      },
      {
        href: 'https://developers.cloudflare.com/images/transform-images/bindings/',
        label: 'Use Cloudflare Images from a Worker',
      },
    ],
  },
  {
    id: 'heic-to-jpeg',
    title: 'How can I convert an iPhone HEIC to JPEG without building libvips?',
    keywords:
      'sharp HEIF HEIC HEVC H.265 missing decoder plugin unsupported compression format iPhone convert preview Node.js',
    answer:
      'Try the experimental PureJsImage HEIC decoder on a copy of your photo. Register it explicitly and write a separate JPEG preview. Keep the original if decoding fails.',
    cause:
      'Sharp can read a file’s dimensions without decoding its pixels. For HEVC images, Sharp needs libvips built with HEVC support. Two photos with the same extension can use different compression profiles.',
    steps: [
      'Test a full conversion with photos from the devices you support. If your existing Sharp installation already handles them, keep it.',
      'Review licensing before enabling HEIC. HEIC commonly uses HEVC/H.265. The MIT license grants no third-party patent rights. Users and distributors, including commercial services, must evaluate their own licensing obligations.',
      'Import the decoder only from `purejsimage/codecs/experimental/heic`. It is absent from the default codec set. This example reads a supported still image and encodes JPEG. It cannot write HEIC.',
      'On failure, keep the original and offer a JPEG upload. Check for a complete, supported file before retrying. A JPEG preview may lose HDR information or other images stored alongside the primary photo.',
    ],
    runtime: 'Node.js',
    setup: `In an empty directory with Node.js 24, run \`npm install purejsimage@${docsVersion}\`. Save the linked greyhound sample as \`phone.heic\` and this code as \`preview.mjs\`. Run \`node preview.mjs\`.`,
    code: `import { createImageLibrary } from 'purejsimage'
import { experimentalHeicCodec } from 'purejsimage/codecs/experimental/heic'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([experimentalHeicCodec, jpegCodec])
const photo = await images.open('phone.heic', {
  limits: { maxInputBytes: 12_000_000, maxPixels: 24_000_000 },
})
await photo.autoOrient()
  .resize({ width: 640, height: 640, fit: 'inside', withoutEnlargement: true })
  .jpeg({ quality: 82 })
  .toFile('preview.jpg')

const preview = await images.open('preview.jpg')
const { format, width, height } = await preview.metadata()
console.log(format, width, height)`,
    check:
      'The iPhone 12 Pro sample prints `jpeg 480 640`. Open `preview.jpg` and check the dogs are upright. Repeat with a photo from your phone. The experimental decoder supports a subset of HEIC files.',
    links: [
      {
        href: 'https://raw.githubusercontent.com/PureJsImage/PureJsImage/main/benchmark/corpus/files/iphone12-greyhounds-4032x3024.heic',
        label: 'Download the HEIC Digital greyhound sample',
      },
      {
        href: 'https://github.com/PureJsImage/PureJsImage/blob/main/docs/codecs/heif-codec-support.md',
        label: 'Check tested files, limitations and patent notice',
      },
      {
        href: 'https://sharp.pixelplumbing.com/api-output/#heif',
        label: 'Sharp HEVC build requirements',
      },
    ],
  },
]

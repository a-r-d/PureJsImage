# Browser workers and compatibility tests

Use a Web Worker to resize photos without blocking the page. For a single
upload, try the [browser example](https://purejsimage.com/compress-image-before-upload/).
For a queue of files, set up a worker and reuse it across uploads.

## Run a thumbnail in a Web Worker

Register the codecs in a dedicated module worker. The page only needs the
client. A bundler such as Vite can build both entry points.

In `thumbnail.worker.ts` register the input and output codecs.

```ts
import { createImageLibrary } from 'purejsimage/browser'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { pngCodec } from 'purejsimage/codecs/png'
import { serveImageWorker } from 'purejsimage/worker'

serveImageWorker(createImageLibrary([jpegCodec, pngCodec]))
```

On the page, reuse the client for successive files. Call `client.close()`
when the page or component no longer needs it.

```ts
import { createImageWorker } from 'purejsimage/worker'

const client = createImageWorker(
  () => new Worker(new URL('./thumbnail.worker.ts', import.meta.url), { type: 'module' }),
)

export function thumbnail(file: File, signal: AbortSignal) {
  return client.run(
    file,
    { resize: { width: 800, withoutEnlargement: true }, format: 'jpeg', quality: 80 },
    { signal, onProgress: stage => console.log(stage) },
  )
}
```

The result is a `Uint8Array`. Jobs can crop, then resize by width or height
or both. Resize accepts `fit`, `kernel` and `withoutEnlargement`. Output
formats are JPEG, PNG, WebP and AVIF when registered in the worker. Use
`quality` for JPEG, WebP or AVIF. The worker runs one pipeline at a time.
It does not enable parallel codec execution.

- `File` and `Blob` are immutable. Byte arrays and buffers are copied when
  accepted. Only the visible bytes of a view are copied.
- Pass `{ transfer: true }` as the third argument with an `ArrayBuffer` or
  a `Uint8Array` covering an entire transferable buffer. All views detach
  immediately, even when queued. Cancellation and failure do not return
  ownership. An already aborted request or a full queue leaves bytes intact.
  The development build also checks crop and resize dimensions before transfer.
  A crop outside the photo still fails after transfer because it needs the
  image dimensions. The worker transfers the output buffer back.
- Progress stages are `opening`, `processing` and `writing` (first output
  chunk). Aborting a queued request removes it. Aborting active work
  terminates the worker so a synchronous codec can stop. A crash or timeout
  also discards the worker. The factory must return a fresh worker on each
  call. Other queued requests continue. Closing rejects all pending requests.
- The client accepts two waiting jobs by default. Set `maxQueuedJobs` to 0
  to reject work while busy. The default active `timeoutMs` is 120,000.
  `maxInputBytes` defaults to 32 MiB per job. The default queue can hold
  up to 64 MiB of waiting input plus one active job.
- In the worker, `serveImageWorker(library, { limits, maxOutputBytes })`
  sets independent limits. Defaults are 32 MiB of input, 16,777,216 pixels,
  64 MiB of decoded samples and 32 MiB of encoded output. Set both input
  limits to accept larger files. Output chunks and the final buffer can
  coexist, using up to twice the encoded size. Codec scratch, internal
  compressed data and browser overhead are additional. These limits
  cannot cap the browser process's total memory.

See the [browser comparison](../benchmark/ordinary/README.md#browser-thumbnail)
for the same 12 MP JPEG resized to 800 pixels on the page and in a worker.

## Compress a photo before upload

In the development build, use the [upload example](../examples/worker-upload.ts)
with the JPEG worker above. Update both the page and the worker together.
An older worker can reject a job that uses these options.

The example accepts one active file up to 12 MiB. Up to three files can wait
as long as they total at most 8 MiB. Change `maxQueuedBytes` in the example's
`createImageWorker()` call to adjust that total. The client counts each
waiting file or visible byte range before copying or transferring it.
It rejects excess work with
`LIMIT_EXCEEDED`. Canceling a waiting job frees its space immediately.
Setting `maxQueuedBytes` to zero allows only the active job. Omit the option
to use the existing job count and per-file limits.

```ts
import { createUploadClient } from './worker-upload.ts'

const client = createUploadClient(
  () => new Worker(new URL('./thumbnail.worker.ts', import.meta.url), { type: 'module' }),
)
const controller = new AbortController()
const jpeg = await client.run(file, {
  format: 'jpeg',
  autoOrient: true,
  resize: { width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true },
  quality: 90,
  sizeTarget: { maxBytes: 100_000, minQuality: 45, fallbackWidth: 640 },
}, { signal: controller.signal })
```

Call `controller.abort()` to cancel. Call `client.close()` when leaving the page.

`autoOrient` defaults to false. When enabled, crop coordinates refer to the
displayed image. The worker applies orientation before cropping or resizing.

For JPEG and lossy WebP, `sizeTarget` tries up to `maxAttempts` encodes
(default 10). It starts at `quality` (default 100). If `minQuality` (default 1)
still exceeds the limit, the search can try a smaller `fallbackWidth` with
the remaining attempts. Omit that width to keep the requested dimensions.
The lower of `maxBytes` and the worker's `maxOutputBytes` wins. If nothing
fits, the job fails with `LIMIT_EXCEEDED`.

The search can retain two encoded files up to the byte limit each. It also
keeps up to 8 MiB of resized samples by default, bounded by `maxDecodedBytes`.
Use `serveImageWorker(library, { maxCacheBytes: 0 })` in the worker to
disable the sample cache. Each quality attempt then decodes and resizes the
input again. A smaller positive limit allows reuse when the resized samples fit.
Codec buffers use additional memory. Cancellation discards the active worker.

## Compatibility coverage

The browser suite imports the real browser entry and first-party JPEG and PNG
codecs. It exercises `File`, `Blob`, `ArrayBuffer`, `Uint8Array`, `toBlob()`,
and `toUint8Array()`. Workflows cover JPEG and PNG decode, metadata, crop,
resize, EXIF orientation, rotation, alpha preservation, JPEG and PNG encoding,
and cleanup after an output failure.

The bundle check uses esbuild's browser platform and rejects any `node:` import
in the complete all-codec browser graph.

Run the compatibility suite in Chromium, Firefox and WebKit. The longest JPEG XL tests run in Chromium by default.

```sh
npx playwright install chromium firefox webkit
npm run browser:test
```

Use `npm run browser:test:full` to include the long JPEG XL tests in all three engines.
To run only Firefox, use this command.

```sh
npm run browser:test -- --project=firefox
```

CI installs each engine and its Linux libraries independently with
`npx playwright install --with-deps <engine>`.

## Chromium performance baseline

Generate the checked-in Chromium report:

```sh
npm run browser:bench
```

The suite records module initialization time, first-operation time, the median
of five warm operations, encoded or decoded output bytes, decoded-pixel
correctness, and uncompressed JavaScript and WASM response bytes loaded.
Browser memory is not reported because the tested engines do not expose one
consistent, reliable API for these measurements.

PureJsImage and native rows are complete decode-resize-encode workflows:

- PureJsImage performs its complete first-party pipeline.
- Native uses `createImageBitmap` and `OffscreenCanvas` for complete resize and
  encode.

jSquash rows intentionally time only codec decode or codec encode for JPEG,
PNG, and WebP. ImageData preparation for encode is outside the timer. These
codec-only results are not complete pipeline comparisons and must not be
presented as peers to the PureJsImage or native complete workflows.

The recorded baseline is in
`benchmark/results/browser-chromium-2026-08-08.md` and its JSON companion.

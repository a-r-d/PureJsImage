<p align="center">
  <a href="https://purejsimage.com/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://purejsimage.com/assets/brand/purejsimage-accent-for-dark-512.png">
      <img src="https://purejsimage.com/assets/brand/purejsimage-accent-for-light-512.png" width="280" alt="PureJsImage">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://purejsimage.com/">Website</a> ·
  <a href="https://purejsimage.com/integrations/uppy/"><strong>Package guide</strong></a> ·
  <a href="https://purejsimage.com/docs/">Docs</a> ·
  <a href="https://github.com/PureJsImage/PureJsImage/tree/main/packages/uppy">Source</a>
</p>

# Compress a JPEG before upload with Uppy

`@purejsimage/uppy` compresses each local JPEG to at most 500,000 bytes by default and stops the upload if the photo cannot fit.

## Installation

```sh
npm install @uppy/core @purejsimage/uppy
```

Use `@uppy/core` 6.4.0 or a later 6.x release. npm installs PureJsImage
0.24.x or 0.25.x automatically. The package includes TypeScript declarations.

## Usage

```js
import Uppy from '@uppy/core'
import ImageOptimizer from '@purejsimage/uppy'

const uppy = new Uppy().use(ImageOptimizer)
```

Already have an Uppy instance? Add `uppy.use(ImageOptimizer)` after any
preprocessor that changes image bytes. Keep your existing uploader.
If you use Uppy's `restrictions.maxFileSize`, allow room for the **original**
photo. The plugin accepts up to 12,000,000 bytes and 24 million pixels per
JPEG by default.

To check the output without a server, add an
`<input type="file" accept="image/jpeg">` to your page and append this
code to the example above. Select a JPEG and check the browser console.

```js
uppy.addUploader((ids) => {
  for (const id of ids) {
    const file = uppy.getFile(id)
    console.log(file.name, file.data.size)
  }
})

document.querySelector('input[type=file]').onchange = async (event) => {
  const file = event.target.files[0]
  if (!file) return
  uppy.cancelAll()
  try {
    uppy.addFile(file)
    await uppy.upload()
  } catch (error) {
    console.error(error.message)
  }
}
```

An uploader should read `uppy.getFile(id).data` at upload time. A reference
captured in `file-added` still points to the original photo. Validate uploads
again on your server. Allow extra bytes for multipart headers and form fields.

## ImageOptimizer options

Pass options as the second argument to `use`. For example, this sets a
100,000-byte limit and allows a second size at 640 pixels wide.

```js
const uppy = new Uppy().use(ImageOptimizer, {
  maxBytes: 100_000,
  maxWidth: 1280,
  maxHeight: 1280,
  minQuality: 60,
  maxQuality: 85,
  fallbackWidth: 640,
})
```

| Option | Default | Meaning |
| --- | --- | --- |
| `maxBytes` | 500,000 | Maximum bytes per encoded JPEG, from 1 to 33,554,432. |
| `maxInputBytes` | 12,000,000 | Maximum bytes per original JPEG, from 1 to 33,554,432. |
| `maxWidth`, `maxHeight` | 1920 each | Fit inside this box in pixels, keep proportions and never enlarge. |
| `minQuality` | 65 | Lowest JPEG quality to try, from 1 to `maxQuality`. |
| `maxQuality` | 75 | First and highest quality to try, from `minQuality` to 100. |
| `maxAttempts` | 10 | Total number of encodes allowed across both sizes, from 1 to 100. |
| `fallbackWidth` | 960 | Try this width in pixels if the first size misses the limit and is wider. Set to `false` to disable. |
| `autoOrient` | `true` | Apply EXIF orientation before resizing. |
| `format` | `'jpeg'` | Only JPEG input and output are supported. |
| `createWorker` | Off | Function returning a fresh dedicated Worker. |
| `id` | `'ImageOptimizer'` | Plugin identifier. Set it when registering the plugin. |

Use whole numbers for all numeric options. The search starts at
`maxQuality`. If that JPEG is too large, the encoder can try lower quality
and then a smaller width until it runs out of attempts. Set
`fallbackWidth: false` to keep the first dimensions or set both qualities
to the same number for fixed quality.

For TypeScript, import `ImageOptimizerOptions` from `@purejsimage/uppy`.
With the default ID, `uppy.getPlugin('ImageOptimizer')?.setOptions({ maxBytes: 250_000 })`
changes the limit for the next upload. Changing compression options during
an encode cancels it.

## Use a dedicated worker

Without a worker, encoding large photos can delay clicks and cancellation.
For a responsive page, build a second browser module and serve it next to
your app bundle.

```js
// worker.js
import { installImageWorker } from '@purejsimage/uppy/worker'

installImageWorker()
```

Use this registration in your app in place of the default one.

```js
const uppy = new Uppy().use(ImageOptimizer, {
  createWorker: () => new Worker(new URL('./worker.js', import.meta.url), {
    type: 'module',
  }),
})
```

The [local example](https://github.com/PureJsImage/PureJsImage/tree/main/packages/uppy/example)
uses esbuild and sends the resulting File to a local endpoint. If TypeScript
reports a missing `Symbol.dispose` in Uppy, include `ESNext.Disposable`
alongside `ES2024` and `DOM` in your app's `lib` setting. Use `ES2024` and
`WebWorker` for the worker entry.

## Errors, retries and cancellation

- A remote file, missing local data, unsupported type, invalid JPEG or
  impossible limit stops the batch before the uploader starts. Catch the
  rejection from `uppy.upload()`. For a size error, try a smaller width,
  a lower quality floor or a larger byte limit.
- The failed file stays in the queue. Earlier successful conversions stay
  compressed. Network retries reuse the encoded File while the same plugin
  and settings remain active. To compress from the original with different
  settings, remove the file and add the original again.
- `uppy.removeFile(id)` cancels that photo. `uppy.cancelAll()` cancels the
  batch. Replacing a file during compression stops the upload so the new
  data can be checked on retry. Call `uppy.destroy()` on teardown to release
  the worker.

## Image data and memory

The plugin re-encodes even small JPEGs. A heavily compressed original
can grow, but the output must still fit `maxBytes`. It preserves the file name,
last modified time and Uppy metadata. The output contains the primary
image only. Embedded metadata, additional images and HDR gain maps are
discarded. Keep the original if you need those details.

The plugin processes files in sequence within a batch. Both paths cap input
at 24 million pixels and 96 million decoded bytes. The encoder can cache up
to 8 MiB of resized pixels. Account for the source File, output bytes,
progressive JPEG coefficients and orientation buffers too. These limits do
not bound total browser memory.

Use [Uppy Compressor](https://uppy.io/docs/compressor/) if browser-supported
formats and a quality setting meet your needs. Replace that preprocessor
when switching to this plugin to avoid encoding twice. For a plain file
input, see [Compress an image before upload](https://purejsimage.com/compress-image-before-upload/).

## Run the browser example

From the [PureJsImage checkout](https://github.com/PureJsImage/PureJsImage/tree/main/packages/uppy),
use Node.js 26 and run these commands at the repository root.

```sh
npm ci
npm run build -w @purejsimage/uppy
npm run example -w @purejsimage/uppy
```

Open `http://127.0.0.1:3000/`, choose a JPEG and click
**Compress and upload locally**. Try the
[orientation sample](https://purejsimage.com/fixtures/exif/orientation-6.jpg).
The local server counts the bytes it receives and discards the file.
Set the limit to 1 byte and try again. The upload should fail without
sending the photo.

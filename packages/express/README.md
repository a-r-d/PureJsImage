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
  <a href="https://purejsimage.com/integrations/express/"><strong>Package guide</strong></a> ·
  <a href="https://purejsimage.com/docs/">Docs</a> ·
  <a href="https://github.com/PureJsImage/PureJsImage/tree/main/packages/express">Source</a>
</p>

# Validate, resize and compress image uploads in Express

Use `@purejsimage/express` to check a JPEG, PNG or WebP upload and return a WebP that fits inside 1600 × 1600 pixels. Smaller images keep their size. You can also pass the result to your storage handler.

## Installation

```sh
npm install express @purejsimage/express
```

## Usage

Save this as `server.mjs` and run `node server.mjs`. The route reads a binary request body directly.

```js
import express from 'express'
import { imageEndpoint } from '@purejsimage/express'

const app = express()
app.post('/thumbnail', imageEndpoint())
app.listen(3000, '127.0.0.1')
```

In another terminal, send a photo and open `thumb.webp`. The route applies JPEG EXIF orientation, fits the result inside 1600 × 1600 without enlarging it and returns WebP at quality 80. It keeps transparency, leaves out source EXIF and imposes no output byte limit by default.

```sh
curl -fsS https://purejsimage.com/assets/readme/whole-slide-viewer.jpg -o photo.jpg
curl -fsS -H 'Content-Type: image/jpeg' --data-binary @photo.jpg \
  http://127.0.0.1:3000/thumbnail -o thumb.webp
```

## Choose dimensions, format and file size

Add these routes before `app.listen()`. The first converts to PNG without resizing. The second returns a WebP thumbnail of at most 100,000 bytes or HTTP 413 if it cannot meet the target.

```js
app.post('/convert', imageEndpoint({ resize: false, output: { format: 'png' } }))
app.post('/small', imageEndpoint({
  resize: { width: 320, height: 320, fit: 'inside', withoutEnlargement: true },
  output: { maxBytes: 100_000, minQuality: 55 },
}))
```

## Validate the original

Add this route before `app.listen()`. It reads every pixel block, checks the row count and releases each block. It leaves the original encoded bytes available through `source.read(offset, length)`.

```js
import { validateImage } from '@purejsimage/express'

app.post('/validate', validateImage({ maxPixels: 4_000_000 }), (req, res) => {
  const { format, width, height, bytes, mode } = res.locals.image
  res.json({ format, width, height, bytes, mode })
})
```

Try the same curl request with `/validate` and omit `-o thumb.webp`. A successful response includes `"mode":"pixels"`. Use `mode: 'header'` only for metadata checks. A JPEG can have valid dimensions and damaged scan data.

## Process a Multer upload

For a multipart form, install `multer@2.5.0` in the application. Add this route before `app.listen()`. The file field must be named `avatar`. Limit the multipart parser itself because it allocates the file before this middleware runs.

```js
import multer from 'multer'
import { processImage } from '@purejsimage/express'

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5_000_000, files: 1, fields: 0 },
})

app.post('/avatar',
  upload.single('avatar'),
  processImage({
    input: 'file',
    maxInputBytes: 5_000_000,
    maxPixels: 20_000_000,
    resize: { width: 512, height: 512, fit: 'cover' },
    output: { format: 'webp', quality: 85, minQuality: 55, maxBytes: 100_000 },
  }),
  (req, res) => {
    const { data, mimeType } = res.locals.image
    res.type(mimeType).send(data)
  },
)

app.use((error, req, res, next) => {
  if (!(error instanceof multer.MulterError)) return next(error)
  res.sendStatus(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400)
})
```

Run `curl -fsS -F avatar=@photo.jpg http://127.0.0.1:3000/avatar -o avatar.webp`. To save the avatar instead, write `res.locals.image.data` under a server-generated key. The original file stays in `req.file.buffer`.

## API and defaults

- `validateImage(options?)` sets `res.locals.image` to a `ValidatedImage` with `format`, `mimeType`, `width`, `height`, `bytes`, `mode` and `source`. Dimensions describe the stored image before orientation. The default mode is `'pixels'`.
- `processImage(options?)` sets `res.locals.image` to a `ProcessedImage` with the output format, MIME type, dimensions, byte count, `data` as a Node Buffer and the selected `quality` for JPEG or WebP. Both middleware functions call `next()` on success.
- `imageEndpoint(options?)` takes the same processing options and sends the encoded image with its content type and `Cache-Control: no-store`.

| Common option | Default | Meaning |
| --- | --- | --- |
| `input` | `'auto'` | Prefer a Multer file, then a binary `req.body`, then the raw stream. Use `'file'` to require a Multer file or `'body'` to skip file lookup. |
| `maxInputBytes` | 10,000,000 | Encoded file bytes. |
| `maxPixels` | 20,000,000 | Width times height. |
| `maxWidth`, `maxHeight` | 16,384 each | Maximum dimensions in pixels. |
| `maxDecodedBytes` | 128,000,000 | Core limit on decoded image size. Process memory can be higher. |

Use positive integers for limits. The core also applies dimension and decoded size limits during processing.

| Processing option | Default | Meaning |
| --- | --- | --- |
| `autoOrient` | `true` | Apply JPEG EXIF orientation before cropping. |
| `crop` | Omitted | `{ x, y, width, height }` in upright pixels when auto-orienting. |
| `resize` | Fit inside 1600 × 1600 without enlargement | Set `false` to skip resizing. A custom `ResizeOptions` replaces the default. One dimension preserves aspect ratio. With both dimensions, fit defaults to `'cover'`. |
| `output.format` | `'webp'` | Lossy `'webp'` and `'png'` keep transparency. `'jpeg'` puts transparent pixels over white. |
| `output.quality` | 80 | JPEG or WebP quality from 1 to 100. Sets the ceiling when targeting bytes. |
| `output.maxBytes` | Omitted | Hard JPEG or WebP limit. Try up to ten encodes at the chosen dimensions. |
| `output.minQuality` | 1 | Lowest quality allowed when targeting bytes. |

## Errors and limits

Expected upload failures reach Express as `ImageUploadError`. To return JSON, add this handler after the routes and before `app.listen()`.

```js
import { ImageUploadError } from '@purejsimage/express'

app.use((error, req, res, next) => {
  if (!(error instanceof ImageUploadError) || res.headersSent) return next(error)
  res.status(error.status).json({ error: error.message })
})
```

| HTTP status | What to check |
| --- | --- |
| 400 | Empty or interrupted upload, missing file or incorrect parser setup. A disconnected client may never receive the response. |
| 413 | Byte, dimension, frame or decoder limit exceeded, or no encode met the budget. Try smaller output dimensions or a lower quality floor. |
| 415 | Unsupported image, MIME mismatch or unsupported multi-picture JPEG. |
| 422 | Damaged image or a transform that cannot run, such as a crop outside the image. |

Only single-frame JPEG, PNG and WebP are accepted. JPEG MPF files, including some gain-map photos, are rejected even if the frame count is unreadable. Send a matching image MIME type, omit it or use `application/octet-stream` for detection by bytes. Validation checks decodability with tolerant recovery disabled. It does not sanitize metadata or detect arbitrary trailing data. Cropping can skip source rows. If you also keep the original, put `validateImage()` before `processImage()` to check all rows at the cost of an extra decode.

## Memory and deployment

The raw route reads asynchronously into bounded pages and checks both declared and received bytes. It retains the compressed input for random access. Multer and `express.raw()` supply an existing buffer, so set limits in those parsers too. Validation avoids an extra full bitmap. Progressive JPEG and WebP can still require frame-sized decoder storage. Processing collects the encoded output. Byte targeting can retain up to 8 MiB of downscaled pixels for reuse.

Image processing consumes CPU on the Node.js thread. Authenticate callers, limit request duration and concurrency, and test with your largest expected photos. Use a queue for expensive jobs. The middleware accepts no remote URL, file path or client-supplied transform parameters.

## Compatibility and alternatives

Use Node.js 22 or newer, Express 5.3.x or a compatible later 5.x, and PureJsImage 0.24.x or 0.25.x. TypeScript users need `@types/express@5` and `@types/node`. Multer is optional. This integration uses pure JavaScript codecs and enables no WASM.

Keep [Multer](https://expressjs.com/en/resources/middleware/multer/) for multipart parsing. This middleware can follow `upload.single()` without replacing your storage logic. If you need a Sharp storage engine, see [sharp-multer](https://www.npmjs.com/package/sharp-multer). For signed transformations of stored images, see [express-sharp](https://www.npmjs.com/package/express-sharp). For a framework-independent endpoint, see the [JPEG example](https://github.com/PureJsImage/PureJsImage/tree/main/examples/image-endpoints).

[Express middleware guide](https://expressjs.com/en/guide/writing-middleware/) · [MIT license](https://github.com/PureJsImage/PureJsImage/blob/main/LICENSE)

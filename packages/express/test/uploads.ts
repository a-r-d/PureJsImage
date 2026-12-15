import assert from 'node:assert/strict'
import { once } from 'node:events'
import { request } from 'node:http'
import { createRequire } from 'node:module'
import test from 'node:test'
import {
  ImageUploadError,
  imageEndpoint,
  type ProcessedImage,
  processImage,
  validateImage,
} from '@purejsimage/express'
import express, { type ErrorRequestHandler, type RequestHandler } from 'express'
import { createImageLibrary } from 'purejsimage'
import { pngCodec } from 'purejsimage/codecs/png'
import { webpCodec } from 'purejsimage/codecs/webp'

const images = createImageLibrary([pngCodec, webpCodec])
const png = await images
  .create({ width: 80, height: 48, background: '#b1005d' })
  .png()
  .toUint8Array()

function avatarUpload(): RequestHandler {
  const multer: unknown = createRequire(import.meta.url)('multer')
  assert(typeof multer === 'function')
  const upload: unknown = multer({ limits: { fileSize: 1_000_000, files: 1 } })
  assert(
    upload &&
      typeof upload === 'object' &&
      'single' in upload &&
      typeof upload.single === 'function',
  )
  const single: unknown = upload.single('avatar')
  assert(typeof single === 'function')
  return (req, res, next) => single(req, res, next)
}

test('uses Multer memory storage and leaves the original file untouched', async (t) => {
  const app = express()
  const upload = avatarUpload()
  app.post(
    '/avatar',
    upload,
    processImage({
      input: 'file',
      resize: { width: 20, height: 20, fit: 'cover' },
      output: { format: 'webp', maxBytes: 1000 },
    }),
    (req, res) => {
      const file: unknown = 'file' in req ? req.file : undefined
      assert(file && typeof file === 'object' && 'buffer' in file && Buffer.isBuffer(file.buffer))
      assert(file.buffer.equals(png))
      const result: ProcessedImage = res.locals.image
      assert(Buffer.isBuffer(result.data))
      res.type(result.mimeType).send(result.data)
    },
  )
  app.post('/small', upload, validateImage({ maxInputBytes: png.length - 1 }))
  const errors: ErrorRequestHandler = (err: unknown, _req, res, next) => {
    if (err instanceof ImageUploadError) res.sendStatus(err.status)
    else next(err)
  }
  app.use(errors)

  const server = app.listen(0, '127.0.0.1')
  t.after(() => server.close())
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address === 'object')
  const submit = (path: string, type?: string) => {
    const body = new FormData()
    if (type) body.append('avatar', new Blob([Uint8Array.from(png)], { type }), 'example.png')
    return fetch(`http://127.0.0.1:${address.port}/${path}`, { method: 'POST', body })
  }
  const response = await submit('avatar', 'image/png')
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'image/webp')
  const bytes = await response.arrayBuffer()
  assert(bytes.byteLength <= 1000)
  const { width, height } = await (await images.open(bytes)).toRaw()
  assert.deepEqual([width, height], [20, 20])
  assert.equal((await submit('avatar', 'image/jpeg')).status, 415)
  assert.equal((await submit('small', 'image/png')).status, 413)
  assert.equal((await submit('avatar')).status, 400)
})

test('counts chunked bytes and forwards interruptions to Express', { timeout: 5000 }, async (t) => {
  const app = express()
  const interrupted = once(app, 'interrupted')
  app.post('/upload', imageEndpoint({ maxInputBytes: png.length, output: { format: 'png' } }))
  const errors: ErrorRequestHandler = (err: unknown, req, res, next) => {
    if (req.destroyed) app.emit('interrupted', err)
    else if (err instanceof ImageUploadError) res.sendStatus(err.status)
    else next(err)
  }
  app.use(errors)
  const server = app.listen(0, '127.0.0.1')
  t.after(() => server.close())
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address === 'object')
  const url = `http://127.0.0.1:${address.port}/upload`
  for (const extra of [0, 1]) {
    const client = request(url, { method: 'POST' })
    client.write(png.subarray(0, 10))
    client.write(png.subarray(10))
    client.end(new Uint8Array(extra))
    const status = await new Promise<number | undefined>((resolve, reject) => {
      client.on('error', reject)
      client.on('response', (res) => {
        res.resume()
        resolve(res.statusCode)
      })
    })
    assert.equal(status, extra ? 413 : 200)
  }
  const incoming = once(server, 'request')
  const aborted = request(url, { method: 'POST' })
  aborted.on('error', () => {})
  aborted.write(png.subarray(0, 10))
  await incoming
  aborted.destroy()
  const [error]: unknown[] = await interrupted
  assert(error instanceof ImageUploadError)
  assert.equal(error.status, 400)
})

test('invalid options fail during route setup', () => {
  assert.throws(() => imageEndpoint({ resize: { width: 0 } }), /Resize width/)
  assert.throws(() => processImage({ crop: { x: -1, y: 0, width: 8, height: 8 } }), /Crop x/)
  assert.throws(() => processImage({ output: { quality: 101 } }), /Invalid quality/)
  assert.throws(() => validateImage({ maxPixels: NaN }), /Invalid maxPixels/)
  assert.throws(() => validateImage({ maxInputBytes: 0 }), /Invalid maxInputBytes/)
  assert.throws(
    () => imageEndpoint({ output: { format: 'webp', maxBytes: 0 } }),
    /Invalid maxBytes/,
  )
  assert.throws(
    () => processImage({ output: { format: 'jpeg', quality: 40, minQuality: 80 } }),
    /Invalid minQuality/,
  )
  assert.throws(() => processImage({ output: { format: 'jpeg', quality: 101 } }), /Invalid quality/)
  const pngBudget = { format: 'png', maxBytes: 10 } as const
  assert.throws(() => imageEndpoint({ output: pngBudget }), /PNG/)
})

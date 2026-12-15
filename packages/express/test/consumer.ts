import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import {
  ImageUploadError,
  imageEndpoint,
  type ProcessedImage,
  processImage,
  type ValidatedImage,
  validateImage,
} from '@purejsimage/express'
import express, { type ErrorRequestHandler } from 'express'
import { createImageLibrary, defaultImageLimits, MemorySource, Uint8ArraySink } from 'purejsimage'
import { encodePngAnimation } from 'purejsimage/apng'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { pngCodec } from 'purejsimage/codecs/png'
import { webpCodec } from 'purejsimage/codecs/webp'
import { writeJpegMetadata } from 'purejsimage/jpeg-metadata'

const images = createImageLibrary([jpegCodec, pngCodec, webpCodec])
const sample = images.create({ width: 64, height: 32, background: '#ca8921' })
const jpeg = await sample.jpeg().toUint8Array()
const png = await sample.png().toUint8Array()
const webp = await sample.webp().toUint8Array()

test('validate uploads and serve thumbnails through Express', async (t) => {
  const app = express()
  app.post('/default', imageEndpoint())
  app.post('/process', processImage(), (_req, res) => {
    const result: ProcessedImage = res.locals.image
    res
      .set('X-Quality', String(result.quality))
      .set('X-Size', `${result.width}x${result.height}`)
      .type(result.mimeType)
      .send(result.data)
  })
  app.post('/convert', imageEndpoint({ resize: false, output: { format: 'png' } }))
  app.post(
    '/thumbnail',
    imageEndpoint({
      resize: { width: 24, height: 24, fit: 'inside', withoutEnlargement: true },
      output: { format: 'webp', maxBytes: 100_000 },
    }),
  )
  app.post(
    '/avatar',
    validateImage(),
    processImage({
      crop: { x: 1, y: 32, width: 24, height: 16 },
      resize: { width: 12 },
      output: { format: 'jpeg', quality: 85, minQuality: 60, maxBytes: 2000 },
    }),
    (_req, res) => {
      const result: ProcessedImage = res.locals.image
      res
        .set('X-Quality', String(result.quality))
        .set('X-Bytes', String(result.bytes))
        .type(result.mimeType)
        .send(result.data)
    },
  )
  app.post(
    '/png',
    express.raw({ type: 'image/*' }),
    imageEndpoint({
      autoOrient: false,
      output: { format: 'png' },
    }),
  )
  app.post('/validate', validateImage(), async (_req, res) => {
    const result: ValidatedImage = res.locals.image
    const { width, height, format, mode, bytes, source } = result
    const [first] = await source.read(0, 1)
    res.json({ width, height, format, mode, bytes, first })
  })
  app.post('/header', validateImage({ mode: 'header' }), (_req, res) => {
    const result: ValidatedImage = res.locals.image
    res.send(result.mode)
  })
  app.post('/impossible', imageEndpoint({ output: { maxBytes: 1 } }))
  app.post(
    '/budget',
    processImage({ output: { format: 'webp', quality: 100, minQuality: 20, maxBytes: 1500 } }),
    (_req, res) => {
      const result: ProcessedImage = res.locals.image
      res.set('X-Quality', String(result.quality)).type(result.mimeType).send(result.data)
    },
  )
  app.post('/limit', validateImage({ maxInputBytes: 10 }))
  app.post('/pixels', validateImage({ maxPixels: 2047 }))
  app.post('/height', validateImage({ maxHeight: 31 }))
  app.post('/decoded', imageEndpoint({ maxDecodedBytes: 100 }))
  app.post('/second-limit', validateImage(), imageEndpoint({ maxInputBytes: png.length - 1 }))
  app.post('/outside', imageEndpoint({ crop: { x: 64, y: 0, width: 1, height: 1 } }))
  app.post('/file', validateImage({ input: 'file' }))

  const errors: ErrorRequestHandler = (error: unknown, _req, res, next) => {
    if (error instanceof ImageUploadError) res.status(error.status).send(error.message)
    else next(error)
  }
  app.use(errors)

  const server = app.listen(0, '127.0.0.1')
  t.after(() => server.close())
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address === 'object')
  const post = (path: string, data: Uint8Array, type = 'application/octet-stream') =>
    fetch(`http://127.0.0.1:${address.port}/${path}`, {
      method: 'POST',
      body: Uint8Array.from(data),
      headers: { 'Content-Type': type },
    })

  await t.test(
    'default handlers preserve transparency without enlarging small images',
    async () => {
      const input = await images
        .fromRaw(Uint8Array.of(200, 120, 20, 0, 200, 120, 20, 128), {
          width: 2,
          height: 1,
          format: 'rgba8',
        })
        .png()
        .toUint8Array()
      for (const route of ['default', 'process']) {
        const result = await post(route, input, 'image/png')
        assert.equal(result.status, 200)
        assert.equal(result.headers.get('content-type'), 'image/webp')
        if (route === 'process') {
          assert.equal(result.headers.get('x-quality'), '80')
          assert.equal(result.headers.get('x-size'), '2x1')
        }
        const { width, height, data } = await (
          await images.open(await result.arrayBuffer())
        ).toRaw()
        assert.deepEqual([width, height, data[3], data[7]], [2, 1, 0, 128])
      }
    },
  )

  await t.test(
    'orients JPEG, strips EXIF and allows opting out of the default resize',
    async () => {
      const wide = await images
        .create({ width: 2000, height: 20, background: '#ca8921' })
        .jpeg()
        .toUint8Array()
      const sink = new Uint8ArraySink()
      await writeJpegMetadata(wide, sink, { exif: { orientation: 6 } })
      for (const [route, codec, width, height] of [
        ['default', webpCodec, 16, 1600],
        ['convert', pngCodec, 20, 2000],
      ] as const) {
        const result = await post(route, sink.toUint8Array(), 'image/jpeg')
        assert.equal(result.status, 200)
        assert.equal(result.headers.get('content-type'), codec.mimeTypes[0])
        const bytes = new Uint8Array(await result.arrayBuffer())
        assert(codec.preservedMetadata)
        const metadata = await codec.preservedMetadata(new MemorySource(bytes), defaultImageLimits)
        assert.equal(metadata.exif, undefined)
        const decoded = await (await images.open(bytes)).toRaw()
        assert.deepEqual([decoded.width, decoded.height], [width, height])
      }
    },
  )

  await t.test('consumes complete JPEG, PNG and WebP pixel streams', async () => {
    for (const [format, data] of Object.entries({ jpeg, png, webp })) {
      const result = await post('validate', data, `image/${format}`)
      assert.equal(result.status, 200)
      assert.deepEqual(await result.json(), {
        width: 64,
        height: 32,
        format,
        mode: 'pixels',
        bytes: data.length,
        first: data[0],
      })
    }
  })

  await t.test('returns decodable WebP bytes within the target', async () => {
    const response = await post('thumbnail', png, 'image/png')
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('content-type'), 'image/webp')
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const bytes = await response.arrayBuffer()
    assert(bytes.byteLength > 0 && bytes.byteLength <= 100_000)
    const decoded = await (await images.open(bytes)).toRaw()
    assert.deepEqual([decoded.width, decoded.height], [24, 12])
    const rgb = Uint8Array.from({ length: 64 * 64 * 3 }, (_, i) => i ** 3 + 17 * i)
    const noisy = await images
      .fromRaw(rgb, { width: 64, height: 64, format: 'rgb8' })
      .png()
      .toUint8Array()
    const reduced = await post('budget', noisy)
    assert.equal(reduced.status, 200)
    const quality = Number(reduced.headers.get('x-quality'))
    assert(quality >= 20 && quality < 100)
    assert((await reduced.arrayBuffer()).byteLength <= 1500)
    assert.equal((await post('impossible', png)).status, 413)
  })

  await t.test(
    'orients before cropping, reuses the raw upload and reports selected JPEG size and quality',
    async () => {
      const sink = new Uint8ArraySink()
      await writeJpegMetadata(jpeg, sink, { exif: { orientation: 6 } })
      const rotated = sink.toUint8Array()
      const response = await post('avatar', rotated, 'image/jpeg')
      assert.equal(response.status, 200)
      assert.equal(response.headers.get('content-type'), 'image/jpeg')
      const bytes = await response.arrayBuffer()
      assert.equal(Number(response.headers.get('x-bytes')), bytes.byteLength)
      assert(bytes.byteLength <= 2000)
      assert.equal(response.headers.get('x-quality'), '85')
      const output = await (await images.open(bytes)).toRaw()
      assert.deepEqual([output.width, output.height], [12, 8])
      const buffered = await post('png', rotated, 'image/jpeg')
      assert.equal(buffered.headers.get('content-type'), 'image/png')
      const original = await (await images.open(await buffered.arrayBuffer())).toRaw()
      assert.deepEqual([original.width, original.height], [64, 32])
    },
  )

  await t.test('a valid header cannot prove that the entropy data decodes', async () => {
    const truncated = jpeg.subarray(0, Buffer.from(jpeg).indexOf(Buffer.from([255, 218])) + 15)
    assert.equal(await (await post('header', truncated)).text(), 'header')
    assert.equal((await post('validate', truncated)).status, 422)
    assert.equal((await post('default', truncated)).status, 422)
    assert.equal((await post('default', png.subarray(0, 40))).status, 422)
    assert.equal((await post('default', webp.subarray(0, 24))).status, 422)
  })

  await t.test('rejects invalid requests and enforces byte and pixel limits', async () => {
    assert.equal((await post('file', jpeg)).status, 400)
    assert.equal((await post('validate', new Uint8Array())).status, 400)
    assert.equal((await post('validate', png, 'image/jpeg')).status, 415)
    assert.equal((await post('validate', jpeg, 'image/gif')).status, 415)
    assert.equal((await post('validate', Uint8Array.of(0, 1, 2, 3))).status, 415)
    assert.equal((await post('limit', webp)).status, 413)
    assert.equal((await post('pixels', png)).status, 413)
    assert.equal((await post('height', jpeg)).status, 413)
    assert.equal((await post('decoded', webp)).status, 413)
    assert.equal((await post('second-limit', png)).status, 413)
    assert.equal((await post('outside', png)).status, 422)
  })

  await t.test(
    'rejects multiple frames and JPEG MPF even if it has no readable count',
    async () => {
      const frame = { data: new Uint8Array(4), durationMs: 20 }
      const animation = encodePngAnimation([frame, frame], { width: 1, height: 1, frameCount: 2 })
      const chunks: Uint8Array[] = []
      for await (const chunk of animation) chunks.push(chunk)
      const apng = Buffer.concat(chunks)
      assert.equal((await post('header', apng)).status, 413)
      assert.equal((await post('thumbnail', apng)).status, 413)
      const mpf = Buffer.concat([
        jpeg.subarray(0, 2),
        Buffer.from([255, 226, 0, 6, 77, 80, 70, 0]),
        jpeg.subarray(2),
      ])
      assert.equal((await post('validate', mpf)).status, 415)
    },
  )
})

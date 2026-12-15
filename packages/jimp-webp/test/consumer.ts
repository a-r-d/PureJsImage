import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createJimp } from '@jimp/core'
import defaultWebp, { Jimp, type WebpOptions } from '@purejsimage/jimp-webp'
import webp, { createWebpFormat } from '@purejsimage/jimp-webp/format'
import { defaultPlugins } from 'jimp'

test('read, resize and write a WebP with the configured class', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'jimp-webp-'))
  t.after(() => rm(dir, { force: true, recursive: true }))
  const source = new Jimp({ width: 64, height: 32, color: 0x53bdf5ff })
  await source.write(`${dir}/photo.webp`, { lossless: true })
  const image = await Jimp.read(`${dir}/photo.webp`)
  await image.resize({ w: 32 }).write(`${dir}/thumbnail.webp`)
  const preview = await Jimp.read(`${dir}/thumbnail.webp`)
  assert.deepEqual([preview.width, preview.height, preview.mime], [32, 16, 'image/webp'])
  const png = await Jimp.read(await preview.getBuffer('image/png'))
  assert.deepEqual(png.bitmap.data, preview.bitmap.data)
})

test('the standalone format keeps alpha in lossy and lossless WebP', async () => {
  assert.equal(defaultWebp, webp)
  const CustomJimp = createJimp({ formats: [webp], plugins: defaultPlugins })
  const image = new CustomJimp({ width: 73, height: 35, color: 0x53bdf5ff })
  image.setPixelColor(0xffdb17a5, 3, 5)
  image.setPixelColor(0x2000f800, 2, 2)
  const pixels = Buffer.from(image.bitmap.data)
  const encoded = await image.getBuffer('image/webp', { lossless: true })
  assert.ok(Buffer.isBuffer(encoded))
  assert.equal(encoded.toString('ascii', 12, 16), 'VP8L')
  const decoded = await Jimp.read(encoded)
  assert.deepEqual(decoded.bitmap.data, pixels)
  const lossy = await decoded.getBuffer('image/webp', { quality: 72 })
  assert.ok(lossy.includes('VP8 '))
  const preview = await CustomJimp.read(lossy)
  assert.deepEqual([preview.width, preview.height], [73, 35])
  for (let i = 3; i < pixels.length; i += 4) assert.equal(preview.bitmap.data[i], pixels[i])
  assert.deepEqual(image.bitmap.data, pixels)
  assert.deepEqual(decoded.bitmap.data, pixels)
})

test('WebP encoder options work with the configured class', async () => {
  const photo = new Jimp({ width: 19, height: 161, color: 0x53bdf5a5 })
  const options: WebpOptions = { lossless: true, nearLossless: 0, effort: 0 }
  const rounded = await Jimp.read(await photo.getBuffer('image/webp', options))
  assert.notEqual(rounded.getPixelColor(1, 1), photo.getPixelColor(1, 1))
  assert.equal(rounded.bitmap.data[3], 0xa5)
  const preview = await photo.getBuffer('image/webp', { lowMemory: true, effort: 6 })
  assert.equal((await Jimp.read(preview)).height, 161)
  await assert.rejects(photo.getBuffer('image/webp', { effort: 7 }), {
    code: 'INVALID_INPUT',
    message: /effort/,
  })
  await assert.rejects(photo.getBuffer('image/webp', { lowMemory: true, lossless: true }), {
    code: 'INVALID_INPUT',
    message: /lowMemory/,
  })
})

test('lossless WebP keeps the pixels in the color space Jimp reports', async () => {
  const options = { width: 8, height: 8, color: 0x53bdf5a5, colorSpace: 'display-p3' } as const
  const photo = new Jimp(options)
  const bytes = await photo.getBuffer('image/webp', { lossless: true })
  const decoded = await Jimp.read(bytes)
  if ('colorSpace' in photo) {
    assert.equal(photo.colorSpace, 'display-p3')
    assert.ok(bytes.includes('ICCP'))
    assert.ok('colorSpace' in decoded)
    assert.equal(decoded.colorSpace, photo.colorSpace)
  }
  assert.deepEqual(decoded.bitmap.data, photo.bitmap.data)
})

test('custom limits apply to WebP bytes and pixels independently', async () => {
  assert.throws(() => createWebpFormat({ maxPixels: 0 }), {
    code: 'INVALID_INPUT',
    message: /maxPixels/,
  })
  assert.throws(() => createWebpFormat({ maxInputBytes: 0.1 }), {
    code: 'INVALID_INPUT',
    message: /maxInputBytes/,
  })
  const image = new Jimp({ width: 32, height: 32, color: 0x53bdf5ff })
  const bytes = await image.getBuffer('image/webp', { lossless: true })
  const Small = createJimp({
    formats: [createWebpFormat({ maxPixels: 1024, maxInputBytes: bytes.length })],
    plugins: defaultPlugins,
  })
  const verified = await Small.read(bytes)
  assert.deepEqual(await verified.getBuffer('image/webp', { lossless: true }), bytes)
  await assert.rejects(Small.read(Buffer.concat([bytes, Buffer.alloc(1)])), {
    code: 'LIMIT_EXCEEDED',
    message: /maxInputBytes/,
  })
  await assert.rejects(verified.resize({ w: 33 }).getBuffer('image/webp'), {
    code: 'LIMIT_EXCEEDED',
    message: /maxPixels/,
  })
  const Tiny = createJimp({ formats: [createWebpFormat({ maxPixels: 1023 })] })
  await assert.rejects(Tiny.read(bytes), { code: 'LIMIT_EXCEEDED', message: /maxPixels/ })
})

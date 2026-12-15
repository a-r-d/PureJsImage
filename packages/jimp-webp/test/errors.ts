import assert from 'node:assert/strict'
import test from 'node:test'
import webp, { Jimp } from '@purejsimage/jimp-webp'
import { encodeWebpAnimation } from 'purejsimage/codecs/webp'

test('rejects malformed WebP, oversized files and out-of-range quality', async () => {
  const image = new Jimp({ width: 17, height: 9, color: 0x53bdf5ff })
  const bytes = await image.getBuffer('image/webp')
  assert.deepEqual(bytes, await image.getBuffer('image/webp', { quality: 80 }))
  await assert.rejects(Jimp.read(bytes.subarray(0, 18)), { code: 'TRUNCATED_INPUT' })
  const oversized = Buffer.alloc(16_000_001)
  bytes.copy(oversized)
  await assert.rejects(Jimp.read(oversized), { code: 'LIMIT_EXCEEDED' })
  await assert.rejects(image.getBuffer('image/webp', { quality: 101 }), {
    code: 'INVALID_INPUT',
    message: /quality/,
  })
})

test('rejects animations even when only one frame is present', async () => {
  for (const colors of [[0], [0, 255]]) {
    const frames = colors.map((red) => ({ data: Uint8Array.of(red, 0, 0, 255), durationMs: 100 }))
    const chunks: Uint8Array[] = []
    for await (const chunk of encodeWebpAnimation(frames, { width: 1, height: 1, lossless: true }))
      chunks.push(chunk)
    const buffer = Buffer.concat(chunks)
    const expected = {
      code: 'UNSUPPORTED_OPERATION',
      message: /still images only/,
    }
    await assert.rejects(Jimp.read(buffer), expected)
    await assert.rejects(webp().decode(Uint8Array.from(buffer)), expected)
  }
})

test('the default limit accepts 20 megapixels and rejects a larger bitmap', async () => {
  // Empty data reaches the row length check only after dimension validation.
  const photo = { width: 5000, height: 4000, data: Buffer.alloc(0) }
  await assert.rejects(webp().encode(photo), { code: 'INVALID_INPUT', message: /pixel rows/ })
  await assert.rejects(webp().encode({ ...photo, height: 4001 }), {
    code: 'LIMIT_EXCEEDED',
    message: /maxPixels/,
  })
})

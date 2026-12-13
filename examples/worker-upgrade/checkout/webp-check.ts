import assert from 'node:assert/strict'
import sharp from 'sharp'
import { localWorker } from '../local.ts'

// Use an alpha pattern that libwebp compresses even in the lossy color case.
const width = 1600
const height = 1200
const rgba = Buffer.alloc(width * height * 4)
for (let y = 0; y < height; y++) {
  for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4
    rgba[i] = Math.round((240 * x) / width)
    rgba[i + 1] = Math.round((245 * y) / height)
    rgba[i + 2] = Math.round((215 * (y + x)) / (width + height))
    rgba[i + 3] = (((x >> 5) + (y >> 4)) % 4) * 60 + 50
  }
}
const mf = await localWorker('checkout/webp.ts')
try {
  for (const lossless of [true, false]) {
    const body = await sharp(rgba, { raw: { width, height, channels: 4 } })
      .webp({ lossless, quality: 85, alphaQuality: 100 })
      .toBuffer()
    const chunk = lossless ? 'VP8L' : 'ALPH'
    let offset = 12
    while (offset + 8 <= body.length && body.toString('ascii', offset, offset + 4) !== chunk) {
      const size = body.readUInt32LE(offset + 4)
      offset += 8 + size + (size & 1)
    }
    assert(offset + 8 < body.length)
    if (!lossless) assert.equal(body.readUInt8(offset + 8) & 3, 1)
    const post = (path: string) =>
      mf.dispatchFetch(`http://localhost/${path}`, { method: 'POST', body })

    const denied = await post('restricted')
    assert.equal(denied.status, 413)
    assert.equal(await denied.text(), 'LIMIT_EXCEEDED')
    const pixels = await post('pixels')
    assert.equal(pixels.status, 200)
    const expected = await sharp(body).ensureAlpha().raw().toBuffer()
    assert(
      Buffer.from(await pixels.arrayBuffer()).equals(expected),
      `${chunk} differs from libwebp`,
    )
    const preview = await post('preview')
    assert.equal(preview.status, 200)
    assert.equal(preview.headers.get('Content-Type'), 'image/jpeg')
    const bytes = Buffer.from(await preview.arrayBuffer())
    const edited = await post('from-pixels')
    assert.equal(edited.status, 200)
    assert(bytes.equals(Buffer.from(await edited.arrayBuffer())), 'Direct and RGBA previews differ')
    const { info } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true })
    assert.deepEqual([info.width, info.height], [960, 720])
    console.log(chunk, body.length, 'bytes, matched libwebp, 960 × 720 JPEG', bytes.length, 'bytes')
  }
} finally {
  await mf.dispose()
}

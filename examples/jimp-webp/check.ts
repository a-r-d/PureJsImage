import assert from 'node:assert/strict'

// Exercise the compiled JavaScript in a fresh process without the WebAssembly global.
Object.defineProperty(globalThis, 'WebAssembly', { value: undefined })
const { JimpWithWebp } = await import('./format.ts')
const { encodeWebpAnimation } = await import('purejsimage/codecs/webp')

const image = new JimpWithWebp({ width: 73, height: 35, color: 0x53bdf5ff })
image.setPixelColor(0xffdb17a5, 3, 5)
image.setPixelColor(0x2000f800, 2, 2)
const pixels = Buffer.from(image.bitmap.data)
const encoded = await image.getBuffer('image/webp', { lossless: true })
assert.ok(Buffer.isBuffer(encoded))
assert.equal(encoded.toString('ascii', 8, 12), 'WEBP')
assert.equal(encoded.toString('ascii', 12, 16), 'VP8L')
assert.deepEqual(image.bitmap.data, pixels)
const decoded = await JimpWithWebp.read(encoded)
assert.deepEqual(decoded.bitmap.data, pixels)

const png = await decoded.resize({ w: 32 }).getBuffer('image/png')
const resized = await JimpWithWebp.read(png)
const lossy = await resized.getBuffer('image/webp', { quality: 80 })
assert.ok(lossy.includes('VP8 '))
const preview = await JimpWithWebp.read(lossy)
assert.deepEqual([preview.width, preview.height], [32, resized.height])
for (let i = 3; i < preview.bitmap.data.length; i += 4)
  assert.equal(preview.bitmap.data[i], resized.bitmap.data[i])

await assert.rejects(JimpWithWebp.read(encoded.subarray(0, 18)))
const oversized = Buffer.alloc(16_000_001)
encoded.copy(oversized)
await assert.rejects(JimpWithWebp.read(oversized), { code: 'LIMIT_EXCEEDED' })

async function animation(colors: number[]) {
  const chunks: Uint8Array[] = []
  const frames = colors.map((red) => ({ data: Uint8Array.of(red, 0, 0, 255), durationMs: 100 }))
  for await (const chunk of encodeWebpAnimation(frames, { width: 1, height: 1, lossless: true }))
    chunks.push(chunk)
  return Buffer.concat(chunks)
}

await assert.rejects(JimpWithWebp.read(await animation([0])), /only reads still WebP/)
await assert.rejects(JimpWithWebp.read(await animation([0, 255])), /only reads still WebP/)
console.log('WebP round trip, PNG resize, alpha and input checks passed.')

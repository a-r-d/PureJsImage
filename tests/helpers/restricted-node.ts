import assert from 'node:assert/strict'

assert.ok(process.permission)
for (const scope of ['fs.write', 'worker', 'child'])
  assert.equal(process.permission.has(scope), false)
assert.equal(process.permission.has('fs.read', 'package.json'), false)
if (process.allowedNodeEnvironmentFlags.has('--allow-net')) {
  assert.equal(process.permission.has('net'), false)
}

// Remove optional APIs before loading modules that select a path at import time.
for (const name of ['WebAssembly', 'Float16Array', 'fetch']) {
  assert.ok(Reflect.deleteProperty(globalThis, name))
}
assert.ok(Reflect.deleteProperty(DataView.prototype, 'getFloat16'))
assert.ok(Reflect.deleteProperty(Uint8Array, 'fromBase64'))
assert.ok(Reflect.deleteProperty(Uint8Array, 'fromHex'))

const { createImageLibrary } = await import('../../src/index.ts')
const { pngCodec } = await import('../../src/codec-entries/png.ts')
const { rasterBlockToNumericTile } = await import('../../src/scientific/numeric-tile.ts')
const { openImage } = await import('./xisf-inline.ts')

const images = createImageLibrary([pngCodec])
const photo = images.fromRaw(new Uint8Array(16 * 16 * 3).fill(42), {
  width: 16,
  height: 16,
  format: 'rgb8',
})
const input = await photo.png().toBuffer()
const thumbnail = await (await images.open(input)).resize({ width: 2 }).png().toBuffer()
const pixels = await (await images.open(thumbnail)).toRaw({ format: 'rgba8' })
assert.equal(pixels.width, 2)
assert.equal(pixels.height, 2)
assert.deepEqual(
  pixels.data,
  Uint8Array.from({ length: 16 }, (_, i) => (i % 4 === 3 ? 255 : 42)),
)

const tile = rasterBlockToNumericTile({
  x: 0,
  y: 0,
  width: 2,
  height: 1,
  stride: 4,
  format: { sampleType: 'float16', channels: 1, planar: false },
  data: Uint8Array.of(0x3c, 0, 0xc0, 0),
})
assert.deepEqual(tile.data, Float32Array.of(1, -2))
tile.release()

assert.deepEqual(await openImage('base64', 'AQI=', 2), [1, 2])
assert.deepEqual(await openImage('hex', '0102', 2), [1, 2])
console.log('ok')

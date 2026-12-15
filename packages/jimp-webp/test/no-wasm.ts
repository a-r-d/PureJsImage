import assert from 'node:assert/strict'
import test from 'node:test'

// Node needs WebAssembly to load .ts files. Disable it after stripping types,
// before the isolated test process loads the built package or its dependencies.
Object.defineProperty(globalThis, 'WebAssembly', { value: undefined })

test('compiled plugin reads and writes without WebAssembly', async () => {
  const { Jimp } = await import('@purejsimage/jimp-webp')
  const photo = new Jimp({ width: 5, height: 7, color: 0xffdb17a5 })
  const bytes = await photo.getBuffer('image/webp', { lossless: true })
  assert.deepEqual((await Jimp.read(bytes)).bitmap.data, photo.bitmap.data)
})

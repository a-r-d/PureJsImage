import { expect, it } from 'vitest'
import { pngCodec } from '../src/codec-entries/png.ts'
import { createImageLibrary } from '../src/index.ts'
import { createPlaceholder, type PlaceholderOptions } from '../src/placeholder.ts'

const images = createImageLibrary([pngCodec])
const one = { format: 'rgba8', width: 1, height: 1 } as const
const single = { componentsX: 1, componentsY: 1 }
const square = { format: 'rgb8', width: 32, height: 32 } as const

it('keeps the dominant bucket separate from the linear-light average in the BlurHash', async () => {
  const pixels = new Uint8Array(32 * 32 * 3)
  for (let i = 0; i < 32 * 32; i++) pixels[3 * i + (i % 32 < 24 ? 0 : 2)] = 255
  const image = images.fromRaw(pixels, square)
  // Independent vectors from blurhash 2.0.5 (npm) and blurhash 1.1.5 (Python).
  expect(await createPlaceholder(image)).toEqual({
    dominantColor: '#ff0000',
    blurHash: 'L~P*de|UA{$1sWo0a}jsfQfQfQfQ',
  })
  expect((await createPlaceholder(image, single)).blurHash).toBe('00P*de')
})

it('scales negative AC peaks and preserves the horizontal and vertical component order', async () => {
  const pixels = new Uint8Array(32 * 32 * 3)
  for (let y = 0; y < 32; y++)
    for (let x = 0; x < 32; x++) pixels.set([x * 8, y * 8, (x + y) * 4], (32 * y + x) * 3)
  const image = images.fromRaw(pixels, square)
  // This gradient has its strongest coefficient below zero. The Python encoder
  // uses its magnitude when setting the range of the signed AC values.
  const result = await createPlaceholder(image, { componentsX: 2, componentsY: 4 })
  expect(result.blurHash).toBe('SxH2cg2kl?WGgLfknjWo')
  const full = await createPlaceholder(image, { componentsX: 9, componentsY: 9 })
  expect(full.blurHash).toHaveLength(166)
  expect(full.blurHash[0]).toBe('|')
})

it('averages similar colors within the winning bucket and honors a crop before sampling', async () => {
  const pixels = new Uint8Array(32 * 32 * 3)
  for (let i = 0; i < 32 * 32; i++) {
    const x = i % 32
    pixels.set(x < 10 ? [2, 4, 6] : x < 20 ? [12, 14, 16] : [255, 0, 0], i * 3)
  }
  const input = await images.fromRaw(pixels, square).png().toBuffer()
  const image = await images.open(input)
  expect((await createPlaceholder(image)).dominantColor).toBe('#07090b')
  const crop = image.crop({ x: 20, y: 0, width: 12, height: 32 })
  expect(await createPlaceholder(crop, single)).toEqual({
    dominantColor: '#ff0000',
    blurHash: '00TI:j',
  })
})

it('flattens alpha on the selected background and ignores hidden RGB without mutating input', async () => {
  const pixels = Uint8Array.of(255, 31, 83, 0)
  const image = images.fromRaw(pixels, { ...one, ownership: 'borrow' })
  expect(await createPlaceholder(image, single)).toEqual({
    dominantColor: '#ffffff',
    blurHash: '00TSUA',
  })
  expect(await createPlaceholder(image, { ...single, background: '#123456' })).toEqual({
    dominantColor: '#123456',
    blurHash: '0027F4',
  })
  expect(pixels).toEqual(Uint8Array.of(255, 31, 83, 0))
  const half = images.fromRaw(Uint8Array.of(0, 0, 0, 128), one)
  expect((await createPlaceholder(half)).dominantColor).toBe('#7f7f7f')
})

it('uses display samples from 16-bit images and requires an explicit range for floats', async () => {
  const gray = images.fromRaw(Uint16Array.of(32768), { ...one, format: 'gray16' })
  expect((await createPlaceholder(gray, single)).dominantColor).toBe('#808080')
  const float = images.fromRaw(Float32Array.of(0.5), { ...one, format: 'grayf32' })
  await expect(createPlaceholder(float)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
})

it('validates components and background, and respects abort and image limits', async () => {
  const image = images.fromRaw(Uint8Array.of(255, 0, 0, 255), {
    ...one,
    limits: { maxPixels: 64 },
  })
  const invalid: PlaceholderOptions[] = [
    { componentsX: 0 },
    { componentsY: 10 },
    { componentsX: 2.5 },
    { componentsY: NaN },
    { background: '#fff' },
    { background: '#123456ff' },
    { background: '#x00000' },
  ]
  for (const options of invalid)
    await expect(createPlaceholder(image, options)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  const error = new Error('cancelled')
  await expect(createPlaceholder(image, { signal: AbortSignal.abort(error) })).rejects.toBe(error)
  await expect(createPlaceholder(image)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  await expect(createPlaceholder(image.png())).rejects.toMatchObject({
    code: 'UNSUPPORTED_OPERATION',
  })
})

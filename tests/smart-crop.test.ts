import sharp from 'sharp'
import { expect, it } from 'vitest'
import { jpegCodec } from '../src/codecs/jpeg.ts'
import { pngCodec } from '../src/codecs/png.ts'
import { explainImage } from '../src/evidence.ts'
import { createImageLibrary } from '../src/index.ts'
import { compositeGravities } from '../src/pipeline.ts'
import { resizePlan } from '../src/resize.ts'
import { smartCrop, trimTransparent } from '../src/smart-crop.ts'
import { jpegWithExifOrientation } from './helpers/jpegxl-untagged-input.ts'

const images = createImageLibrary([jpegCodec, pngCodec])
const square = { width: 48, height: 48 }
const pixels = new Uint8Array(160 * 48 * 4)
for (let y = 8; y < 40; y++)
  for (let x = 128; x < 156; x++) pixels.set([255, ((x + y) % 2) * 255, 0, 255], (y * 160 + x) * 4)
const png = (data = pixels) =>
  sharp(data, { raw: { width: 160, height: 48, channels: 4 } })
    .png()
    .toBuffer()

it.each(compositeGravities)('places cover and contain at %s', (position) => {
  const x = position.includes('west') ? 0 : position.includes('east') ? 48 : 24
  const y = position.includes('north') ? 0 : position.includes('south') ? 48 : 24
  expect(resizePlan(96, 48, { ...square, position }).cropX).toBe(x)
  expect(resizePlan(48, 96, { ...square, position }).cropY).toBe(y)
  expect(resizePlan(48, 48, { ...square, width: 96, position, fit: 'contain' }).padX).toBe(x)
  expect(resizePlan(48, 48, { ...square, height: 96, position, fit: 'contain' }).padY).toBe(y)
})

it('selects the same half-pixel extent on either axis and keeps the last column', async () => {
  const data = Uint8Array.from({ length: 121 }, (_, i) => (i % 11 === 7 ? 255 : 0))
  const image = images.fromRaw(data, { width: 11, height: 11, format: 'gray8' })
  const portrait = await smartCrop(image, { width: 15, height: 22, position: 'northwest' })
  const landscape = await smartCrop(image, { width: 22, height: 15, position: 'northwest' })
  // 11 * 15 / 22 is exactly 7.5. Both crops must keep eight source samples.
  expect(portrait.region).toEqual({ x: 0, y: 0, width: 8, height: 11 })
  expect(landscape.region.height).toBe(portrait.region.width)
  const expected = image
    .crop({ x: 0, y: 0, width: 8, height: 11 })
    .resize({ width: 15, height: 22, fit: 'fill' })
  expect(await portrait.image.toRaw()).toEqual(await expected.toRaw())
})

it('uses the same luma bins as grayscale when choosing an entropy crop', async () => {
  // The first pixel has luma 127.5. All four samples belong to bin 128.
  const data = new Uint8Array(12).fill(128)
  data.set([30, 153, 162])
  const image = images.fromRaw(data, { width: 4, height: 1, format: 'rgb8' })
  const gray = await image.grayscale().toRaw()
  const reference = images.fromRaw(gray.data, { width: 4, height: 1, format: 'gray8' })
  const options = { width: 2, height: 1, position: 'entropy' } as const
  const crop = await smartCrop(image, options)
  expect(crop.region).toEqual((await smartCrop(reference, options)).region)
  expect(crop.region.x).toBe(1)
  expect([...(await crop.image.toRaw()).data]).toEqual(Array(6).fill(128))
})

it('clamps and snapshots focal points and validates coordinates', async () => {
  const image = await images.open(await png())
  const position = { x: 1, y: 0 }
  const pipeline = image.resize({ ...square, position })
  const plan = smartCrop(image, { ...square, position })
  position.x = 0
  expect((await plan).region.x).toBe(112)
  expect(await pipeline.png().toBuffer()).toEqual(
    await image
      .crop({ ...square, x: 112, y: 0 })
      .png()
      .toBuffer(),
  )
  expect((await smartCrop(image, { ...square, position })).region.x).toBe(0)
  for (const x of [-1, 1.1, NaN, Infinity])
    expect(() => image.resize({ ...square, position: { x, y: 0 } })).toThrow()
  expect(() => image.resize({ ...square, position, fit: 'contain' })).toThrow()
  await expect(smartCrop(image.autoOrient(), square)).rejects.toMatchObject({
    code: 'UNSUPPORTED_OPERATION',
  })
  await expect(smartCrop(image, { ...square, signal: AbortSignal.abort() })).rejects.toThrow()
})

it.each([1, 2, 3, 4, 5, 6, 7, 8])(
  'matches display-space cropping for EXIF %i',
  async (orientation) => {
    const source = await sharp(pixels, { raw: { width: 160, height: 48, channels: 4 } })
      .jpeg()
      .toBuffer()
    const image = await images.open(jpegWithExifOrientation(source, orientation))
    const result = await smartCrop(image, { ...square, position: 'northeast' })
    expect(result.region).toEqual({
      ...square,
      x: [1, 4, 7, 8].includes(orientation) ? 112 : 0,
      y: 0,
    })
    expect((await explainImage(result.image.png())).decoderRegion).toEqual(result.region)
    const reference = image.autoOrient().crop({ ...square, x: orientation < 5 ? 112 : 0, y: 0 })
    expect(await result.image.png().toBuffer()).toEqual(await reference.png().toBuffer())
    const attention = await smartCrop(image, square)
    expect(attention.region.x).toBeGreaterThanOrEqual(108)
  },
)

it('ignores hidden RGB, centers ties and trims to the last visible sample', async () => {
  const data = pixels.slice()
  for (let i = 0; i < data.length; i += 4) if (!data[i + 3]) data[i] = i % 8 ? 255 : 0
  data[3] = 1
  const image = await images.open(await png(data))
  expect((await smartCrop(image, square)).region.x).toBe(112)
  expect((await trimTransparent(image)).region).toEqual({ x: 0, y: 0, width: 156, height: 40 })
  const trimmed = await trimTransparent(image, { threshold: 1 })
  expect(trimmed.region).toEqual({ x: 128, y: 8, width: 28, height: 32 })
  expect(await sharp(await trimmed.image.png().toBuffer()).metadata()).toMatchObject({
    width: 28,
    height: 32,
  })
  await expect(trimTransparent(image, { threshold: 256 })).rejects.toThrow()
  const blank = await images.open(await png(new Uint8Array(data.length)))
  expect((await smartCrop(blank, square)).region.x).toBe(56)
  expect(await trimTransparent(blank)).toMatchObject({
    empty: true,
    region: { x: 0, y: 0, width: 1, height: 1 },
  })
  const opaque = await images.open(
    await sharp(await png())
      .removeAlpha()
      .png()
      .toBuffer(),
  )
  expect((await trimTransparent(opaque)).region).toEqual({ x: 0, y: 0, width: 160, height: 48 })
  expect((await trimTransparent(opaque, { threshold: 255 })).empty).toBe(true)
})

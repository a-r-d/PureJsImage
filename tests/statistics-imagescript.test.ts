import { Colors, Image as ImageScript } from 'imagescript'
import { expect, it } from 'vitest'
import { createImageLibrary } from '../src/index.ts'
import { averageColor, dominantColor } from '../src/statistics.ts'

const images = createImageLibrary([])
const foreground = { ignoreBlack: true, ignoreWhite: true, minAlpha: 128 }

it('matches ImageScript mean and dominant colors around the alpha and RGB cutoffs', async () => {
  const black = [0, 0, 0, 255]
  const white = [255, 255, 255, 255]
  const red = [255, 0, 0, 255]
  const blue = [0, 0, 255, 255]
  for (const pixels of [
    [red, blue],
    [red, [240, 0, 0, 128], [241, 0, 0, 127], [255, 0, 0, 0]],
    [[59, 12, 30, 255], [60, 1, 16, 255], [63, 9, 27, 255], white],
    [[196, 255, 255, 255], [195, 249, 242, 255], black, black],
    [black, black, white, white, white, red],
    [white, black, white, [255, 0, 0, 127]],
  ]) {
    const reference = new ImageScript(pixels.length, 1)
    const data = Uint8Array.from(pixels.flat())
    reference.bitmap.set(data)
    const image = images.fromRaw(data, { width: pixels.length, height: 1, format: 'rgba8' })
    const [r, g, b] = Colors.toRGB(reference.averageColor())
    expect(await averageColor(image)).toEqual({ r, g, b })
    for (const options of [
      {},
      { ignoreBlack: false },
      { ignoreWhite: false },
      { threshold: 0.5 },
      { threshold: 256 },
    ]) {
      const [r, g, b] = Colors.toRGB(reference.dominantColor(options))
      expect(await dominantColor(image, { ...foreground, ...options })).toMatchObject({ r, g, b })
    }
  }
})

it('preserves the default palette behavior and ignores hidden RGB', async () => {
  const image = images.fromRaw(Uint8Array.of(4, 9, 11, 0, 255, 0, 0, 1, 12, 22, 32, 127), {
    width: 3,
    height: 1,
    format: 'rgba8',
  })
  expect(await dominantColor(image)).toEqual({ r: 12, g: 22, b: 32, count: 1 })
  expect(await dominantColor(image, foreground)).toBeNull()
  expect(await averageColor(image)).toEqual({ r: 14, g: 22, b: 32 })
  const hidden = image.crop({ x: 0, y: 0, width: 1, height: 1 })
  expect(await averageColor(hidden)).toEqual({ r: 0, g: 0, b: 0 })
  expect(await dominantColor(hidden)).toBeNull()
})

it('counts the accepted pixels across blocks, excludes stride padding and falls back on a plain background', async () => {
  const height = 512
  const data = new Uint8Array(height * 8).fill(255)
  data.set([100, 120, 140, 102, 124, 142], 8 * 400)
  const image = images.fromRaw(data, { width: 2, height, stride: 8, format: 'rgb8' })
  const foregroundPixels = { r: 101, g: 122, b: 141, count: 2 }
  expect(await dominantColor(image, foreground)).toEqual(foregroundPixels)
  expect(await averageColor(image.crop({ x: 0, y: 400, width: 2, height: 1 }))).toEqual({
    r: 101,
    g: 122,
    b: 141,
  })
  expect(
    await dominantColor(image.crop({ x: 0, y: 0, width: 2, height: 400 }), foreground),
  ).toEqual({ r: 255, g: 255, b: 255, count: 800 })
  const gray = images.fromRaw(Uint8Array.of(0, 0, 111, 23, 255, 255, 109, 25), {
    width: 3,
    height: 2,
    format: 'gray8',
    stride: 4,
  })
  expect(await dominantColor(gray, foreground)).toEqual({ r: 110, g: 110, b: 110, count: 2 })
  expect(await averageColor(gray)).toEqual({ r: 122, g: 122, b: 122 })
})

it('rejects invalid options, cancellation and unconverted higher precision', async () => {
  const image = images.create({ width: 1, height: 1 })
  for (const threshold of [NaN, -1, 257])
    await expect(dominantColor(image, { threshold })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
  for (const minAlpha of [NaN, 0, 1.5, 256])
    await expect(dominantColor(image, { minAlpha })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
  const signal = AbortSignal.abort()
  await expect(averageColor(image, { signal })).rejects.toMatchObject({ name: 'AbortError' })
  await expect(dominantColor(image, { ...foreground, signal })).rejects.toMatchObject({
    name: 'AbortError',
  })
  const high = images.fromRaw(Uint16Array.of(128), { width: 1, height: 1, format: 'gray16' })
  await expect(averageColor(high)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
  await expect(dominantColor(high, foreground)).rejects.toMatchObject({
    code: 'UNSUPPORTED_OPERATION',
  })
})

import { expect, it, vi } from 'vitest'
import { openGifAnimation } from '../src/codec-entries/gif.ts'
import { openWebpAnimation } from '../src/codec-entries/webp.ts'
import { encodePngAnimation } from '../src/node-apng.ts'
import { syntheticAnimatedGif } from './helpers/animated-fixtures.ts'
import { Image } from './image-library.ts'

// The GIF contains one full frame followed by eleven small updates.
const gif = syntheticAnimatedGif()
const total = 48 * 40 * 12
const exact = { maxAnimationPixels: total }
const short = { maxAnimationPixels: total - 1 }
const tooLarge = {
  code: 'LIMIT_EXCEEDED',
  message: `Animation has ${total} pixels; maxAnimationPixels is ${total - 1}`,
}

async function makeAnimation(format: 'gif' | 'png' | 'webp') {
  if (format === 'gif') return gif
  const animation = await Image.open(gif, { animated: true })
  return format === 'png'
    ? animation.png().toBuffer()
    : animation.webp({ lossless: true }).toBuffer()
}

it.each(['gif', 'png', 'webp'] as const)(
  'bounds all %s canvas pixels before writing any frames, independently of output size',
  async (format) => {
    const input = await makeAnimation(format)
    const allowed = await Image.open(input, { animated: true, limits: exact })
    const converted = await allowed.resize({ width: 12 }).gif().toBuffer()
    expect(openGifAnimation(converted)).toMatchObject({ width: 12, height: 10, frameCount: 12 })

    const blocked = await Image.open(input, { animated: true, limits: short })
    expect((await blocked.metadata()).frames).toBe(12)
    const sink = {
      write: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
      abort: vi.fn(async () => {}),
    }
    await expect(blocked.resize({ width: 1 }).gif().toSink(sink)).rejects.toMatchObject(tooLarge)
    expect(sink.write).not.toHaveBeenCalled()
    expect(sink.abort).toHaveBeenCalledOnce()

    const last = await Image.open(input, { frame: 11, limits: short })
    const raw = await last.toRaw({ format: 'rgba8' })
    expect(raw.data.byteLength).toBe(48 * 40 * 4)
  },
)

it('counts single-frame GIF and WebP animations but routes a plain PNG to still decoding', async () => {
  const still = await Image.open(gif, { frame: 0 })
  const options = { animated: true, limits: { maxAnimationPixels: 1 } }
  for (const file of [
    await still.gif().toBuffer(),
    await still.webp({ lossless: true }).toBuffer(),
  ]) {
    const image = await Image.open(file, options)
    await expect(image.png().toBuffer()).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
      message: 'Animation has 1920 pixels; maxAnimationPixels is 1',
    })
  }
  const png = await Image.open(await still.png().toBuffer(), options)
  await expect(png.png().toBuffer()).resolves.toBeInstanceOf(Uint8Array)
})

it('checks standalone GIF and WebP animation readers at the same boundary', async () => {
  const webp = await makeAnimation('webp')
  expect(openGifAnimation(gif, { limits: exact }).frameCount).toBe(12)
  expect(() => openGifAnimation(gif, { limits: short })).toThrow(tooLarge.message)
  expect((await openWebpAnimation(webp, { limits: exact })).frameCount).toBe(12)
  await expect(openWebpAnimation(webp, { limits: short })).rejects.toMatchObject(tooLarge)
})

it('checks the standalone GIF input size before reading frame descriptors', () => {
  const open = (maxInputBytes: number) => openGifAnimation(gif, { limits: { maxInputBytes } })
  expect(open(gif.byteLength).frameCount).toBe(12)
  expect(() => open(gif.byteLength - 1)).toThrow(
    expect.objectContaining({
      code: 'LIMIT_EXCEEDED',
      message: expect.stringContaining('maxInputBytes'),
    }),
  )
})

it('rejects a declared APNG pixel total before pulling any input frames', async () => {
  const frames = vi.fn(function* () {
    yield { data: new Uint8Array(48 * 40 * 4), durationMs: 100 }
  })
  const output = encodePngAnimation(
    { [Symbol.iterator]: frames },
    {
      width: 48,
      height: 40,
      frameCount: 12,
      limits: short,
    },
  )
  await expect(output.next()).rejects.toMatchObject(tooLarge)
  expect(frames).not.toHaveBeenCalled()
})

it('requires a positive safe integer animation budget and preserves existing frame limits', async () => {
  for (const maxAnimationPixels of [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
    await expect(
      Image.open(gif, { animated: true, limits: { maxAnimationPixels } }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  }
  const image = await Image.open(gif, { animated: true, limits: { ...exact, maxFrames: 11 } })
  await expect(image.gif().toBuffer()).rejects.toThrow(/maxFrames/)
})

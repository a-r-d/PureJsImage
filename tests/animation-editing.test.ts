import sharp from 'sharp'
import { expect, it } from 'vitest'
import { gifCodec, openGifAnimation } from '../src/codec-entries/gif.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import { webpCodec } from '../src/codec-entries/webp.ts'
import { linearGradient, rectangle } from '../src/drawing.ts'
import { grain, invert, median } from '../src/filters.ts'
import { createImageLibrary } from '../src/index.ts'
import { encodePngAnimation } from '../src/node-apng.ts'
import { loadBitmapFont } from '../src/text/index.ts'

const images = createImageLibrary([pngCodec, gifCodec, webpCodec])
const width = 10,
  height = 8
async function input() {
  const frames = Array.from({ length: 4 }, (_, frame) => ({
    data: Uint8Array.from({ length: width * height * 4 }, (_, i) =>
      i % 4 === 3 ? 255 : i % 4 === 0 && Math.floor(i / 4) % width <= frame ? 100 + frame : 0,
    ),
    durationMs: 100 + 10 * frame,
  }))
  const chunks: Uint8Array[] = []
  for await (const b of encodePngAnimation(frames, {
    width,
    height,
    frameCount: frames.length,
    loop: 2,
  }))
    chunks.push(b)
  return Buffer.concat(chunks)
}
async function pixels(bytes: Uint8Array, frame: number) {
  return (await (await images.open(bytes, { frame })).toRaw({ format: 'rgba8' })).data
}
it.each(['png', 'gif', 'webp'] as const)(
  'edits selected %s frames, retaining composited pixels and replacing delays',
  async (format) => {
    const source = await images.open(await input(), { animated: true })
    const bytes = await (format === 'webp'
      ? source.webp({ lossless: true })
      : format === 'gif'
        ? source.gif()
        : source.png()
    ).toBuffer()
    const times = [80, 130]
    const selected = await images.open(bytes, {
      animated: true,
      frameRange: { start: 1, count: 2 },
      delayMs: times,
    })
    times.fill(10)
    expect((await selected.metadata()).frames).toBe(2)
    const logo = await images
      .create({ width: 1, height: 1, background: '#ff0000' })
      .png()
      .toBuffer()
    const edited = selected
      .filter(invert())
      .composite(logo, { left: 4, top: 0 })
      .composite(rectangle({ x: 7, y: 3, width: 2, height: 2 }, 'blue'))
    const output = await (format === 'gif'
      ? edited.gif()
      : edited.webp({ lossless: true })
    ).toBuffer()
    const meta = await sharp(output, { animated: true }).metadata()
    expect(meta.pages).toBe(2)
    expect(meta.delay).toEqual([80, 130])
    for (let frame = 0; frame < 2; frame++) {
      const data = await pixels(output, frame)
      expect(Array.from(data.slice(0, 4))).toEqual([154 - frame, 255, 255, 255])
      expect(Array.from(data.slice(16, 20))).toEqual([255, 0, 0, 255])
      expect(data[(width * 3 + 7) * 4 + 2]).toBe(255)
      expect(data[(width * 3 + 7) * 4]).toBe(0)
    }
  },
)
it('uses the same drawing, text, adjustment and filter results as individual frames', async () => {
  const bytes = await input()
  const page = await images
    .fromRaw(Uint8Array.of(255), { width: 1, height: 1, format: 'gray8' })
    .toRaw()
  const font = loadBitmapFont(
    'info size=1\ncommon lineHeight=1 base=1 pages=1\nchar id=65 x=0 y=0 width=1 height=1 xoffset=0 yoffset=0 xadvance=1 page=0',
    [page],
  )
  const gradient = linearGradient({ x: 0, y: 0 }, { x: 4, y: 0 }, [
    { offset: 0, color: 'red' },
    { offset: 1, color: 'blue' },
  ])
  const source = await images.open(bytes, { animated: true, frameRange: { start: 2 }, delayMs: 90 })
  const edit = (im: typeof source) =>
    im
      .resize({ width: 7, kernel: 'mitchell' })
      .blur()
      .filter(median())
      .modulate({ brightness: 0.7 })
      .filter(grain({ seed: 3 }))
      .text('AA', { left: 0, top: 1, size: 2, font, gradient })
  const output = await edit(source).png().toBuffer()
  expect((await (await images.open(output)).metadata()).frames).toBe(2)
  for (const i of [0, 1]) {
    const ref = await edit(await images.open(bytes, { frame: i + 2 })).toRaw()
    expect(await pixels(output, i)).toEqual(ref.data)
  }
  const webp = await (await images.open(output, { animated: true }))
    .webp({ lossless: true })
    .toBuffer()
  expect((await sharp(webp, { animated: true }).metadata()).delay).toEqual([90, 90])
})
it('rejects invalid ranges and mismatched durations, counts even skipped source frames against limits', async () => {
  const bytes = await input()
  await expect(images.open(bytes, { delayMs: 50 })).rejects.toThrow()
  for (const delayMs of [NaN, -1, [100, -1], [], 655351])
    await expect(images.open(bytes, { animated: true, delayMs })).rejects.toThrow()
  for (const options of [{ frameRange: { start: 3, count: 2 } }, { delayMs: [1, 2] }]) {
    const image = await images.open(bytes, { animated: true, ...options })
    await expect(image.metadata()).rejects.toThrow()
    await expect(image.png().toBuffer()).rejects.toThrow()
  }
  const limited = await images.open(bytes, {
    animated: true,
    frameRange: { start: 1, count: 1 },
    limits: { maxAnimationPixels: 240 },
  })
  await expect(limited.png().toBuffer()).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
})

it('decodes a clipped logo once per render and never shares it across executions', async () => {
  let calls = 0
  const counted = {
    ...pngCodec,
    async createDecoder(...args: Parameters<NonNullable<typeof pngCodec.createDecoder>>) {
      const create = pngCodec.createDecoder
      if (!create) throw new Error('Missing decoder')
      calls++
      return create(...args)
    },
  }
  const lib = createImageLibrary([counted])
  const logo = await images.create({ width: 6, height: 2, background: '#00ff00' }).png().toBuffer()
  const job = (await lib.open(await input(), { animated: true }))
    .composite(logo, { left: 8, top: 7 })
    .png()
  const one = await job.toBuffer()
  expect(calls).toBe(1)
  const two = await job.toBuffer()
  expect(calls).toBe(2)
  expect(one).toEqual(two)
  for (let i = 0; i < 4; i++)
    expect(Array.from((await pixels(one, i)).slice(-4))).toEqual([0, 255, 0, 255])
})

it('retains the delay of a single opaque frame when exporting to GIF', async () => {
  const selected = await images.open(await input(), {
    animated: true,
    frameRange: { start: 2, count: 1 },
    delayMs: 450,
  })
  const gif = openGifAnimation(await selected.gif().toBuffer())
  const delays = []
  for await (const frame of gif.frames()) delays.push(frame.durationMs)
  expect(delays).toEqual([450])
})

it('treats explicit timing on a static PNG as a single frame with a source pixel budget', async () => {
  const bytes = await images.create({ width: 3, height: 2, background: '#ff0000' }).png().toBuffer()
  const options = { animated: true, frameRange: { start: 0, count: 1 }, delayMs: 240 }
  const clip = await images.open(bytes, options)
  expect((await clip.metadata()).frames).toBe(1)
  const output = await clip.filter(invert()).png().toBuffer()
  expect([...(await pixels(output, 0)).slice(0, 4)]).toEqual([0, 255, 255, 255])
  const frame = Buffer.from(output)
  const first = frame.indexOf('fcTL')
  expect(first).toBeGreaterThan(0)
  expect(frame.readUInt16BE(first + 24)).toBe(240)
  expect(frame.readUInt16BE(first + 26)).toBe(1000)
  const blocked = await images.open(bytes, { ...options, limits: { maxAnimationPixels: 5 } })
  await expect(blocked.png().toBuffer()).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
})

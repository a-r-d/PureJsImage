import sharp from 'sharp'
import { expect, it } from 'vitest'
import { encodeGifAnimation, gifCodec, openGifAnimation } from '../src/codec-entries/gif.ts'
import { createImageLibrary } from '../src/index.ts'
import { restorePreviousGif } from './helpers/animated-fixtures.ts'

const images = createImageLibrary([gifCodec])

it('selecting a GIF frame agrees with playback after restore-to-previous disposal', async () => {
  const bytes = restorePreviousGif()
  for await (const frame of openGifAnimation(bytes).frames()) {
    if (frame.index === 2) {
      expect([...frame.data]).toEqual([255, 0, 0, 255, 0, 0, 255, 255, 255, 0, 0, 255])
    }
    const image = await images.open(bytes, { frame: frame.index })
    expect((await image.toRaw({ format: 'rgba8' })).data).toEqual(frame.data)
  }
})

it('clears opaque full and partial GIF frames to transparent in an independent decoder', async () => {
  const frames = [
    { data: Uint8Array.of(255, 0, 0, 255, 255, 0, 0, 255), durationMs: 100 },
    { data: Uint8Array.of(0, 0, 0, 0, 0, 255, 0, 255), durationMs: 100 },
    { data: Uint8Array.of(0, 0, 255, 255, 0, 255, 0, 255), durationMs: 100 },
    { data: Uint8Array.of(0, 0, 0, 0, 0, 255, 0, 255), durationMs: 100 },
  ]
  const chunks: Uint8Array[] = []
  for await (const chunk of encodeGifAnimation(frames, { width: 2, height: 1 })) chunks.push(chunk)
  const pixels = await sharp(Buffer.concat(chunks), { animated: true })
    .ensureAlpha()
    .raw()
    .toBuffer()
  expect(pixels).toEqual(Buffer.concat(frames.map((frame) => frame.data)))
})

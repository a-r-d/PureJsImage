import { Image } from 'imagescript'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { watermark } from '../examples/migrations/imagescript.ts'

it('matches ImageScript grayscale and places the additive watermark at the top left', async () => {
  const input = new Image(2, 2)
  // The last row checks the exact grayscale weights and rounding at 52.5.
  input.bitmap.set([255, 0, 0, 64, 0, 255, 0, 127, 0, 207, 35, 255, 1, 53, 185, 128])
  const stamp = new Image(1, 1)
  stamp.bitmap.set([40, 20, 190, 255])
  const encoded = await watermark(await input.encodePNG(), await stamp.encodePNG())
  const actual = await sharp(encoded).ensureAlpha().raw().toBuffer()
  const expected = input.grayscale().composite(stamp, { mode: 'add' }).bitmap
  expect([...actual]).toEqual([...expected])
})

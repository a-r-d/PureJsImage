import { Image } from 'imagescript'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { watermark } from '../examples/migrations/imagescript.ts'

it('migrates grayscale and additive watermarking while keeping source alpha', async () => {
  const input = new Image(2, 1)
  input.bitmap.set([255, 0, 0, 64, 0, 255, 0, 127])
  const stamp = new Image(1, 1)
  stamp.bitmap.set([40, 20, 190, 255])
  const encoded = await watermark(await input.encodePNG(), await stamp.encodePNG())
  const actual = await sharp(encoded).ensureAlpha().raw().toBuffer()
  const expected = input.grayscale().composite(stamp, { x: 0, y: 0, mode: 'add' }).bitmap
  expect([...actual]).toEqual([...expected])
})

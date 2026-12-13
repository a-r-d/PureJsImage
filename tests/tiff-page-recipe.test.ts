import sharp from 'sharp'
import { expect, it } from 'vitest'
import { saveTiffPageAsPng } from '../examples/recipes/tiff-page-recipe.ts'
import { encodeTiffDocument } from '../src/codecs/tiff.ts'
import { nodeRuntime } from '../src/node-runtime.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import type { PixelBlock } from '../src/pixel.ts'

const red = Uint8Array.of(255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0)
const blue = Uint8Array.of(0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255)

const singleBlock = (
  width: number,
  height: number,
  format: 'rgb8' | 'rgba8',
  data: Uint8Array,
): AsyncIterable<PixelBlock> => ({
  async *[Symbol.asyncIterator]() {
    yield {
      x: 0,
      y: 0,
      width,
      height,
      stride: width * (format === 'rgb8' ? 3 : 4),
      format,
      data,
    }
  },
})

const createTwoPageTiff = async (): Promise<Uint8Array> => {
  const sink = new Uint8ArraySink()
  await encodeTiffDocument(sink, {
    runtime: nodeRuntime,
    options: { rowsPerStrip: 1, format: 'classic' },
    pages: [
      { width: 2, height: 2, pixelFormat: 'rgb8', blocks: singleBlock(2, 2, 'rgb8', red) },
      { width: 2, height: 2, pixelFormat: 'rgb8', blocks: singleBlock(2, 2, 'rgb8', blue) },
    ],
  })
  return sink.toUint8Array()
}

it('saves page 1 (red) and page 2 (blue) from a multi-page TIFF', async () => {
  const tiffBuffer = await createTwoPageTiff()

  const png1 = await saveTiffPageAsPng(tiffBuffer, 1)
  const png2 = await saveTiffPageAsPng(tiffBuffer, 2)

  expect(png1).toBeTruthy()
  expect(png2).toBeTruthy()

  const meta1 = await sharp(png1).metadata()
  const meta2 = await sharp(png2).metadata()

  expect(meta1).toMatchObject({ width: 2, height: 2 })
  expect(meta2).toMatchObject({ width: 2, height: 2 })

  const pix1 = await sharp(png1).extract({ left: 0, top: 0, width: 1, height: 1 }).raw().toBuffer()
  const pix2 = await sharp(png2).extract({ left: 0, top: 0, width: 1, height: 1 }).raw().toBuffer()

  expect(pix1[0]).toBe(255)
  expect(pix1[1]).toBe(0)
  expect(pix1[2]).toBe(0)

  expect(pix2[0]).toBe(0)
  expect(pix2[1]).toBe(0)
  expect(pix2[2]).toBe(255)
})

it('rejects page 3 with INVALID_INPUT', async () => {
  const tiffBuffer = await createTwoPageTiff()

  let threw = false
  try {
    await saveTiffPageAsPng(tiffBuffer, 3)
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    threw = message.includes('INVALID_INPUT') || message.includes('frame')
  }
  expect(threw).toBe(true)
})

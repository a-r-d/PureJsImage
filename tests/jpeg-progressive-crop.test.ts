import { expect, it } from 'vitest'
import { createWasmJpegAccelerator } from '../src/accelerator-entries/wasm-jpeg-node.ts'
import { jpegCodec } from '../src/codec-entries/jpeg.ts'
import { createEvidenceSession } from '../src/evidence.ts'
import { createImageLibrary } from '../src/index.ts'

const images = createImageLibrary([jpegCodec])
const width = 97
const height = 79
const source = images.fromRaw(
  Uint8Array.from({ length: width * height * 3 }, (_, i) => (i * 37) ^ ((i >> 3) * 71)),
  { width, height, format: 'rgb8' },
)
const crop = { x: 33, y: 37, width: 48, height: 32 }

it.each(['420', '422', '444'] as const)(
  'renders just the progressive %s crop while preserving full-size samples and chroma halos',
  async (chromaSubsampling) => {
    const input = await source
      .jpeg({ quality: 91, progressive: true, chromaSubsampling, restartInterval: 3 })
      .toBuffer()
    const image = await images.open(input)
    const full = await image.toRaw()
    const reference = images.fromRaw(full.data, { width, height, format: 'rgb8' })
    for (const region of [crop, { x: 96, y: 78, width: 1, height: 1 }]) {
      expect(await image.crop(region).toRaw()).toEqual(await reference.crop(region).toRaw())
    }
    const evidence = createEvidenceSession({ mode: 'trace' })
    const actual = await image
      .crop(crop)
      .resize({ width: 12 })
      .rotate(90)
      .jpeg()
      .toBuffer({ evidence: evidence.context })
    expect(actual).toEqual(
      await reference.crop(crop).resize({ width: 12 }).rotate(90).jpeg().toBuffer(),
    )
    expect(evidence.finalize().execution.decodedPixels).toBe(crop.width * crop.height)
  },
)

it('still validates the final progressive scan for a crop at the top left', async () => {
  const bytes = await source.jpeg({ progressive: true }).toBuffer()
  const image = await images.open(bytes.subarray(0, -32))
  await expect(image.crop({ x: 0, y: 0, width: 1, height: 1 }).toRaw()).rejects.toMatchObject({
    code: 'TRUNCATED_INPUT',
  })
})

it('keeps the full progressive reconstruction path for an explicit WASM decoder', async () => {
  const bytes = await source.jpeg({ progressive: true, chromaSubsampling: '420' }).toBuffer()
  const accelerated = createImageLibrary({
    codecs: [jpegCodec],
    accelerators: [createWasmJpegAccelerator({ minimumPixels: 1 })],
  })
  const evidence = createEvidenceSession({ mode: 'trace' })
  const actual = await (await accelerated.open(bytes))
    .crop(crop)
    .jpeg()
    .toBuffer({ evidence: evidence.context })
  expect(actual).toEqual(await (await images.open(bytes)).crop(crop).jpeg().toBuffer())
  expect(evidence.finalize().execution.decodedPixels).toBe(width * height)
})

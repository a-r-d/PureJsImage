import sharp from 'sharp'
import { expect, it } from 'vitest'
import { parseAv1FrameObus } from '../src/codecs/av1-frame.ts'
import { decodeRestrictedAv1Intra } from '../src/codecs/av1-intra.ts'
import { inspectAvifBitstreams } from '../src/codecs/avif.ts'
import { createAvifGridEncoder } from '../src/codecs/avif-grid-encode.ts'
import { resolveLimits } from '../src/limits.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { MemorySource } from '../src/source.ts'

const tileSize = 128,
  width = 129,
  height = 131
const request = {
  width,
  height,
  pixelFormat: 'rgba16',
  options: { tileSize, bitDepth: 12, lossless: 'rgb' },
} as const

it('keeps a grid independent of block sizes and repeats the final pixel and row at native depth', async () => {
  const stride = width * 8 + 3
  const pixels = Buffer.alloc(stride * height + 1, 0xdd).subarray(1)
  for (let y = 0; y < height; y++)
    for (let i = 0; i < width * 4; i++)
      pixels.writeUInt16BE(
        i % 4 === 3 && y < tileSize ? 65535 : ((i * 1031) ^ (y * 133)) & 65535,
        y * stride + 2 * i,
      )

  const encode = async (blockHeight: number) => {
    const sink = new Uint8ArraySink()
    const encoder = await createAvifGridEncoder(sink, request)
    for (let y = 0; y < height; y += blockHeight) {
      const rows = Math.min(blockHeight, height - y)
      await encoder.write({
        x: 0,
        y,
        width,
        height: rows,
        format: 'rgba16',
        stride,
        data: pixels.subarray(y * stride, (y + rows) * stride - 3),
      })
      if (y + rows === tileSize) expect(sink.toUint8Array().length).toBeGreaterThan(0)
    }
    await encoder.finish()
    return sink.toUint8Array()
  }

  const file = await encode(32)
  expect(await encode(height)).toEqual(file)
  const { codedImages, colorItemIds, alphaAssociations } = await inspectAvifBitstreams(
    new MemorySource(file),
  )
  expect(codedImages).toHaveLength(8)
  expect(alphaAssociations).toHaveLength(4)
  for (const item of codedImages) {
    const alpha = item.role === 'alpha'
    const id = alpha
      ? alphaAssociations.find((a) => a.alphaItemId === item.itemId)?.colorItemId
      : item.itemId
    const cell = colorItemIds.indexOf(id ?? -1)
    expect(cell).toBeGreaterThanOrEqual(0)
    expect(item.configurationMatchesSequence).toBe(true)
    expect(item.sequence).toMatchObject({
      stillPicture: true,
      reducedStillPictureHeader: true,
      bitDepth: 12,
    })
    const frame = decodeRestrictedAv1Intra(
      item.sequence,
      parseAv1FrameObus(item.sequence, item.obus),
    )
    let errors = 0
    for (const [plane, channel] of (alpha ? [3] : [1, 2, 0]).entries()) {
      const data = plane === 0 ? frame.y : plane === 1 ? frame.u : frame.v
      const pitch = plane === 0 ? frame.yStride : frame.chromaStride
      for (let y = 0; y < tileSize; y++)
        for (let x = 0; x < tileSize; x++) {
          const px = Math.min(width - 1, (cell % 2) * tileSize + x)
          const py = Math.min(height - 1, Math.floor(cell / 2) * tileSize + y)
          const sample = pixels.readUInt16BE(py * stride + 8 * px + 2 * channel)
          if (data[y * pitch + x] !== Math.round((sample * 4095) / 65535)) errors++
        }
    }
    expect(errors).toBe(0)
  }
})

it('checks full padded tile row and item limits before consuming grid rows', async () => {
  const payload = new Uint8Array(16 * 1024 * 1024 - 3)
  const make = (metadata: { exif?: Uint8Array; icc?: Uint8Array }) =>
    createAvifGridEncoder(new Uint8ArraySink(), { ...request, metadata })
  await expect(make({ exif: payload })).rejects.toThrow(/EXIF data exceeds/)
  await expect(make({ icc: payload })).rejects.toThrow(/ICC profile exceeds/)
  const limit = tileSize * tileSize * 2 * 8
  await expect(
    createAvifGridEncoder(new Uint8ArraySink(), {
      ...request,
      limits: resolveLimits({ maxDecodedBytes: limit - 1 }),
    }),
  ).rejects.toThrow(/grid row/)
  await expect(
    createAvifGridEncoder(new Uint8ArraySink(), { ...request, width: tileSize * 256 + 1 }),
  ).rejects.toThrow(/256 columns/)
  await expect(
    createAvifGridEncoder(new Uint8ArraySink(), { ...request, options: { tileSize: 63 } }),
  ).rejects.toThrow(/tileSize/)
})

it('rejects missing or truncated grid rows and closes all active cells on abort', async () => {
  const encoder = await createAvifGridEncoder(new Uint8ArraySink(), request)
  const stride = width * 8
  const block = {
    x: 0,
    y: 0,
    width,
    height: 1,
    format: 'rgba16',
    stride,
    data: new Uint8Array(stride),
  } as const
  await expect(encoder.write({ ...block, y: 1 })).rejects.toThrow(/ordered/)
  await expect(encoder.write({ ...block, data: block.data.subarray(1) })).rejects.toThrow(
    /complete/,
  )
  await encoder.write(block)
  await expect(encoder.finish()).rejects.toThrow(/Incomplete/)
  await encoder.abort?.(new Error('cancelled'))
  await expect(encoder.write({ ...block, y: 1 })).rejects.toThrow(/closed/)
})

it('keeps odd-size gray8 grids monochrome without a chroma alignment requirement', async () => {
  const sink = new Uint8ArraySink()
  const encoder = await createAvifGridEncoder(sink, {
    width: 77,
    height: 65,
    pixelFormat: 'gray8',
    options: { tileSize: 64, chromaSubsampling: '420' },
  })
  const gray = Uint8Array.from({ length: 77 * 65 }, (_, i) => i * 13 + (i >> 6))
  await encoder.write({
    x: 0,
    y: 0,
    width: 77,
    height: 65,
    stride: 77,
    format: 'gray8',
    data: gray,
  })
  await encoder.finish()
  const file = sink.toUint8Array()
  const { codedImages } = await inspectAvifBitstreams(new MemorySource(file))
  expect(codedImages).toHaveLength(4)
  const reference = await sharp(file).raw().toBuffer({ resolveWithObject: true })
  expect(reference.info).toMatchObject({ width: 77, height: 65 })
  const expected = Buffer.alloc(77 * 65)
  for (const [i, item] of codedImages.entries()) {
    expect(item.sequence).toMatchObject({ monochrome: true, chromaSubsampling: '400' })
    const decoded = decodeRestrictedAv1Intra(
      item.sequence,
      parseAv1FrameObus(item.sequence, item.obus),
    )
    const x0 = (i % 2) * 64,
      y0 = Math.floor(i / 2) * 64
    for (let y = 0; y < Math.min(64, 65 - y0); y++)
      expected.set(
        decoded.y.subarray(y * decoded.yStride, y * decoded.yStride + Math.min(64, 77 - x0)),
        (y0 + y) * 77 + x0,
      )
  }
  expect(
    reference.data.every((value, i) => value === expected[Math.floor(i / reference.info.channels)]),
  ).toBe(true)
})

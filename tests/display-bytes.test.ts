import { expect, it, vi } from 'vitest'
import { jpegCodec } from '../src/codec-entries/jpeg.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import { displayByteBlocks } from '../src/display-bytes.ts'
import { planOutput } from '../src/executor.ts'
import { explainImage } from '../src/explain.ts'
import { createImageLibrary } from '../src/index.ts'
import type { PixelBlock } from '../src/pixel.ts'
import { describePrecisionExecution } from '../src/precision-plan.ts'

const images = createImageLibrary([jpegCodec, pngCodec])

it('keeps native output until the caller opts in and keeps alpha on a PNG preview', async () => {
  const data = Uint16Array.of(0, 65535, 32768, 0, 128, 129, 32896, 16448)
  const original = images.fromRaw(data, { width: 2, height: 1, format: 'rgba16' })
  const photo = await images.open(await original.png().toBuffer())
  await expect(photo.ensureAlpha().toRaw()).rejects.toThrow(/to8Bit/)
  const preview = photo.to8Bit()
  expect(await preview.metadata()).toMatchObject({
    hasAlpha: true,
    bitDepth: 8,
    sampleFormat: 'unsigned-integer',
  })
  const [bytes, native] = await Promise.all([preview.ensureAlpha().toRaw(), photo.toRaw()])
  expect(bytes.format).toBe('rgba8')
  expect([...bytes.data]).toEqual([0, 255, 128, 0, 0, 1, 128, 64])
  expect(native.format).toBe('rgba16')
  expect(native.data).toEqual(data)
  expect(await preview.to8Bit().toRaw()).toEqual(bytes)
  expect(await (await images.open(await preview.png().toBuffer())).toRaw()).toMatchObject({
    format: 'rgba8',
    data: bytes.data,
  })
})

it('handles grayscale, float clipping and conversion after a byte source changes depth', async () => {
  const gray = images.fromRaw(Float32Array.of(-1, 0, 0.5, 1, 2, Number.NaN), {
    width: 3,
    height: 2,
    format: 'grayf32',
  })
  const raw = await gray.to8Bit().toRaw()
  expect(raw.format).toBe('gray8')
  expect([...raw.data]).toEqual([0, 0, 127, 255, 255, 0])
  const original = images.fromRaw(Uint8Array.of(0, 100, 255), {
    width: 1,
    height: 1,
    format: 'rgb8',
  })
  const result = await original.convertPixelFormat({ format: 'rgb16' }).to8Bit().toRaw()
  expect(result).toEqual(await original.toRaw())
})

it('keeps byte JPEG downscaling and native crop pushdown', async () => {
  const data = Uint8Array.from({ length: 128 * 96 * 3 }, (_, i) => i * 17)
  const photo = await images.open(
    await images.fromRaw(data, { width: 128, height: 96, format: 'rgb8' }).jpeg().toBuffer(),
  )
  const resize = { width: 16, height: 12, kernel: 'mitchell' } as const
  expect(await photo.to8Bit().resize(resize).toRaw()).toEqual(await photo.resize(resize).toRaw())
  const jpegPlan = await explainImage(photo.to8Bit().resize(resize).png())
  expect(jpegPlan.scaleDenominator).toBeGreaterThan(1)
  expect(jpegPlan.eliminatedStages).toContain('to8Bit')
  const region = { x: 4, y: 3, width: 4, height: 7 }
  const plan = planOutput(128, 96, 'png', [{ type: 'to8Bit' }, { type: 'crop', ...region }], 1)
  expect(plan.decoderRegion).toEqual(region)
  expect(plan.stages).toEqual([{ type: 'to8Bit' }])
})

it('identifies explicit precision loss, passes bytes through and rejects planar input', () => {
  const describe = (pixelFormat: 'rgb16' | 'rgb8' | 'yuv420p10') =>
    describePrecisionExecution({
      width: 1,
      height: 1,
      pixelFormat,
      encoderFormat: 'jpeg',
      encoderPixelFormats: ['rgb8'],
      requireExplicitConversion: true,
      operations: [{ type: 'to8Bit' }],
    })
  expect(describe('rgb16').stages[1]).toMatchObject({
    reason: 'caller-conversion',
    exactBytes: false,
    precisionLoss: true,
    memoryClass: 'streaming-rows',
    outputFormat: 'rgb8',
  })
  expect(describe('rgb8').stages[1]).toMatchObject({ exactBytes: true, precisionLoss: false })
  expect(() => describe('yuv420p10')).toThrow(/yuv420p10/)
})

async function collect(blocks: AsyncIterable<PixelBlock>) {
  const result: PixelBlock[] = []
  for await (const block of blocks) result.push(block)
  return result
}

async function* source(block: PixelBlock) {
  yield block
}

it('scales reduced-depth samples per channel and respects signed display ranges', async () => {
  const pixel = { x: 0, y: 0, width: 1, height: 1 }
  const input = source({
    ...pixel,
    format: 'rgba16',
    stride: 8,
    data: Uint8Array.of(3, 255, 2, 0, 0, 0, 15, 255),
  })
  const converted = await collect(
    displayByteBlocks(input, 1, 1, 'rgba16', 'rgba8', [10, 10, 10, 12]),
  )
  expect(converted[0]?.data).toEqual(Uint8Array.of(255, 128, 0, 255))
  const signed = source({
    ...pixel,
    width: 3,
    format: 'grayi8',
    stride: 3,
    data: Uint8Array.of(246, 0, 10),
    displayRanges: [{ black: -10, white: 10 }],
  })
  const gray = await collect(displayByteBlocks(signed, 3, 1, 'grayi8', 'gray8', undefined))
  expect(gray[0]?.data).toEqual(Uint8Array.of(0, 127, 255))
})

it.each(['finish', 'stop', 'abort'])(
  'bounds output bands and releases a padded frame once on %s',
  async (mode) => {
    const release = vi.fn()
    const controller = new AbortController()
    const width = 512,
      height = 300,
      stride = width * 2 + 2
    const data = new Uint8Array(stride * height - 2)
    for (let y = 0; y < height; y++) data.fill(y, y * stride, y * stride + width * 2)
    const blocks = source({ x: 0, y: 0, width, height, stride, data, format: 'gray16', release })
    let rows = 0
    const render = async () => {
      for await (const block of displayByteBlocks(
        blocks,
        width,
        height,
        'gray16',
        'gray8',
        undefined,
        { signal: controller.signal },
      )) {
        expect(block.data.byteLength).toBeLessThanOrEqual(65536)
        expect(block.y).toBe(rows)
        expect(block.data[0]).toBe(rows % 256)
        rows += block.height
        if (mode === 'stop') break
        if (mode === 'abort') controller.abort()
      }
    }
    if (mode === 'abort') await expect(render()).rejects.toThrow(/abort/i)
    else await render()
    expect(rows).toBe(mode === 'finish' ? height : 128)
    expect(release).toHaveBeenCalledTimes(1)
  },
)

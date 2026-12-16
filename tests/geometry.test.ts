import sharp from 'sharp'
import { expect, it } from 'vitest'
import { browserRuntime } from '../src/browser-runtime.ts'
import { gifCodec } from '../src/codec-entries/gif.ts'
import { jpegxlCodec } from '../src/codec-entries/jpegxl.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import { explainImage } from '../src/explain.ts'
import { affine, displace, fisheye, skew } from '../src/geometry.ts'
import { createImageLibrary, type PixelBlock } from '../src/index.ts'
import { nodeRuntime } from '../src/node-runtime.ts'
import { syntheticAnimatedGif } from './helpers/animated-fixtures.ts'

async function drain(blocks: AsyncIterable<PixelBlock>) {
  for await (const block of blocks) block.release?.()
}

const images = createImageLibrary([pngCodec, gifCodec])
const identity = [1, 0, 0, 1]
const reverse = [1, 0, 0, -1]
const line = (...data: number[]) =>
  images.fromRaw(Uint8Array.from(data), { width: data.length, height: 1, format: 'gray8' })
const pattern = (length: number) =>
  Uint8Array.from({ length }, (_, i) => (i * 73 + (i >> 4) * 17) % 256)

it('uses the same output translation as Sharp and copies transform options', async () => {
  const width = 35,
    height = 47
  const data = pattern(width * height * 3)
  const expected = await sharp(data, { raw: { width, height, channels: 3 } })
    .affine([1, 0, 0, 1], { odx: 2, ody: -3, interpolator: sharp.interpolators.nearest })
    .raw()
    .toBuffer()
  const matrix = identity.slice()
  const options = { dx: 2, dy: -3, interpolation: 'nearest' } as const
  const op = affine(matrix, options)
  matrix.fill(0)
  const image = images.fromRaw(data, { width, height, format: 'rgb8' }).warp(op)
  expect((await image.toRaw()).data).toEqual(Uint8Array.from(expected))
  const decoded = await images.open(await image.png().toUint8Array())
  expect((await decoded.toRaw()).data).toEqual(Uint8Array.from(expected))
})

it.each([
  ['gray8', 1],
  ['rgb8', 3],
  ['rgba8', 4],
] as const)(
  'matches a direct bilinear reference for %s in both row orders across tile and cache boundaries',
  async (format, channels) => {
    const width = 271,
      height = 71,
      stride = width * channels + 7
    const data = pattern(stride * height)
    const input = images.fromRaw(data, { width, height, stride, format, ownership: 'borrow' })
    for (const direction of [1, -1]) {
      const dx = 0.25,
        dy = direction === 1 ? -13.5 : height - 11.5
      const image = input.warp(affine([1, 0, 0.25, direction], { dx, dy, background: 'extend' }))
      const plan = await explainImage(image.png())
      expect(plan.precision.stages.find((s) => s.operation === 'warp')?.memoryClass).toBe(
        direction === 1 ? 'streaming-rows' : 'temporary-storage',
      )
      const expected = new Uint8Array(width * height * channels)
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
          const u = x - dx,
            v = direction * (y - dy - u / 4)
          const start = (y * width + x) * channels
          const sum = [0, 0, 0]
          let coverage = 0
          for (let j = Math.floor(v); j <= Math.floor(v) + 1; j++)
            for (let i = Math.floor(u); i <= Math.floor(u) + 1; i++) {
              const offset =
                Math.max(0, Math.min(j, height - 1)) * stride +
                Math.max(0, Math.min(i, width - 1)) * channels
              const alpha = channels === 4 ? Number(data[offset + 3]) : 255
              const weight = alpha * (1 - Math.abs(i - u)) * (1 - Math.abs(j - v))
              coverage += weight
              for (let c = 0; c < Math.min(channels, 3); c++)
                sum[c] = Number(sum[c]) + weight * Number(data[offset + c])
            }
          for (let c = 0; c < Math.min(channels, 3); c++)
            expected[start + c] = coverage ? Math.round(Number(sum[c]) / coverage) : 0
          if (channels === 4) expected[start + 3] = Math.round(coverage)
        }
      expect((await image.toRaw()).data).toEqual(expected)
    }
  },
)

it('rotates on an explicit canvas, reports the new axes and respects crop order', async () => {
  const width = 37,
    height = 297
  const input = images.fromRaw(pattern(width * height), { width, height, format: 'gray8' })
  const quarter = input.warp(
    affine([0, -1, 1, 0], { dx: height - 1, width: height, height: width }),
  )
  expect(await quarter.metadata()).toMatchObject({ width: height, height: width })
  const plan = await explainImage(quarter.png())
  expect(plan.output).toMatchObject({ width: height, height: width })
  expect(plan.memoryEstimate.fullFrameTransform).toBe(true)
  const rect = { x: 18, y: 8, width: 97, height: 11 }
  expect(await quarter.crop(rect).toRaw()).toEqual(await input.rotate(90).crop(rect).toRaw())
  const scale = affine([2, 0, 0, 1], { width: 5 })
  expect([...(await line(0, 40, 120).warp(scale).toRaw()).data]).toEqual([0, 20, 40, 80, 120])
  const grid = images.fromRaw(Uint8Array.of(1, 2, 3, 4), { width: 2, height: 2, format: 'gray8' })
  const sheared = await grid.warp(skew({ x: 45, width: 3, interpolation: 'nearest' })).toRaw()
  expect([...sheared.data]).toEqual([1, 2, 0, 0, 3, 4])
})

it('avoids transparent color fringes, preserves hidden RGB on exact samples and supports edge colors', async () => {
  const pixels = Uint8Array.of(255, 0, 0, 0, 0, 0, 255, 255)
  const photo = images.fromRaw(pixels, { width: 2, height: 1, format: 'rgba8' })
  expect((await photo.warp(affine(identity)).toRaw()).data).toEqual(pixels)
  const moved = await photo.warp(affine(identity, { dx: 0.5, width: 3 })).toRaw()
  expect([...moved.data]).toEqual([0, 0, 0, 0, 0, 0, 255, 128, 0, 0, 255, 128])
  const color = await photo.warp(affine(identity, { dx: 1, background: '#10203040' })).toRaw()
  expect([...color.data]).toEqual([16, 32, 48, 64, 255, 0, 0, 0])
  const red = await line(17)
    .warp(affine(identity, { width: 2, background: '#ff0000' }))
    .toRaw()
  expect([...red.data]).toEqual([17, 54])
  // The background luma of 127.5 rounds to the same gray as the source.
  const half = await line(128)
    .warp(affine(identity, { width: 2, background: '#1e99a2' }))
    .toRaw()
  expect([...half.data]).toEqual([128, 128])
})

it('magnifies or pinches only inside the specified lens and keeps its center fixed', async () => {
  const input = line(0, 40, 80, 120, 160, 200, 240)
  const lens = { centerX: 3, centerY: 0, radius: 2 }
  const expand = await input.warp(fisheye({ ...lens, strength: 1 })).toRaw()
  expect([...expand.data]).toEqual([0, 40, 110, 120, 130, 200, 240])
  const shrink = await input.warp(fisheye({ ...lens, strength: -0.5 })).toRaw()
  expect([...shrink.data]).toEqual([0, 40, 65, 120, 175, 200, 240])
  expect(await input.warp(fisheye({ strength: 0 })).toRaw()).toEqual(await input.toRaw())
})

it('stretches a padded, snapshotted displacement map and samples both axes independently', async () => {
  const input = images.fromRaw(Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12), {
    width: 4,
    height: 3,
    format: 'gray8',
  })
  const data = Uint8Array.of(255, 128, 0, 0, 0, 0, 0, 0, 42, 128, 255, 0, 0, 128, 128, 0, 0)
  const op = displace({ data, width: 2, height: 2, stride: 9, format: 'rgba8' }, { x: 1, y: 1 })
  data.fill(0)
  const first = await input.warp(op).toRaw()
  expect([...first.data]).toEqual([0, 1, 8, 0, 1, 2, 7, 8, 5, 6, 11, 12])
  const gray = displace(
    { width: 1, height: 1, format: 'gray8', data: Uint8Array.of(0) },
    { x: 1, y: 1, background: 'extend' },
  )
  expect([...(await input.warp(gray).toRaw()).data]).toEqual([
    6, 7, 8, 8, 10, 11, 12, 12, 10, 11, 12, 12,
  ])
})

it('rejects bad coordinates, degenerate matrices and invalid or oversized maps', () => {
  const map = { width: 2, height: 2, format: 'gray8', data: Uint8Array.of(1, 2, 3, 4) } as const
  for (const bad of [
    () => affine([1, 0, 0]),
    () => affine([1, 2, 2, 4]),
    () => affine([1, NaN, 0, 1]),
    () => affine(identity, { dx: Infinity }),
    () => affine(identity, { height: 1.5 }),
    () => affine(identity, { width: 0 }),
    () => affine(identity, { background: '#fff' }),
    () => affine(identity, { maxMemoryBytes: -1 }),
    () => skew({ y: 90 }),
    () => skew({ x: 45, y: 45 }),
    () => fisheye({ strength: 1.5 }),
    () => fisheye({ radius: 0 }),
    () => displace({ ...map, stride: 3 }),
    () => displace({ ...map, stride: 1 }),
    () => displace(map, { y: Infinity }),
  ])
    expect(bad).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }))
  const width = 8 * 1024 * 1024 + 1
  expect(() => displace({ ...map, width, height: 1, data: new Uint8Array(width) })).toThrow(
    expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
  )
})

it('checks dimensions and rejects high precision and animated input without conversion', async () => {
  const unsupported = { code: 'UNSUPPORTED_OPERATION' }
  const op = affine(identity)
  const tooWide = line(5).warp(affine(identity, { width: 100001 }))
  for (const check of [
    () => tooWide.metadata(),
    () => explainImage(tooWide.png()),
    () => tooWide.toRaw(),
  ]) {
    await expect(check()).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  }
  const high = images.fromRaw(Uint16Array.of(600), { width: 1, height: 1, format: 'gray16' })
  await expect(high.warp(op).toRaw()).rejects.toMatchObject(unsupported)
  const animation = await images.open(syntheticAnimatedGif(), { animated: true })
  await expect(animation.warp(op).gif().toBuffer()).rejects.toMatchObject(unsupported)
})

it('streams with bounded lookahead, releases recycled rows and never requests a tile store', async () => {
  const height = 2051
  let decoded = 0,
    released = 0,
    written = 0,
    ahead = 0
  const blocks = async function* (): AsyncGenerator<PixelBlock> {
    const data = new Uint8Array(5)
    for (let y = 0; y < height; y++) {
      data.fill(y % 251)
      decoded++
      yield {
        x: 0,
        y,
        width: 3,
        height: 1,
        format: 'gray8',
        stride: 5,
        data,
        release() {
          released++
          data.fill(255)
        },
      }
    }
  }
  const plan = affine(identity, { dy: 1.5, background: 'extend', maxMemoryBytes: 0 }).plan(
    3,
    height,
    'gray8',
  )
  const buffers = new Set<ArrayBufferLike>()
  for await (const block of plan.apply(blocks(), nodeRuntime)) {
    buffers.add(block.data.buffer)
    ahead = Math.max(ahead, decoded - written)
    for (let y = 0; y < block.height; y++) {
      const a = Math.max(0, written - 2) % 251,
        b = Math.max(0, written - 1) % 251
      expect(block.data[y * block.stride]).toBe(Math.round((a + b) / 2))
      written++
    }
    block.release?.()
  }
  expect(written).toBe(height)
  expect(released).toBe(height)
  expect(ahead).toBeLessThanOrEqual(16)
  expect(buffers.size).toBe(1)
})

it('charges padded tiles before consuming rows and allows explicit Node file storage', async () => {
  const op = affine(reverse, { dy: 1, maxMemoryBytes: 1023 })
  let decoded = false
  const blocks = async function* (): AsyncGenerator<PixelBlock> {
    decoded = true
    yield { x: 0, y: 0, width: 1, height: 2, stride: 1, format: 'gray8', data: Uint8Array.of(1, 2) }
  }
  for (const runtime of [nodeRuntime, browserRuntime]) {
    await expect(drain(op.plan(1, 2, 'gray8').apply(blocks(), runtime))).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
    expect(decoded).toBe(false)
  }
  const disk = createImageLibrary([], { temporaryFiles: true })
  const image = disk.fromRaw(Uint8Array.of(1, 2), { width: 1, height: 2, format: 'gray8' })
  expect([...(await image.warp(op).toRaw()).data]).toEqual([2, 1])
})

it('closes the store on cancellation, invalid rows, early exit and read failures', async () => {
  for (const reason of ['abort', 'invalid', 'stop', 'read', 'short']) {
    let closed = 0,
      released = 0
    const controller = new AbortController()
    const runtime = {
      ...nodeRuntime,
      async createTemporaryStore() {
        return {
          async write() {
            if (reason === 'abort') controller.abort()
          },
          async read() {
            if (reason === 'read') throw Object.assign(new Error('capacity'), { code: 'ENOSPC' })
          },
          async close() {
            closed++
          },
        }
      },
    }
    const blocks = async function* (): AsyncGenerator<PixelBlock> {
      yield {
        x: 0,
        y: 0,
        width: 1,
        height: reason === 'short' ? 31 : 32,
        format: 'gray8',
        stride: reason === 'invalid' ? 0 : 1,
        data: new Uint8Array(32),
        release() {
          released++
        },
      }
    }
    const plan = affine(reverse, { dy: 31 }).plan(1, 32, 'gray8')
    const output = plan.apply(blocks(), runtime, controller.signal)
    if (reason === 'stop') {
      for await (const block of output) {
        expect(block.height).toBe(16)
        break
      }
    } else {
      const error =
        reason === 'abort'
          ? { name: 'AbortError' }
          : {
              code:
                reason === 'read'
                  ? 'LIMIT_EXCEEDED'
                  : reason === 'short'
                    ? 'TRUNCATED_INPUT'
                    : 'INVALID_INPUT',
            }
      await expect(drain(output)).rejects.toMatchObject(error)
    }
    expect(closed).toBe(1)
    expect(released).toBe(1)
  }
})

it('drops inherited intrinsic dimensions after a warp and honors explicit output dimensions', async () => {
  const jxl = createImageLibrary([jpegxlCodec])
  const original = jxl.fromRaw(Uint8Array.of(1, 2, 3, 4, 5, 6), {
    width: 2,
    height: 1,
    format: 'rgb8',
  })
  const source = await jxl.open(
    await original.jpegxl({ intrinsicSize: { width: 12, height: 6 } }).toBuffer(),
  )
  expect((await source.metadata()).intrinsicWidth).toBe(12)
  const warped = source.warp(affine(identity, { width: 4 }))
  expect((await warped.metadata()).intrinsicWidth).toBeUndefined()
  const output = await jxl.open(await warped.jpegxl().toBuffer())
  expect((await output.metadata()).intrinsicWidth).toBeUndefined()
  expect((await output.metadata()).width).toBe(4)
  const explicit = await jxl.open(
    await warped.jpegxl({ intrinsicSize: { width: 8, height: 2 } }).toBuffer(),
  )
  expect(await explicit.metadata()).toMatchObject({ intrinsicWidth: 8, intrinsicHeight: 2 })
})

it('selects storage at the row and byte limits and refuses a large default fallback before decoding', async () => {
  const map = { width: 1, height: 1, format: 'gray8', data: Uint8Array.of(255) } as const
  const vertical = displace(map, { x: 0, y: 127 })
  expect(vertical.plan(8192, 2048, 'rgba8').memoryClass).toBe('streaming-rows')
  const large = vertical.plan(8193, 2048, 'rgba8')
  expect(large.memoryClass).toBe('temporary-storage')
  expect(displace(map, { y: 128 }).plan(3, 2048, 'gray8').memoryClass).toBe('temporary-storage')
  expect(fisheye().plan(4096, 3072, 'rgb8').memoryClass).toBe('temporary-storage')
  const blocks: AsyncIterable<PixelBlock> = {
    [Symbol.asyncIterator]() {
      throw new Error('Unexpected decode')
    },
  }
  await expect(drain(large.apply(blocks, nodeRuntime))).rejects.toMatchObject({
    code: 'LIMIT_EXCEEDED',
  })
})

it('keeps tiled lens pixels identical with file and memory backing', async () => {
  const width = 297,
    height = 313
  const input = pattern(width * height * 4)
  const render = async (temporaryFiles: boolean) => {
    const library = createImageLibrary([], { temporaryFiles })
    const image = library.fromRaw(input, { width, height, format: 'rgba8' })
    return image
      .warp(fisheye({ radius: 360, strength: 1, ...(temporaryFiles && { maxMemoryBytes: 0 }) }))
      .toRaw()
  }
  const output = await render(true)
  const memory = await render(false)
  expect(output.data.every((value, i) => value === memory.data[i])).toBe(true)
  expect(output.data.some((value, i) => value !== input[i])).toBe(true)
})

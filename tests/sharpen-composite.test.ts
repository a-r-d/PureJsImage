import { GifWriter } from 'omggif'
import { PNG } from 'pngjs'
import { describe, expect, it } from 'vitest'
import { createImageLibrary as browserLibrary } from '../src/browser.ts'
import { CodecRegistry } from '../src/codec.ts'
import { gifCodec } from '../src/codec-entries/gif.ts'
import { netpbmCodec } from '../src/codec-entries/netpbm.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import { grayscalePixelBlocks, modulatePixelBlocks } from '../src/color-filters.ts'
import { compositePixelBlocks } from '../src/composite.ts'
import { explainImage } from '../src/explain.ts'
import { createImageLibrary as nodeLibrary } from '../src/index.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { builtInOperationDefinitions } from '../src/operations/index.ts'
import {
  type CompositeOptions,
  createBlurOperation,
  createCompositeOperation,
  createModulateOperation,
  createSharpenOperation,
} from '../src/pipeline.ts'
import { type PixelBlock, pixelStorage } from '../src/pixel.ts'
import { gaussianPixelBlocks } from '../src/sharpen.ts'

type Format = 'gray8' | 'rgb8' | 'rgba8'
const images = browserLibrary([pngCodec, gifCodec])
const rgb = [30, 80, 160] as const
const red = [255, 0, 0, 255] as const

const png = (width: number, height: number, rgba: readonly number[]): Buffer => {
  const image = new PNG({ width, height })
  for (let i = 0; i < width * height; i++) image.data.set(rgba, i * 4)
  return PNG.sync.write(image)
}

// Release immediately invalidates the data, as a decoder may reuse pooled storage.
async function* rows(
  data: Uint8Array,
  width: number,
  height: number,
  format: Format,
  blockRows: number,
  onRead?: () => void,
): AsyncGenerator<PixelBlock> {
  const rowBytes = width * pixelStorage(format).channels
  const stride = rowBytes + 2
  for (let y = 0; y < height; y += blockRows) {
    onRead?.()
    const h = Math.min(blockRows, height - y)
    const bytes = new Uint8Array(stride * h).fill(231)
    for (let i = 0; i < h; i++) {
      const start = (y + i) * rowBytes
      bytes.set(data.subarray(start, start + rowBytes), i * stride)
    }
    let released = false
    yield {
      x: 0,
      y,
      width,
      height: h,
      format,
      stride,
      data: bytes,
      release() {
        if (released) throw new Error('Block released twice')
        released = true
        bytes.fill(251)
      },
    }
    expect(released).toBe(true)
  }
}

const pixels = async (blocks: AsyncIterable<PixelBlock>, format: Format): Promise<number[]> => {
  const result: number[] = []
  for await (const block of blocks) {
    expect(block.format).toBe(format)
    const size = block.width * pixelStorage(format).channels
    for (let row = 0; row < block.height; row++) {
      result.push(...block.data.subarray(row * block.stride, row * block.stride + size))
    }
    block.release?.()
  }
  return result
}

const defaults = { sigma: 1, amount: 1, threshold: 0 }
describe('streaming sharpen', () => {
  it('validates option ranges, applies defaults and freezes the operation', async () => {
    const image = await images.open(png(1, 1, red))
    for (const options of [
      { sigma: 0.29 },
      { sigma: 10.1 },
      { sigma: Infinity },
      { amount: -1 },
      { amount: 11 },
      { amount: NaN },
      { threshold: -1 },
      { threshold: 256 },
    ]) {
      expect(() => image.sharpen(options)).toThrow(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      )
    }
    const op = createSharpenOperation()
    expect(op).toEqual({ type: 'sharpen', options: defaults })
    expect(Object.isFrozen(op)).toBe(true)
    if (op.type !== 'sharpen') throw new Error('Expected sharpen')
    expect(Object.isFrozen(op.options)).toBe(true)
  })

  it('rejects invalid option objects with an ImageError at the public entry points', async () => {
    const stamp = png(1, 1, red)
    const image = await images.open(stamp)
    for (const invalid of [null, 8, 'north', []]) {
      expect(() => Reflect.apply(image.sharpen, image, [invalid])).toThrow(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      )
      expect(() => Reflect.apply(image.composite, image, [stamp, invalid])).toThrow(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      )
    }
  })

  it('round trips registered JSON parameters into the same validated operation', () => {
    const definition = builtInOperationDefinitions.find(
      (d) => d.descriptor.id === 'purejsimage.transform.sharpen',
    )
    if (!definition?.lower) throw new Error('Missing sharpen definition')
    const normalized = definition.normalizeParameters({ amount: 2 })
    expect(normalized.valid).toBe(true)
    expect(normalized.value).toEqual({ ...defaults, amount: 2 })
    expect(definition.lower({ parameters: JSON.parse(JSON.stringify(normalized.value)) })).toEqual(
      createSharpenOperation({ amount: 2 }),
    )
    expect(definition.normalizeParameters({ sigma: 0 }).valid).toBe(false)
  })

  it.each(['gray8', 'rgb8', 'rgba8'] as const)(
    'keeps flat %s channels and alpha unchanged, even when the kernel exceeds the frame',
    async (format) => {
      const channels = pixelStorage(format).channels
      const bytes = Uint8Array.from({ length: 2 * 3 * channels }, (_, i) =>
        i % channels === 3 ? i * 7 : 46 + (i % channels) * 60,
      )
      const result = await pixels(
        gaussianPixelBlocks(rows(bytes, 2, 3, format, 1), 2, 3, format, { ...defaults, sigma: 10 }),
        format,
      )
      expect(result).toEqual([...bytes])
    },
  )

  it('matches clamped Gaussian convolution in both axes across row-ring wraps', async () => {
    const width = 5,
      height = 79,
      sigma = 1.1,
      radius = Math.ceil(3 * sigma)
    const input = Uint8Array.from({ length: width * height }, (_, i) => (103 * i + 7 * i * i) % 256)
    const expected = Array.from(input, (value, i) => {
      const x = i % width,
        y = Math.floor(i / width)
      let sum = 0,
        weights = 0
      for (let dy = -radius; dy <= radius; dy++) {
        for (let dx = -radius; dx <= radius; dx++) {
          const w = Math.exp(-(dx * dx + dy * dy) / (2 * sigma * sigma))
          const xx = Math.min(width - 1, Math.max(0, x + dx)),
            yy = Math.min(height - 1, Math.max(0, y + dy))
          sum += w * (input[yy * width + xx] ?? 0)
          weights += w
        }
      }
      return Math.min(255, Math.max(0, Math.round(value + (value - sum / weights))))
    })
    for (const blockRows of [1, 4, height]) {
      const result = await pixels(
        gaussianPixelBlocks(
          rows(input, width, height, 'gray8', blockRows),
          width,
          height,
          'gray8',
          {
            ...defaults,
            sigma,
          },
        ),
        'gray8',
      )
      expect(result).toEqual(expected)
    }
    let read = 0
    const output = gaussianPixelBlocks(
      rows(input, width, height, 'gray8', 1, () => read++),
      width,
      height,
      'gray8',
      { ...defaults, sigma },
    )
    expect((await output.next()).value).toMatchObject({ y: 0, height: 1 })
    expect(read).toBe(radius + 1)
    await output.return(undefined)
  })

  it.each(['gray8', 'rgb8', 'rgba8'] as const)(
    'stays within one level of a floating-point Gaussian on every %s channel',
    async (format) => {
      const channels = pixelStorage(format).channels
      for (const [width, height] of [
        [1, 9],
        [15, 1],
        [2, 4],
        [13, 37],
      ] as const) {
        let state = 23
        const input = Uint8Array.from({ length: width * height * channels }, () => {
          state = (Math.imul(state, 1664525) + 1013904223) >>> 0
          return state >>> 24
        })
        for (const options of [
          defaults,
          { sigma: 1, amount: 10, threshold: 12.25 },
          { sigma: 0.3, amount: 0.35, threshold: 0 },
          { sigma: 2.1, amount: 1.75, threshold: 0.75 },
          { sigma: 5, amount: 10, threshold: 63.1 },
          { sigma: 10, amount: 4, threshold: 17.5 },
        ]) {
          const { sigma, amount, threshold } = options
          const radius = Math.ceil(3 * sigma)
          const actual = await pixels(
            gaussianPixelBlocks(
              rows(input, width, height, format, 11),
              width,
              height,
              format,
              options,
            ),
            format,
          )
          let maxError = 0
          for (let i = 0; i < input.length; i++) {
            const value = Number(input[i])
            const channel = i % channels
            if (channel === 3) {
              expect(actual[i]).toBe(value)
              continue
            }
            const pixel = Math.floor(i / channels)
            const x = pixel % width,
              y = Math.floor(pixel / width)
            let weighted = 0,
              weight = 0
            for (let dy = -radius; dy <= radius; dy++) {
              const yy = Math.min(height - 1, Math.max(0, y + dy))
              for (let dx = -radius; dx <= radius; dx++) {
                const xx = Math.min(width - 1, Math.max(0, x + dx))
                const w = Math.exp(-(dx * dx + dy * dy) / (2 * sigma * sigma))
                weighted += w * Number(input[(yy * width + xx) * channels + channel])
                weight += w
              }
            }
            const detail = value - weighted / weight
            const expected =
              Math.abs(detail) < threshold
                ? value
                : Math.max(0, Math.min(255, Math.round(value + amount * detail)))
            maxError = Math.max(maxError, Math.abs(expected - Number(actual[i])))
          }
          expect(maxError).toBeLessThanOrEqual(1)
        }
      }
    },
  )

  it('emits bounded multi-row blocks and keeps a held block intact after input release', async () => {
    const width = 123,
      height = 79
    const input = Uint8Array.from({ length: width * height * 3 }, (_, i) => (i * 117) % 256)
    const output = gaussianPixelBlocks(
      rows(input, width, height, 'rgb8', 21),
      width,
      height,
      'rgb8',
      defaults,
    )
    const first = await output.next()
    if (first.done) throw new Error('Missing sharpen output')
    expect(first.value.height).toBeGreaterThan(1)
    const snapshot = first.value.data.slice()
    let y = first.value.height
    for await (const block of output) {
      expect(block.y).toBe(y)
      expect(block.data.byteLength).toBeLessThanOrEqual(65536)
      y += block.height
      block.release?.()
    }
    expect(y).toBe(height)
    expect(first.value.data).toEqual(snapshot)
    first.value.release?.()
  })

  it('delays row metadata along with its pixels and releases input on cancellation', async () => {
    let released = 0
    const controller = new AbortController()
    async function* input(): AsyncGenerator<PixelBlock> {
      for (let y = 0; y < 12; y++) {
        yield {
          x: 0,
          y,
          width: 1,
          height: 1,
          stride: 1,
          format: 'gray8',
          data: Uint8Array.of(100),
          displayRanges: [{ black: y, white: 255 }],
          release: () => {
            released++
          },
        }
      }
    }
    const out = gaussianPixelBlocks(input(), 1, 12, 'gray8', defaults, controller.signal)
    expect((await out.next()).value).toMatchObject({
      y: 0,
      displayRanges: [{ black: 0, white: 255 }],
    })
    controller.abort()
    await expect(out.next()).rejects.toThrow()
    expect(released).toBeGreaterThanOrEqual(4)
  })

  it('keeps unreleased rows stable across a ring wrap and reuses released storage', async () => {
    const data = Uint8Array.from({ length: 32 }, (_, i) => 40 + i * 3)
    const out = gaussianPixelBlocks(rows(data, 1, 32, 'gray8', 1), 1, 32, 'gray8', defaults)
    const held: PixelBlock[] = []
    const snapshots: number[] = []
    const recycled = new Set<ArrayBufferLike>()
    for await (const block of out) {
      if (block.y < 5) {
        held.push(block)
        snapshots.push(block.data[0] ?? 0)
      } else {
        recycled.add(block.data.buffer)
        block.release?.()
        block.release?.()
      }
    }
    expect(held.map((row) => row.data[0])).toEqual(snapshots)
    expect(recycled.size).toBeLessThanOrEqual(4)
    for (const row of held) row.release?.()
  })

  it('strengthens RGB edges independently, preserves alpha and suppresses small differences', async () => {
    const input = Uint8Array.of(
      60,
      120,
      79,
      0,
      60,
      120,
      79,
      31,
      180,
      120,
      82,
      99,
      180,
      120,
      82,
      255,
    )
    const result = await pixels(
      gaussianPixelBlocks(rows(input, 4, 1, 'rgba8', 1), 4, 1, 'rgba8', {
        ...defaults,
        threshold: 2,
      }),
      'rgba8',
    )
    expect(result[4]).toBeLessThan(60)
    expect(result[8]).toBeGreaterThan(180)
    expect(result.filter((_, i) => i % 4 !== 0)).toEqual([...input].filter((_, i) => i % 4 !== 0))
    expect(
      await pixels(
        gaussianPixelBlocks(rows(input, 4, 1, 'rgba8', 1), 4, 1, 'rgba8', {
          ...defaults,
          amount: 0,
        }),
        'rgba8',
      ),
    ).toEqual([...input])
  })
})

const overlayOperation = (encoded: Uint8Array, options: CompositeOptions) => {
  const operation = createCompositeOperation(encoded, options)
  if (operation.type !== 'composite') throw new Error('Expected composite')
  return operation
}

describe('streaming composite', () => {
  const context = {
    registry: new CodecRegistry([pngCodec]),
    limits: defaultImageLimits,
    tolerantDecoding: true,
  }
  const draw = async (
    base: Uint8Array,
    width: number,
    height: number,
    format: Format,
    overlay: Uint8Array,
    options: CompositeOptions,
    blockRows = 1,
  ) =>
    pixels(
      compositePixelBlocks(
        rows(base, width, height, format, blockRows),
        width,
        height,
        format,
        overlayOperation(overlay, options),
        context,
        {},
      ),
      format,
    )

  it.each([
    ['northwest', 0, 0],
    ['north', 2, 0],
    ['northeast', 4, 0],
    ['west', 0, 1],
    ['center', 2, 1],
    ['east', 4, 1],
    ['southwest', 0, 2],
    ['south', 2, 2],
    ['southeast', 4, 2],
  ] as const)('places a one-pixel overlay at %s', async (gravity, x, y) => {
    const base = new Uint8Array(5 * 3 * 3)
    const actual = await draw(base, 5, 3, 'rgb8', png(1, 1, red), { gravity })
    base[(y * 5 + x) * 3] = 255
    expect(actual).toEqual([...base])
  })

  it.each([
    [-1, 1, 0, 1, 1, 2],
    [2, 1, 2, 1, 1, 2],
    [1, -1, 1, 0, 2, 1],
    [1, 2, 1, 2, 2, 1],
    [-1, -1, 0, 0, 1, 1],
    [3, 0, 0, 0, 0, 0],
  ] as const)('clips a 2x2 overlay at (%i,%i)', async (left, top, x0, y0, w, h) => {
    const base = new Uint8Array(3 * 3 * 3)
    const actual = await draw(base, 3, 3, 'rgb8', png(2, 2, red), { left, top })
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) base[(y * 3 + x) * 3] = 255
    expect(actual).toEqual([...base])
  })

  it('clips an oversized, patterned overlay using its source coordinates', async () => {
    const image = new PNG({ width: 5, height: 5 })
    for (let i = 0; i < 25; i++) image.data.set([i, 0, 0, 255], i * 4)
    const out = await draw(new Uint8Array(2 * 2 * 3), 2, 2, 'rgb8', PNG.sync.write(image), {
      gravity: 'center',
    })
    expect(out).toEqual([12, 0, 0, 13, 0, 0, 17, 0, 0, 18, 0, 0])
  })

  it.each(['gray8', 'rgb8', 'rgba8'] as const)(
    'stages only the visible samples from pooled, padded %s overlay blocks',
    async (format) => {
      const channels = pixelStorage(format).channels
      const samples = Uint8Array.from({ length: 5 * 13 * channels }, (_, i) => (i * 71 + 127) % 256)
      const registry = new CodecRegistry([
        {
          ...pngCodec,
          async createDecoder() {
            return {
              width: 5,
              height: 13,
              pixelFormat: format,
              capabilities: {
                sequential: true,
                regionDecode: false,
                scaledDecode: false,
                progressive: false,
              },
              decode: () => rows(samples, 5, 13, format, 3),
            }
          },
        },
      ])
      for (const baseFormat of ['gray8', 'rgb8', 'rgba8'] as const) {
        const baseChannels = pixelStorage(baseFormat).channels
        const base = Uint8Array.from(
          { length: 3 * 4 * baseChannels },
          (_, i) => (i * 29 + 17) % 256,
        )
        const out = await pixels(
          compositePixelBlocks(
            rows(base, 3, 4, baseFormat, 2),
            3,
            4,
            baseFormat,
            overlayOperation(png(1, 1, red), { left: -1, top: -6, opacity: 0.75 }),
            { ...context, registry },
            {},
          ),
          baseFormat,
        )
        const expected = Array.from(base, (value, i) => {
          const pixel = Math.floor(i / baseChannels)
          const source = ((6 + Math.floor(pixel / 3)) * 5 + (pixel % 3) + 1) * channels
          const color = (c: number) => Number(samples[source + (channels === 1 ? 0 : c)])
          const sourceAlpha = ((channels === 4 ? color(3) : 255) * 0.75) / 255
          const baseAlpha = baseChannels === 4 ? Number(base[pixel * 4 + 3]) / 255 : 1
          const outputAlpha = sourceAlpha + baseAlpha * (1 - sourceAlpha)
          const c = i % baseChannels
          if (c === 3) return Math.round(outputAlpha * 255)
          if (outputAlpha === 0) return value
          const foreground =
            baseChannels === 1
              ? 0.2126 * color(0) + 0.7152 * color(1) + 0.0722 * color(2)
              : color(c)
          return Math.round(
            (foreground * sourceAlpha + value * baseAlpha * (1 - sourceAlpha)) / outputAlpha,
          )
        })
        expect(out).toEqual(expected)
      }
    },
  )

  it('releases malformed overlay blocks before reading any base rows', async () => {
    let released = 0
    let baseReads = 0
    const registry = new CodecRegistry([
      {
        ...pngCodec,
        async createDecoder() {
          return {
            width: 2,
            height: 2,
            pixelFormat: 'rgb8',
            capabilities: {
              sequential: true,
              regionDecode: false,
              scaledDecode: false,
              progressive: false,
            },
            async *decode(): AsyncGenerator<PixelBlock> {
              yield {
                x: 0,
                y: 0,
                width: 2,
                height: 2,
                stride: 6,
                format: 'rgb8',
                data: new Uint8Array(11),
                release: () => {
                  released++
                },
              }
            },
          }
        },
      },
    ])
    const output = compositePixelBlocks(
      rows(new Uint8Array(12), 2, 2, 'rgb8', 1, () => baseReads++),
      2,
      2,
      'rgb8',
      overlayOperation(png(1, 1, red), {}),
      { ...context, registry },
      {},
    )
    await expect(output.next()).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect(released).toBe(1)
    expect(baseReads).toBe(0)
  })

  it('combines opacity, source alpha, and destination alpha in straight RGB space', async () => {
    const stamp = png(1, 1, [240, 60, 0, 128])
    expect(await draw(Uint8Array.of(0, 0, 120), 1, 1, 'rgb8', stamp, { opacity: 0.5 })).toEqual([
      60, 15, 90,
    ])
    expect(
      await draw(Uint8Array.of(0, 0, 120, 128), 1, 1, 'rgba8', stamp, { opacity: 0.5 }),
    ).toEqual([96, 24, 72, 160])
    expect(await draw(Uint8Array.of(100), 1, 1, 'gray8', stamp, { opacity: 0.5 })).toEqual([98])
    expect(
      await draw(Uint8Array.of(1, 2, 3, 0), 1, 1, 'rgba8', png(1, 1, [250, 250, 250, 0]), {}),
    ).toEqual([1, 2, 3, 0])
    expect(await draw(Uint8Array.of(1, 2, 3, 0), 1, 1, 'rgba8', stamp, { opacity: 0 })).toEqual([
      1, 2, 3, 0,
    ])
  })

  it('preserves the base and matches one large block across intersecting blocks', async () => {
    const width = 6,
      height = 53
    const base = Uint8Array.from({ length: width * height * 4 }, (_, i) => i % 253)
    const stamp = png(3, 9, [50, 25, 247, 77])
    const whole = await draw(base, width, height, 'rgba8', stamp, { left: 1 }, height)
    expect(whole).not.toEqual([...base])
    expect(whole.slice(0, (height - 9) * width * 4)).toEqual([
      ...base.slice(0, (height - 9) * width * 4),
    ])
    expect(await draw(base, width, height, 'rgba8', stamp, { left: 1 }, 2)).toEqual(whole)
  })

  it('uses the registered decoder once, the caller limits, and a private copy of the overlay', async () => {
    let count = 0
    const counted = {
      ...pngCodec,
      async createDecoder(...args: Parameters<NonNullable<typeof pngCodec.createDecoder>>) {
        if (!pngCodec.createDecoder) throw new Error('Missing PNG decoder')
        count++
        return pngCodec.createDecoder(...args)
      },
    }
    const library = browserLibrary([counted])
    const base = await library.open(png(3, 5, [...rgb, 255]))
    const stamp = png(1, 1, red)
    const pipeline = base.sharpen().composite(stamp).png()
    stamp.fill(0)
    expect((await explainImage(pipeline)).remainingStages).toEqual(['sharpen', 'composite'])
    count = 0
    const result = PNG.sync.read(Buffer.from(await pipeline.toUint8Array()))
    expect(count).toBe(2)
    expect([...result.data.subarray(-4)]).toEqual(red)
    expect([...result.data.subarray(0, 4)]).toEqual([...rgb, 255])
    const small = await library.open(png(1, 1, red), {
      limits: { maxDecodedBytes: 16, maxInputBytes: 1000 },
    })
    expect(() => small.composite(new Uint8Array(1001))).toThrow(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    )
    await expect(
      small
        .composite(png(3, 3, red))
        .png()
        .toUint8Array(),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    await expect(
      base
        .composite(Uint8Array.of(7, 7, 7))
        .png()
        .toUint8Array(),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_FORMAT' })
    for (const options of [
      { left: 1.5 },
      { left: Infinity },
      { top: NaN },
      { opacity: -1 },
      { opacity: 1.01 },
      { opacity: NaN },
    ]) {
      expect(() => base.composite(png(1, 1, red), options)).toThrow(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      )
    }
    expect(() => base.composite(new Uint8Array())).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    )
    expect(() =>
      Reflect.apply(base.composite, base, [png(1, 1, red), { gravity: 'bottom' }]),
    ).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }))
  })

  it('normalizes a 16-bit gray overlay and requires an explicit conversion for a 16-bit base', async () => {
    const library = browserLibrary([netpbmCodec, pngCodec])
    const overlay = new Uint8Array([...new TextEncoder().encode('P5\n1 1\n65535\n'), 0x80, 0])
    const base = await library.open(png(1, 1, red))
    const output = await base.composite(overlay).png().toUint8Array()
    expect([...PNG.sync.read(Buffer.from(output)).data]).toEqual([128, 128, 128, 255])
    const high = await library.open(overlay)
    for (const pipeline of [high.sharpen(), high.blur(), high.grayscale(), high.modulate()]) {
      await expect(pipeline.png().toUint8Array()).rejects.toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
      })
    }
    await expect(
      high
        .composite(png(1, 1, red))
        .png()
        .toUint8Array(),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    const converted = await high
      .convertPixelFormat({ format: 'gray8' })
      .sharpen()
      .png()
      .toUint8Array()
    expect([...PNG.sync.read(Buffer.from(converted)).data]).toEqual([128, 128, 128, 255])
  })

  it('applies row operations to animations and selected still frames', async () => {
    const bytes = new Uint8Array(200)
    const writer = new GifWriter(bytes, 2, 1, { palette: [0xffffff, 0] })
    writer.addFrame(0, 0, 2, 1, [0, 1])
    writer.addFrame(0, 0, 2, 1, [1, 0])
    const gif = bytes.subarray(0, writer.end())
    const animated = await images.open(gif, { animated: true })
    for (const pipeline of [
      animated.sharpen(),
      animated.composite(png(1, 1, red)),
      animated.blur(),
      animated.grayscale(),
      animated.modulate(),
    ]) {
      const encoded = await pipeline.gif().toUint8Array()
      expect((await (await images.open(encoded)).metadata()).frames).toBe(2)
    }
    const frame = await images.open(gif, { frame: 1 })
    const output = PNG.sync.read(
      Buffer.from(
        await frame
          .sharpen()
          .composite(png(1, 1, red))
          .png()
          .toUint8Array(),
      ),
    )
    expect([...output.data]).toEqual([0, 0, 0, 255, 255, 0, 0, 255])
  })
})

describe('streamed blur, grayscale and modulation', () => {
  const neutral = { brightness: 1, saturation: 1, hue: 0, lightness: 0 }

  it.each(['gray8', 'rgb8', 'rgba8'] as const)(
    'matches a floating Gaussian from minimum to maximum radius on %s rows',
    async (format) => {
      const channels = pixelStorage(format).channels
      const width = 19
      const height = 71
      const stride = width * channels
      let seed = 31
      const input = Uint8Array.from({ length: stride * height }, () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
        return seed >>> 24
      })
      for (const sigma of [0.30001, 0.5, 0.91, 1, 1.001, 2.25, 3, 5, 7.6, 9.74, 10]) {
        const radius = Math.ceil(3 * sigma)
        const weights = Float64Array.from({ length: 2 * radius + 1 }, (_, i) =>
          Math.exp(-((i - radius) ** 2) / (2 * sigma * sigma)),
        )
        const total = weights.reduce((sum, w) => sum + w, 0)
        const horizontal = Float64Array.from(input, (_, i) => {
          const x = Math.floor((i % stride) / channels)
          let sum = 0
          for (let dx = -radius; dx <= radius; dx++) {
            const xx = Math.max(0, Math.min(width - 1, x + dx))
            sum += Number(weights[dx + radius]) * Number(input[i + (xx - x) * channels])
          }
          return sum / total
        })
        const actual = await pixels(
          gaussianPixelBlocks(rows(input, width, height, format, 7), width, height, format, {
            sigma,
          }),
          format,
        )
        let maxError = 0
        for (let i = 0; i < input.length; i++) {
          if (channels === 4 && i % 4 === 3) {
            expect(actual[i]).toBe(input[i])
            continue
          }
          const y = Math.floor(i / stride)
          let sum = 0
          for (let dy = -radius; dy <= radius; dy++) {
            const yy = Math.max(0, Math.min(height - 1, y + dy))
            sum += Number(weights[dy + radius]) * Number(horizontal[i + (yy - y) * stride])
          }
          maxError = Math.max(maxError, Math.abs(Number(actual[i]) - Math.round(sum / total)))
        }
        expect(maxError, `sigma ${sigma}`).toBeLessThanOrEqual(
          format === 'gray8' && sigma !== 1 ? 0 : 1,
        )
      }
    },
  )

  it('preserves fractional sharpen thresholds on both sides of a Gaussian detail value', async () => {
    const sigma = 7.6
    const radius = Math.ceil(3 * sigma)
    const width = 11
    const height = 67
    const x = 6
    const y = 36
    const index = y * width + x
    const input = Uint8Array.from({ length: width * height }, (_, i) => (91 * i + 37) & 255)
    let sum = 0
    let total = 0
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        const weight = Math.exp(-(dx * dx + dy * dy) / (2 * sigma * sigma))
        const xx = Math.max(0, Math.min(width - 1, x + dx))
        sum += weight * Number(input[(y + dy) * width + xx])
        total += weight
      }
    }
    const value = Number(input[index])
    const detail = value - sum / total
    const sharpened = Math.min(255, Math.max(0, Math.round(value + 3 * detail)))
    expect(Math.abs(sharpened - value)).toBeGreaterThan(1)
    for (const side of [-1, 1]) {
      const threshold = Math.abs(detail) + side * 1e-8
      const actual = await pixels(
        gaussianPixelBlocks(rows(input, width, height, 'gray8', 2), width, height, 'gray8', {
          sigma,
          amount: 3,
          threshold,
        }),
        'gray8',
      )
      expect(actual[index]).toBe(side < 0 ? sharpened : value)
    }
  })

  it.each(['gray8', 'rgb8', 'rgba8'] as const)(
    'matches whole and small padded %s blocks',
    async (format) => {
      const width = 5,
        height = 39
      const channels = pixelStorage(format).channels
      const input = Uint8Array.from(
        { length: width * height * channels },
        (_, i) => (i * 67 + i * i) % 256,
      )
      const run = (blockRows: number) => rows(input, width, height, format, blockRows)
      for (const sigma of [0.3, 1, 1.7]) {
        const blur = (count: number) =>
          pixels(gaussianPixelBlocks(run(count), width, height, format, { sigma }), format)
        const whole = await blur(height)
        expect(await blur(2)).toEqual(whole)
        if (sigma === 0.3) expect(whole).toEqual([...input])
        else expect(whole).not.toEqual([...input])
        if (channels === 4)
          expect(whole.filter((_, i) => i % 4 === 3)).toEqual(
            [...input].filter((_, i) => i % 4 === 3),
          )
      }
      const gray = (count: number) =>
        pixels(grayscalePixelBlocks(run(count), width, height, format), 'gray8')
      const expectedGray = Array.from({ length: width * height }, (_, i) =>
        channels === 1
          ? input[i]
          : Math.round(
              Number(input[i * channels]) * 0.2126 +
                Number(input[i * channels + 1]) * 0.7152 +
                Number(input[i * channels + 2]) * 0.0722,
            ),
      )
      expect(await gray(1)).toEqual(expectedGray)
      expect(await gray(height)).toEqual(expectedGray)

      const modulate = (count: number, options: typeof neutral) =>
        pixels(modulatePixelBlocks(run(count), width, height, format, options), format)
      expect(await modulate(1, neutral)).toEqual([...input])
      const settings = { brightness: 0.7, saturation: 1.5, hue: 72, lightness: -3 }
      const whole = await modulate(height, settings)
      expect(await modulate(2, settings)).toEqual(whole)
      expect(whole).not.toEqual([...input])
      if (channels === 4)
        expect(whole.filter((_, i) => i % 4 === 3)).toEqual(
          [...input].filter((_, i) => i % 4 === 3),
        )
    },
  )

  it.each([1, 1.7])(
    'spreads a corner impulse with repeated edge samples at sigma %s',
    async (sigma) => {
      const width = 9,
        height = 7
      const input = new Uint8Array(width * height)
      input[0] = 255
      const radius = Math.ceil(3 * sigma)
      const weights = Array.from({ length: 2 * radius + 1 }, (_, k) =>
        Math.exp(-((k - radius) ** 2) / (2 * sigma ** 2)),
      )
      const total = weights.reduce((sum, value) => sum + value, 0)
      const actual = await pixels(
        gaussianPixelBlocks(rows(input, width, height, 'gray8', 1), width, height, 'gray8', {
          sigma,
        }),
        'gray8',
      )
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
          let expected = 0
          for (let dy = -radius; dy <= -y; dy++)
            for (let dx = -radius; dx <= -x; dx++) {
              expected +=
                (255 * Number(weights[dx + radius]) * Number(weights[dy + radius])) /
                (total * total)
            }
          expect(
            Math.abs(Number(actual[y * width + x]) - Math.round(expected)),
          ).toBeLessThanOrEqual(sigma === 1 ? 1 : 0)
        }
    },
  )

  it('rotates blue chroma into red and applies gains and offsets in byte space', async () => {
    const sample = Uint8Array.of(0, 0, 255, 19)
    const run = (options: typeof neutral) =>
      pixels(modulatePixelBlocks(rows(sample, 1, 1, 'rgba8', 1), 1, 1, 'rgba8', options), 'rgba8')
    expect(await run({ ...neutral, hue: 90 })).toEqual([219, 0, 40, 19])
    expect(await run({ ...neutral, hue: -270 })).toEqual(await run({ ...neutral, hue: 90 }))
    expect(await run({ ...neutral, brightness: 2, saturation: 0, lightness: 10 })).toEqual([
      47, 47, 47, 19,
    ])
  })

  it('chains the three operations through the Node and browser APIs', async () => {
    for (const library of [nodeLibrary([pngCodec]), browserLibrary([pngCodec])]) {
      const image = await library.open(png(4, 3, [255, 0, 0, 0]))
      const filtered = image
        .grayscale()
        .blur({ sigma: 1 })
        .modulate({ brightness: 2, lightness: 10 })
      expect(await filtered.metadata()).toMatchObject({
        channels: 1,
        hasAlpha: false,
        colorSpace: 'gray',
      })
      expect((await explainImage(filtered.png())).remainingStages).toEqual([
        'grayscale',
        'blur',
        'modulate',
      ])
      const output = PNG.sync.read(Buffer.from(await filtered.png().toUint8Array()))
      expect([...output.data.subarray(0, 4)]).toEqual([118, 118, 118, 255])
      for (const sigma of [0.29, 10.1, NaN, Infinity]) expect(() => image.blur({ sigma })).toThrow()
      for (const invalid of [
        { brightness: -1 },
        { saturation: Infinity },
        { hue: NaN },
        { lightness: -256 },
      ]) {
        expect(() => image.modulate(invalid)).toThrow(
          expect.objectContaining({ code: 'INVALID_INPUT' }),
        )
      }
      for (const method of [image.blur, image.modulate]) {
        expect(() => Reflect.apply(method, image, [null])).toThrow(
          expect.objectContaining({ code: 'INVALID_INPUT' }),
        )
      }
    }
  })

  it('round trips all three JSON definitions including defaults', () => {
    for (const [id, parameters, operation] of [
      ['blur', { sigma: 1.4 }, createBlurOperation({ sigma: 1.4 })],
      ['modulate', { hue: -45 }, createModulateOperation({ hue: -45 })],
      ['grayscale', {}, { type: 'grayscale' }],
    ] as const) {
      const definition = builtInOperationDefinitions.find(
        (d) => d.descriptor.id === `purejsimage.transform.${id}`,
      )
      if (!definition?.lower) throw new Error(`Missing definition: ${id}`)
      const normalized = definition.normalizeParameters(parameters)
      expect(normalized.valid).toBe(true)
      expect(
        definition.lower({ parameters: JSON.parse(JSON.stringify(normalized.value)) }),
      ).toEqual(operation)
    }
  })
})

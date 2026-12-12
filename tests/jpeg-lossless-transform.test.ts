import assert from 'node:assert/strict'
import sharp from 'sharp'
import { describe, expect, it, vi } from 'vitest'
import { jpegCodec } from '../src/codecs/jpeg.ts'
import { createEvidenceSession } from '../src/evidence.ts'
import {
  parseJpegCoefficientImage,
  type JpegCoefficientImage,
} from '../src/codecs/jpeg-coefficients.ts'
import { netpbmCodec } from '../src/codecs/netpbm.ts'
import { createImageLibrary, defaultImageLimits } from '../src/index.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { MemorySource } from '../src/source.ts'
import { channelSwappingRgbProfile } from './icc-fixtures.ts'

const library = createImageLibrary([netpbmCodec, jpegCodec])
const preserve = { preserveCoefficients: true }
const trim = { ...preserve, trimEdges: true }
type Sampling = '400' | '444' | '422' | '420'

const makeJpeg = async (width: number, height: number, sampling: Sampling, progressive = false) => {
  const gray = sampling === '400'
  const channels = gray ? 1 : 3
  const pixels = Buffer.alloc(width * height * channels)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * channels
      const texture = 45 + ((13 * x + 17 * y + x * y) % 104)
      pixels[i] = texture + (x % 52)
      if (!gray) {
        pixels[i + 1] = texture + (y % 43)
        pixels[i + 2] = texture + ((x + y) % 65)
      }
    }
  }
  const pnm = Buffer.concat([
    Buffer.from(`${gray ? 'P5' : 'P6'}\n${width} ${height}\n255\n`),
    pixels,
  ])
  return (await library.open(pnm))
    .jpeg({
      quality: 81,
      progressive,
      restartInterval: 2,
      ...(sampling === '400' ? {} : { chromaSubsampling: sampling }),
    })
    .toBuffer()
}

const segment = (jpeg: Uint8Array, marker: number, payload: Uint8Array): Buffer =>
  Buffer.concat([
    jpeg.subarray(0, 2),
    Buffer.from([255, marker, (payload.length + 2) >>> 8, (payload.length + 2) & 255]),
    payload,
    jpeg.subarray(2),
  ])

const oriented = (jpeg: Uint8Array, orientation: number) =>
  segment(
    jpeg,
    0xe1,
    Uint8Array.of(
      69,
      120,
      105,
      102,
      0,
      0,
      73,
      73,
      42,
      0,
      8,
      0,
      0,
      0,
      1,
      0,
      18,
      1,
      3,
      0,
      1,
      0,
      0,
      0,
      orientation,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
    ),
  )

const parse = async (bytes: Uint8Array) => {
  const result = await parseJpegCoefficientImage(
    new MemorySource(bytes),
    defaultImageLimits,
    defaultImageLimits.maxDecodedBytes,
  )
  assert(result)
  return result
}

// Map source block positions into the destination. Signs below refer to source frequencies.
const destination = (o: number, x: number, y: number, w: number, h: number) => {
  switch (o) {
    case 1:
      return [x, y] as const
    case 2:
      return [w - 1 - x, y] as const
    case 3:
      return [w - 1 - x, h - 1 - y] as const
    case 4:
      return [x, h - 1 - y] as const
    case 5:
      return [y, x] as const
    case 6:
      return [h - 1 - y, x] as const
    case 7:
      return [h - 1 - y, w - 1 - x] as const
    case 8:
      return [y, w - 1 - x] as const
    default:
      throw new Error('Unknown EXIF orientation')
  }
}

const verifyCoefficients = (
  before: JpegCoefficientImage,
  after: JpegCoefficientImage,
  o: number,
  mcuX = 0,
  mcuY = 0,
) => {
  expect(after.progressive).toBe(false)
  expect(after.restartInterval).toBe(before.restartInterval)
  expect(after.components.length).toBe(before.components.length)
  for (const [i, input] of before.components.entries()) {
    const output = after.components[i]
    assert(output)
    expect(output.quantizationTable).toBe(input.quantizationTable)
    expect(output.horizontalSampling).toBe(
      o >= 5 ? input.verticalSampling : input.horizontalSampling,
    )
    expect(output.verticalSampling).toBe(o >= 5 ? input.horizontalSampling : input.verticalSampling)
    const w = o >= 5 ? output.blocksPerColumnForMcu : output.blocksPerLineForMcu
    const h = o >= 5 ? output.blocksPerLineForMcu : output.blocksPerColumnForMcu
    const origin =
      mcuY * input.verticalSampling * input.blocksPerLineForMcu + mcuX * input.horizontalSampling
    const expected = new Int16Array(output.coefficients.length)
    for (let v = 0; v < 8; v++)
      for (let u = 0; u < 8; u++) {
        const src = v * 8 + u
        const dst = o >= 5 ? u * 8 + v : src
        expect(output.quantization[dst]).toBe(input.quantization[src])
        const negateU = [2, 3, 7, 8].includes(o) && u % 2 === 1
        const negateV = [3, 4, 6, 7].includes(o) && v % 2 === 1
        const sign = negateU === negateV ? 1 : -1
        for (let y = 0; y < h; y++)
          for (let x = 0; x < w; x++) {
            const [dx, dy] = destination(o, x, y, w, h)
            expected[(dy * output.blocksPerLineForMcu + dx) * 64 + dst] =
              (input.coefficients[(origin + y * input.blocksPerLineForMcu + x) * 64 + src] ?? 0) *
              sign
          }
      }
    assert.deepEqual(output.coefficients, expected)
  }
}

describe('coefficient-preserving JPEG output', () => {
  it('only reads the coefficient capability when an image requests it', async () => {
    const prepare = jpegCodec.jpegCoefficients
    assert(prepare)
    let lookups = 0
    const codec = {
      ...jpegCodec,
      get jpegCoefficients() {
        lookups++
        return prepare
      },
    }
    const image = await createImageLibrary([codec]).open(await makeJpeg(32, 16, '420'))
    const coefficientImage = image.encode('jpeg', preserve).rotate(90)
    const pixels = image.rotate(90).jpeg()
    const metadata = await pixels.metadata()
    const bytes = await pixels.toBuffer()
    expect(lookups).toBe(0)
    expect(await coefficientImage.metadata()).toMatchObject({ width: 16, height: 32 })
    expect(lookups).toBeGreaterThan(0)
    const afterPlanning = lookups
    expect(await pixels.toBuffer()).toEqual(bytes)
    expect(await pixels.metadata()).toEqual(metadata)
    expect(lookups).toBe(afterPlanning)
  })

  it('uses the current JPEG encoder and its receiver after registration', async () => {
    const image = await library.open(await makeJpeg(16, 16, '444'))
    const original = jpegCodec.createEncoder
    assert(original)
    let calls = 0
    try {
      const evidence = createEvidenceSession({ mode: 'trace' })
      evidence.subscribe((event) => {
        if (
          event.type === 'operation' &&
          event.operationId === 'encoder-open' &&
          event.phase === 'start'
        ) {
          jpegCodec.createEncoder = function (sink, request) {
            expect(this).toBe(jpegCodec)
            calls++
            return original.call(this, sink, request)
          }
        }
      })
      await image.jpeg().toBuffer({ evidence: evidence.context })
      expect(calls).toBe(1)
      delete jpegCodec.createEncoder
      await expect(image.jpeg().toBuffer()).rejects.toThrow(/jpeg encoding is not implemented/)
    } finally {
      jpegCodec.createEncoder = original
    }
  })

  it('loads the planner on coefficient metadata and the writer only on coefficient output', async () => {
    const input = await makeJpeg(16, 16, '420')
    const loaded: string[] = []
    vi.resetModules()
    vi.doMock(import('../src/codecs/jpeg-lossless-plan.ts'), async (original) => {
      loaded.push('plan')
      return original()
    })
    vi.doMock(import('../src/codecs/jpeg-lossless-transform.ts'), async (original) => {
      loaded.push('writer')
      return original()
    })
    vi.doMock(import('../src/codecs/jpeg-lossless-tables.ts'), async (original) => {
      loaded.push('tables')
      return original()
    })
    try {
      const { jpegCodec } = await import('../src/codecs/jpeg.ts')
      const image = await createImageLibrary([jpegCodec]).open(input)
      await image.rotate(90).jpeg().metadata()
      await image.rotate(90).jpeg().toBuffer()
      expect(loaded).toEqual([])
      const lossless = image.rotate(90).jpeg(preserve)
      await lossless.metadata()
      expect(loaded).toEqual(['plan'])
      await lossless.toBuffer()
      expect(loaded.sort()).toEqual(['plan', 'tables', 'writer'])
    } finally {
      vi.doUnmock(import('../src/codecs/jpeg-lossless-plan.ts'))
      vi.doUnmock(import('../src/codecs/jpeg-lossless-transform.ts'))
      vi.doUnmock(import('../src/codecs/jpeg-lossless-tables.ts'))
      vi.resetModules()
    }
  })

  it.each(['400', '444', '422', '420'] as const)(
    'preserves every coefficient for EXIF 1–8 with %s sampling',
    async (sampling) => {
      let maximum = 0
      let total = 0
      let samples = 0
      for (const progressive of [false, true]) {
        const bytes = await makeJpeg(48, 32, sampling, progressive)
        const input = await parse(bytes)
        for (let o = 1; o <= 8; o++) {
          const image = (await library.open(oriented(bytes, o))).autoOrient()
          const result = await image.jpeg(preserve).toBuffer()
          const output = await parse(result)
          expect([output.width, output.height]).toEqual(o >= 5 ? [32, 48] : [48, 32])
          verifyCoefficients(input, output, o)
          const length = 48 * 32 * 3
          const ref = (await image.ppm().toBuffer()).subarray(-length)
          const actual = (await (await library.open(result)).ppm().toBuffer()).subarray(-length)
          for (let i = 0; i < length; i++) {
            const difference = Math.abs((actual[i] ?? 0) - (ref[i] ?? 0))
            maximum = Math.max(maximum, difference)
            total += difference
          }
          samples += length
        }
      }
      expect(maximum).toBeLessThanOrEqual(1)
      expect(total / samples).toBeLessThan(0.1)
    },
  )

  it('preserves a mirrored even-frequency coefficient at an IDCT rounding boundary', async () => {
    // Nine identical 8x8 blocks. Only horizontal AC frequency 4 is nonzero.
    const marker = (code: number, ...payload: number[]) => [
      255,
      code,
      0,
      payload.length + 2,
      ...payload,
    ]
    const counts = (one: number, two: number) => [one, two, ...new Uint8Array(14)]
    const bits = `00${(508).toString(2)}10`.repeat(9)
    const padded = bits.padEnd(Math.ceil(bits.length / 8) * 8, '1')
    const entropy = []
    for (let i = 0; i < padded.length; i += 8) {
      const byte = Number.parseInt(padded.slice(i, i + 8), 2)
      entropy.push(byte)
      if (byte === 255) entropy.push(0)
    }
    const bytes = Uint8Array.from([
      255,
      216,
      ...marker(219, 0, ...new Uint8Array(64).fill(1)),
      ...marker(192, 8, 0, 24, 0, 24, 1, 1, 17, 0),
      ...marker(196, 0, ...counts(1, 0), 0, 16, ...counts(1, 1), 0xd9, 0),
      ...marker(218, 1, 1, 0, 0, 63, 0),
      ...entropy,
      255,
      217,
    ])
    const mirror = (await library.open(bytes)).flop()
    const output = await mirror.jpeg(preserve).toBuffer()
    verifyCoefficients(await parse(bytes), await parse(output), 2)
    const ref = (await mirror.pgm().toBuffer()).subarray(-576)
    const actual = (await (await library.open(output)).pgm().toBuffer()).subarray(-576)
    const differences = actual.map((value, i) => Math.abs(value - (ref[i] ?? 0)))
    const mean = differences.reduce((sum, difference) => sum + difference, 0) / differences.length
    expect(Math.max(...differences)).toBe(1)
    expect(mean).toBe(0.5)
  })

  it('composes quarter turns and mirrors in pipeline order, including cancellation', async () => {
    const bytes = await makeJpeg(48, 32, '422')
    const image = await library.open(bytes)
    const input = await parse(bytes)
    for (const [operation, orientation] of [
      [image.rotate(90), 6],
      [image.rotate(-90), 8],
      [image.rotate(540), 3],
      [image.flip(), 4],
      [image.flop(), 2],
      [image.flip().rotate(90), 5],
      [image.rotate(90).flip(), 7],
      [image.rotate(90).rotate(270), 1],
    ] as const) {
      verifyCoefficients(
        input,
        await parse(await operation.encode('jpeg', preserve).toBuffer()),
        orientation,
      )
    }
  })

  it.each(['400', '444', '422', '420'] as const)(
    'crops %s coefficients before or after auto-orientation',
    async (sampling) => {
      for (const progressive of [false, true]) {
        const bytes = await makeJpeg(96, 80, sampling, progressive)
        const input = await parse(bytes)
        const source = await library.open(oriented(bytes, 6))
        const a = source.crop({ x: 16, y: 16, width: 48, height: 32 }).autoOrient()
        const b = source.autoOrient().crop({ x: 32, y: 16, width: 32, height: 48 })
        const output = await a.keepExif().jpeg(preserve).toBuffer()
        assert.deepEqual(await b.keepExif().jpeg(preserve).toBuffer(), output)
        const expected = { width: 32, height: 48, orientation: 1 }
        expect(await b.keepExif().jpeg(preserve).metadata()).toMatchObject(expected)
        expect(await (await library.open(output)).metadata()).toMatchObject(expected)
        verifyCoefficients(
          input,
          await parse(output),
          6,
          sampling === '420' || sampling === '422' ? 1 : 2,
          sampling === '420' ? 1 : 2,
        )
      }
    },
  )

  it('matches a pixel crop decoded by libjpeg for full-resolution chroma', async () => {
    const bytes = await makeJpeg(91, 69, '444', true)
    const region = { x: 16, y: 8, width: 61, height: 45 }
    const cropped = await (await library.open(bytes)).crop(region).jpeg(preserve).toBuffer()
    const expected = await sharp(bytes)
      .extract({ left: region.x, top: region.y, width: region.width, height: region.height })
      .raw()
      .toBuffer()
    assert.deepEqual(await sharp(cropped).raw().toBuffer(), expected)
  })

  it('handles partial crop ends, reflected origins and explicit edge trimming', async () => {
    const bytes = await makeJpeg(96, 80, '420')
    const source = await library.open(bytes)
    const input = await parse(bytes)
    const crop = { x: 16, y: 16, width: 37, height: 29 }
    const partial = source.crop(crop)
    const output = await parse(await partial.jpeg(preserve).toBuffer())
    expect([output.width, output.height]).toEqual([37, 29])
    verifyCoefficients(input, output, 1, 1, 1)
    verifyCoefficients(
      input,
      await parse(await source.flop().crop(crop).jpeg(preserve).toBuffer()),
      2,
      2,
      1,
    )
    await expect(partial.flip().jpeg(preserve).toBuffer()).rejects.toThrow(/trimEdges/)
    const trimmed = await parse(await partial.flip().jpeg(trim).toBuffer())
    expect([trimmed.width, trimmed.height]).toEqual([37, 16])
    verifyCoefficients(input, trimmed, 4, 1, 1)
    const nested = source.flop().crop(crop).flop().crop({ x: 16, y: 0, width: 16, height: 16 })
    verifyCoefficients(input, await parse(await nested.jpeg(trim).toBuffer()), 1, 4, 1)
    await expect(
      source
        .crop({ ...crop, x: 64 })
        .jpeg(preserve)
        .toBuffer(),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    for (const origin of [
      { x: 8, y: 16 },
      { x: 16, y: 8 },
    ]) {
      await expect(
        source
          .crop({ ...crop, ...origin })
          .jpeg(trim)
          .metadata(),
      ).rejects.toThrow(/MCU-aligned/)
    }
  })

  it('swaps the alignment grid after a quarter turn on 4:2:2 input', async () => {
    const bytes = await makeJpeg(96, 80, '422')
    const image = (await library.open(bytes)).rotate(90)
    const out = await image.crop({ x: 8, y: 16, width: 32, height: 32 }).jpeg(preserve).toBuffer()
    verifyCoefficients(await parse(bytes), await parse(out), 6, 1, 5)
    await expect(
      image.crop({ x: 16, y: 8, width: 32, height: 32 }).jpeg(preserve).toBuffer(),
    ).rejects.toThrow(/MCU-aligned/)
  })

  it('composes EXIF with explicit turns and handles full cycles without trimming', async () => {
    const bytes = await makeJpeg(33, 19, '420')
    const input = await parse(bytes)
    const image = await library.open(oriented(bytes, 6))
    const cycle = image.rotate(270).autoOrient().keepExif().jpeg(preserve)
    const output = await cycle.toBuffer()
    verifyCoefficients(input, await parse(output), 1)
    expect((await (await library.open(output)).metadata()).orientation).toBe(1)
    await expect(image.autoOrient().autoOrient().jpeg(preserve).toBuffer()).rejects.toThrow(
      /Multiple auto-orient/,
    )
  })

  it('preserves aligned partial edges and trims only edges moved to the top or left', async () => {
    const bytes = await makeJpeg(35, 29, '420')
    const input = await parse(bytes)
    const dimensions = [
      [35, 29],
      [32, 29],
      [32, 16],
      [35, 16],
      [29, 35],
      [16, 35],
      [16, 32],
      [29, 32],
    ]
    for (let o = 1; o <= 8; o++) {
      const image = (await library.open(oriented(bytes, o))).autoOrient()
      if (o !== 1 && o !== 5) {
        await expect(image.jpeg(preserve).toBuffer()).rejects.toThrow(/trimEdges/)
        await expect(image.jpeg(preserve).metadata()).rejects.toThrow(/trimEdges/)
      }
      const output = image.jpeg(o === 1 || o === 5 ? preserve : trim)
      const parsed = await parse(await output.toBuffer())
      expect([parsed.width, parsed.height]).toEqual(dimensions[o - 1])
      expect(await output.metadata()).toMatchObject({ width: parsed.width, height: parsed.height })
      verifyCoefficients(input, parsed, o)
    }
    const small = await library.open(await makeJpeg(7, 7, '420'))
    await expect(small.flip().jpeg(trim).toBuffer()).rejects.toThrow(/whole image/)
    const partial = await library.open(bytes)
    expect(await partial.flip().flip().jpeg(preserve).metadata()).toMatchObject({
      width: 35,
      height: 29,
    })
  })

  it('limits the chroma interpolation difference from a trimmed 4:2:0 turn to the new boundary', async () => {
    const image = await library.open(await makeJpeg(35, 29, '420'))
    const source = (await image.ppm().toBuffer()).subarray(-35 * 29 * 3)
    const turned = await image.rotate(90).jpeg(trim).toBuffer()
    const rgb = (await (await library.open(turned)).ppm().toBuffer()).subarray(-16 * 35 * 3)
    let interiorMax = 0
    let edgeMax = 0
    for (let y = 0; y < 35; y++)
      for (let x = 0; x < 16; x++)
        for (let c = 0; c < 3; c++) {
          const d = Math.abs(
            (source[((15 - x) * 35 + y) * 3 + c] ?? 0) - (rgb[(y * 16 + x) * 3 + c] ?? 0),
          )
          if (x) interiorMax = Math.max(interiorMax, d)
          else edgeMax = Math.max(edgeMax, d)
        }
    expect(interiorMax).toBeLessThanOrEqual(1)
    expect(edgeMax).toBeGreaterThan(0)
  })

  it('keeps requested EXIF and ICC and resets kept orientation after rotating', async () => {
    const icc = channelSwappingRgbProfile()
    const jpeg = oriented(await makeJpeg(48, 32, '420'), 6)
    const image = (
      await library.open(
        segment(jpeg, 0xe2, Buffer.concat([Buffer.from('ICC_PROFILE\0\x01\x01', 'latin1'), icc])),
      )
    ).autoOrient()
    for (const [keepExif, keepIcc] of [
      [false, false],
      [true, false],
      [false, true],
      [true, true],
    ]) {
      let pipeline = image
      if (keepExif) pipeline = pipeline.keepExif()
      if (keepIcc) pipeline = pipeline.keepIcc()
      const output = await pipeline.jpeg(preserve).toBuffer()
      const metadata = await jpegCodec.preservedMetadata?.(
        new MemorySource(output),
        defaultImageLimits,
      )
      expect(metadata?.exif?.[18]).toBe(keepExif ? 1 : undefined)
      expect(metadata?.icc).toEqual(keepIcc ? icc : undefined)
    }
  })

  it('reads separately scanned components and refuses ambiguous quantizers', async () => {
    const marker = (code: number, ...payload: number[]) => [
      255,
      code,
      (payload.length + 2) >>> 8,
      (payload.length + 2) & 255,
      ...payload,
    ]
    // Each component has two zero blocks, one on either side of restart zero.
    const counts = [1, ...new Uint8Array(15)]
    const quant = marker(219, 0, ...new Uint8Array(64).fill(1))
    const scan = (id: number) => [...marker(218, 1, id, 0, 0, 63, 0), 0x3f, 255, 208, 0x3f]
    const bytes = Uint8Array.from([
      255,
      216,
      ...quant,
      ...marker(192, 8, 0, 8, 0, 16, 3, 1, 17, 0, 2, 17, 0, 3, 17, 0),
      ...marker(196, 0, ...counts, 0, 16, ...counts, 0),
      ...marker(221, 0, 1),
      ...scan(1),
      ...scan(2),
      ...scan(3),
      255,
      217,
    ])
    const output = await (await library.open(bytes)).rotate(90).jpeg(preserve).toBuffer()
    verifyCoefficients(await parse(bytes), await parse(output), 6)
    const replaced = Buffer.concat([
      bytes.subarray(0, -2),
      Buffer.from(marker(219, 0, ...new Uint8Array(64).fill(42))),
      bytes.subarray(-2),
    ])
    await expect((await library.open(replaced)).jpeg(preserve).toBuffer()).rejects.toThrow(
      /quantization table redefined/,
    )
  })

  it('honors cancellation while the coefficient metadata planner is loading', async () => {
    const controller = new AbortController()
    const reason = new Error('cancel metadata')
    const prepare = jpegCodec.jpegCoefficients
    assert(prepare)
    const cancellable = createImageLibrary([
      {
        ...jpegCodec,
        async jpegCoefficients(...args) {
          const plan = await prepare(...args)
          controller.abort(reason)
          return plan
        },
      },
    ])
    const image = await cancellable.open(await makeJpeg(16, 16, '420'))
    await expect(image.jpeg(preserve).metadata({ signal: controller.signal })).rejects.toBe(reason)
  })

  it('enforces allocation limits and aborts the sink before emitting JPEG bytes', async () => {
    const input = await library.open(await makeJpeg(1, 1, '400'), {
      limits: { maxDecodedBytes: 8 },
    })
    let aborted = false
    let writes = 0
    await expect(
      input.jpeg(preserve).toSink({
        async write() {
          writes++
        },
        async close() {
          throw new Error('Unexpected successful output')
        },
        async abort() {
          aborted = true
        },
      }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    expect(writes).toBe(0)
    expect(aborted).toBe(true)
  })

  it('rejects incompatible operations and settings on both JPEG entry points', async () => {
    const img = await library.open(await makeJpeg(32, 32, '444'))
    for (const options of [
      { quality: 90 },
      { chromaSubsampling: '420' } as const,
      { progressive: false },
      { restartInterval: 0 },
      { background: '#ffffff' } as const,
    ]) {
      expect(() => img.jpeg({ ...preserve, ...options })).toThrow(/re-encode settings/)
      expect(() => img.encode('jpeg', { ...preserve, ...options })).toThrow(/re-encode settings/)
    }
    expect(() => img.jpeg({ trimEdges: true })).toThrow(/requires preserveCoefficients/)
    for (const pipeline of [
      img.resize({ width: 8 }),
      img.rotate(45),
      img.crop({ x: 1, y: 0, width: 16, height: 16 }),
      img.jpeg(),
      img.sharpen(),
    ]) {
      await expect(pipeline.jpeg(preserve).toBuffer()).rejects.toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
      })
    }
    await expect(img.jpeg(preserve).ppm().toBuffer()).rejects.toThrow(/single JPEG output/)
    assert(jpegCodec.createEncoder)
    await expect(
      jpegCodec.createEncoder(new Uint8ArraySink(), {
        width: 8,
        height: 8,
        pixelFormat: 'rgb8',
        options: preserve,
      }),
    ).rejects.toThrow(/encoded JPEG source/)
    const nonJpeg = await library.open(await img.ppm().toBuffer())
    await expect(nonJpeg.jpeg(preserve).toBuffer()).rejects.toThrow(/JPEG source/)
  })
})

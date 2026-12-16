import { readFile } from 'node:fs/promises'

import { describe, expect, it } from 'vitest'
import { createWasmJpegAccelerator } from '../src/accelerator-entries/wasm-jpeg-node.ts'
import {
  createWasmJpegAcceleratorWithLoader,
  createWasmJpegAcceleratorWithLoaders,
} from '../src/accelerators/wasm/jpeg.ts'
import type { DecodeRequest, DecoderOptions, ImageCodec, ImageDecoder } from '../src/codec.ts'
import { accelerateJpegCodec, type JpegDecodeAcceleration, jpegCodec } from '../src/codecs/jpeg.ts'
import { decodeBaselineJpeg, parseBaselineJpegSource } from '../src/codecs/jpeg-baseline.ts'
import { parseJpegCoefficientImage } from '../src/codecs/jpeg-coefficients.ts'
import { jpegCoefficientWriter } from '../src/codecs/jpeg-encode.ts'
import { type DecodeScalePlan, plannedDecodeScale } from '../src/decode-scale.ts'
import { ImageError } from '../src/errors.ts'
import { defaultImageLimits } from '../src/limits.ts'
import type { PixelFormat } from '../src/pixel.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'
import { channelSwappingRgbProfile } from './icc-fixtures.ts'

const artifactUrl = new URL('../src/accelerator-entries/jpeg-decoder.wasm', import.meta.url)
const simdDecoderArtifactUrl = new URL(
  '../src/accelerator-entries/jpeg-decoder-simd.wasm',
  import.meta.url,
)
const scalarEncoderArtifactUrl = new URL(
  '../src/accelerator-entries/jpeg-encoder.wasm',
  import.meta.url,
)
const simdEncoderArtifactUrl = new URL(
  '../src/accelerator-entries/jpeg-encoder-simd.wasm',
  import.meta.url,
)
const fixtureUrl = new URL(
  '../benchmark/corpus/files/jpeg-reference/generated-sof1-8bit.jpg',
  import.meta.url,
)

const instantiate = async (): Promise<WebAssembly.Instance> => {
  const result = await WebAssembly.instantiate(await readFile(artifactUrl))
  return result.instance
}
const instantiateArtifact = async (url: URL): Promise<WebAssembly.Instance> => {
  const result = await WebAssembly.instantiate(await readFile(url))
  return result.instance
}

type WasmNumberFunction = (...arguments_: readonly number[]) => number

const numberExport = (instance: WebAssembly.Instance, name: string): WasmNumberFunction => {
  const value: unknown = instance.exports[name]
  if (typeof value !== 'function') throw new Error(`Missing WASM export ${name}`)
  return (...arguments_: readonly number[]): number => {
    const result: unknown = Reflect.apply(value, undefined, arguments_)
    if (typeof result !== 'number') throw new Error(`WASM export ${name} returned no number`)
    return result
  }
}

const memoryExport = (instance: WebAssembly.Instance): WebAssembly.Memory => {
  const value: unknown = instance.exports.memory
  if (!(value instanceof WebAssembly.Memory)) throw new Error('Missing WASM memory export')
  return value
}

const decoderPixels = async (
  decoder: ImageDecoder,
  request: DecodeRequest = {},
): Promise<Uint8Array> => {
  const scale = request.scaleDenominator ?? 1
  const width = request.width ?? Math.ceil(decoder.width / scale) - (request.x ?? 0)
  const height = request.height ?? Math.ceil(decoder.height / scale) - (request.y ?? 0)
  const output = new Uint8Array(width * height * 3)
  for await (const block of decoder.decode(request)) {
    expect(block.format).toBe('rgb8')
    for (let row = 0; row < block.height; row += 1) {
      output.set(
        block.data.subarray(row * block.stride, row * block.stride + block.width * 3),
        ((block.y + row) * width + block.x) * 3,
      )
    }
    block.release?.()
  }
  return output
}
const decodeInput = async (
  codec: ImageCodec,
  input: Uint8Array,
  request: DecodeRequest = {},
  options: DecoderOptions & DecodeScalePlan = {},
): Promise<Uint8Array> => {
  const decoder = await codec.createDecoder?.(new MemorySource(input), defaultImageLimits, options)
  if (!decoder) throw new Error('JPEG decoder is unavailable')
  return decoderPixels(decoder, request)
}

const decode = async (codec: ImageCodec, request: DecodeRequest = {}): Promise<Uint8Array> =>
  decodeInput(codec, await readFile(fixtureUrl), request)

const decodeFile = async (codec: ImageCodec, url: URL): Promise<Uint8Array> => {
  const input = await readFile(url)
  const decoder = await codec.createDecoder?.(new MemorySource(input), defaultImageLimits)
  if (!decoder) throw new Error('JPEG decoder is unavailable')
  return decoderPixels(decoder)
}
const encodePixels = async (
  codec: ImageCodec,
  format: PixelFormat,
  chromaSubsampling: '420' | '422' | '444',
  restartInterval: number,
  width = 35,
  height = 27,
  icc?: Uint8Array,
  progressive = false,
  optimize = false,
): Promise<{ readonly input: Uint8Array; readonly output: Uint8Array }> => {
  const channels = format === 'gray8' ? 1 : format === 'rgb8' ? 3 : 4
  const input = new Uint8Array(width * height * channels)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * channels
      input[offset] = (x * 7 + y * 3) & 255
      if (channels > 1) {
        input[offset + 1] = (x * 2 + y * 11) & 255
        input[offset + 2] = (x * 13 + y * 5) & 255
      }
      if (channels === 4) input[offset + 3] = 255
    }
  }
  const sink = new Uint8ArraySink()
  const encoder = await codec.createEncoder?.(sink, {
    width,
    height,
    pixelFormat: format,
    ...(icc ? { metadata: { icc } } : {}),
    options: {
      quality: 86,
      chromaSubsampling,
      restartInterval,
      progressive,
      ...(optimize && { optimize }),
    },
  })
  if (!encoder) throw new Error('JPEG encoder is unavailable')
  await encoder.write({
    data: input,
    format,
    height,
    stride: width * channels,
    width,
    x: 0,
    y: 0,
  })
  await encoder.finish()
  return { input, output: sink.toUint8Array() }
}

const decodedPsnr = async (
  encoded: Uint8Array,
  input: Uint8Array,
  format: PixelFormat,
): Promise<number> => {
  const decoded = await decodeInput(jpegCodec, encoded)
  const channels = format === 'gray8' ? 1 : format === 'rgb8' ? 3 : 4
  let error = 0
  for (let pixel = 0; pixel < decoded.byteLength / 3; pixel += 1) {
    for (let channel = 0; channel < 3; channel += 1) {
      const expected =
        format === 'gray8' ? (input[pixel] ?? 0) : (input[pixel * channels + channel] ?? 0)
      const difference = (decoded[pixel * 3 + channel] ?? 0) - expected
      error += difference * difference
    }
  }
  const meanSquaredError = error / decoded.byteLength
  return meanSquaredError === 0
    ? Number.POSITIVE_INFINITY
    : 10 * Math.log10((255 * 255) / meanSquaredError)
}

describe('Rust/WASM JPEG accelerator', () => {
  it.each([
    ['decoder scalar', artifactUrl] as const,
    ['decoder SIMD', simdDecoderArtifactUrl] as const,
    ['encoder scalar', scalarEncoderArtifactUrl] as const,
    ['encoder SIMD', simdEncoderArtifactUrl] as const,
  ])('keeps the initial %s memory within four WASM pages', async (_kind, url) => {
    const instance = await instantiateArtifact(url)
    expect(memoryExport(instance).buffer.byteLength).toBeLessThanOrEqual(4 * 65_536)
  })

  it('rejects decoder input that aliases its static scratch storage', async () => {
    const instance = await instantiate()
    const scratchPointer = numberExport(instance, 'jpeg_decoder_quantization_ptr')()
    const start = numberExport(instance, 'jpeg_decoder_start')

    expect(start(scratchPointer, 1, 0, 30, 0, 1, 0, 3, 0, 1, 1, 1, 1, 1, 1, 0, 0)).toBe(10)
  })

  it('rejects out-of-bounds and overlapping encoder buffers without trapping', async () => {
    const instance = await instantiateArtifact(scalarEncoderArtifactUrl)
    const memory = memoryExport(instance)
    const start = numberExport(instance, 'jpeg_encoder_start')
    const write = numberExport(instance, 'jpeg_encoder_write')
    const initialBytes = memory.buffer.byteLength

    expect(start(16, 16, 3, 80, 1, 0, 0xff_ff_ff, initialBytes - 8, 1024)).toBe(10)

    memory.grow(1)
    expect(start(16, 16, 3, 80, 1, 0, 0xff_ff_ff, initialBytes, 4096)).toBe(0)
    expect(write(memory.buffer.byteLength - 4, 768, 48, 16)).toBe(11)
    expect(write(initialBytes, 768, 48, 16)).toBe(11)
  })

  it('keeps multiple JPEG providers in explicit registration order', async () => {
    const calls: string[] = []
    const unavailable = (name: string): JpegDecodeAcceleration => ({
      async decode() {
        calls.push(name)
        return undefined
      },
    })
    const first = accelerateJpegCodec(jpegCodec, unavailable('first'))
    const second = accelerateJpegCodec(first, unavailable('second'))

    await expect(decode(second)).resolves.toEqual(await decode(jpegCodec))
    expect(calls).toEqual(['first', 'second'])
  })

  it('loads the checked-in artifact through the public Node entry', async () => {
    const accelerated = createWasmJpegAccelerator({ minimumPixels: 1 }).accelerate(jpegCodec)
    await expect(decode(accelerated)).resolves.toEqual(await decode(jpegCodec))
  })

  it('matches the complete TypeScript baseline decode exactly and reuses one warm instance', async () => {
    let loads = 0
    const accelerator = createWasmJpegAcceleratorWithLoader(
      async () => {
        loads += 1
        return instantiate()
      },
      { minimumPixels: 1 },
    )
    const accelerated = accelerator.accelerate(jpegCodec)
    const expected = await decode(jpegCodec)

    await expect(decode(accelerated)).resolves.toEqual(expected)
    await expect(decode(accelerated, { x: 3, y: 2, width: 29, height: 17 })).resolves.toEqual(
      await decode(jpegCodec, { x: 3, y: 2, width: 29, height: 17 }),
    )
    expect(loads).toBe(1)
  })
  it('matches the TypeScript decoder exactly through the SIMD artifact', async () => {
    let loads = 0
    const accelerator = createWasmJpegAcceleratorWithLoaders(
      {
        simdDecoder: async () => {
          loads += 1
          return instantiateArtifact(simdDecoderArtifactUrl)
        },
      },
      { minimumPixels: 1 },
    )
    const accelerated = accelerator.accelerate(jpegCodec)
    await expect(decode(accelerated)).resolves.toEqual(await decode(jpegCodec))
    expect(loads).toBe(1)
  })

  it.each(['generated-yuv440.jpg', 'generated-yuv411.jpg'])(
    'matches the TypeScript decoder for %s',
    async (file) => {
      const accelerator = createWasmJpegAcceleratorWithLoader(instantiate, { minimumPixels: 1 })
      const accelerated = accelerator.accelerate(jpegCodec)
      const url = new URL(`../benchmark/corpus/files/jpeg-reference/${file}`, import.meta.url)
      await expect(decodeFile(accelerated, url)).resolves.toEqual(await decodeFile(jpegCodec, url))
    },
  )

  it('matches full-resolution progressive reconstruction exactly', async () => {
    const accelerator = createWasmJpegAcceleratorWithLoader(instantiate, { minimumPixels: 1 })
    const accelerated = accelerator.accelerate(jpegCodec)
    const progressiveUrl = new URL(
      '../benchmark/corpus/files/jpeg-reference/generated-progressive.jpg',
      import.meta.url,
    )

    await expect(decodeFile(accelerated, progressiveUrl)).resolves.toEqual(
      await decodeFile(jpegCodec, progressiveUrl),
    )
  })

  it.each(['scalar', 'simd'] as const)(
    'decodes complete progressive scans in %s WASM',
    async (variant) => {
      const instance = await instantiateArtifact(
        variant === 'simd' ? simdDecoderArtifactUrl : artifactUrl,
      )
      const batch = numberExport(instance, 'jpeg_progressive_batch')
      const start = numberExport(instance, 'jpeg_decoder_start')
      const scan = numberExport(instance, 'jpeg_progressive_scan')
      let stride = 0
      let compactRenders = 0
      let calls = 0
      const loader = async () => ({
        exports: {
          ...instance.exports,
          jpeg_progressive_scan: (...args: number[]) => {
            stride = args[7] ?? 0
            return scan(...args)
          },
          jpeg_decoder_start: (...args: number[]) => {
            const status = start(...args)
            if (status === 0 && args[18] === 2) compactRenders++
            return status
          },
          jpeg_progressive_batch: (...args: number[]) => {
            calls++
            return batch(...args)
          },
        },
      })
      const codec = createWasmJpegAcceleratorWithLoaders(
        variant === 'simd' ? { simdDecoder: loader } : { decoder: loader },
        { minimumPixels: 1 },
      ).accelerate(jpegCodec)
      const files = await Promise.all(
        ['generated-progressive.jpg', 'generated-progressive-zrl.jpg'].map((name) =>
          readFile(new URL(`../benchmark/corpus/files/jpeg-reference/${name}`, import.meta.url)),
        ),
      )
      const encoded = await Promise.all(
        (
          [
            ['rgb8', '420', undefined],
            ['rgb8', '444', channelSwappingRgbProfile()],
            ['gray8', '444', undefined],
          ] as const
        ).map(
          async ([format, sampling, icc]) =>
            (await encodePixels(jpegCodec, format, sampling, 3, 77, 49, icc, true)).output,
        ),
      )
      for (const input of [...files, ...encoded]) {
        // A third source read would be the reference retry after the accelerator
        // has already read this entire small fixture (baseline probe + scan input).
        const open = async (scale?: 2 | 4 | 8) => {
          let reads = 0
          calls = 0
          const options: DecoderOptions & DecodeScalePlan = scale
            ? { [plannedDecodeScale]: () => scale, tolerantDecoding: false }
            : {}
          const decoder = await codec.createDecoder?.(
            {
              size: input.length,
              async read(offset, length) {
                if (++reads > 2) throw new Error('Progressive WASM unexpectedly fell back')
                return input.subarray(offset, offset + length)
              },
            },
            defaultImageLimits,
            options,
          )
          if (!decoder) throw new Error('Missing progressive decoder')
          expect(decoder.capabilities.progressive).toBe(true)
          expect(calls).toBeGreaterThan(0)
          expect(stride).toBe(8 / (scale ?? 1))
          return decoder
        }
        const decoder = await open()
        const reference = await jpegCodec.createDecoder?.(
          new MemorySource(input),
          defaultImageLimits,
        )
        if (!reference) throw new Error('Missing progressive decoder')
        for (const request of [
          {},
          { scaleDenominator: 2 },
          { scaleDenominator: 4 },
          { x: 1, y: 2, width: 5, height: 4, scaleDenominator: 4 },
        ] as const) {
          expect(await decoderPixels(decoder, request)).toEqual(
            await decoderPixels(reference, request),
          )
        }
        for (const scaleDenominator of [2, 4, 8] as const) {
          const planned = await open(scaleDenominator)
          const request = { scaleDenominator }
          expect(await decoderPixels(planned, request)).toEqual(
            await decoderPixels(reference, request),
          )
          await expect(decoderPixels(planned)).rejects.toThrow('requires a reduced scale')
        }
      }
      expect(compactRenders).toBeGreaterThan(0)
    },
  )

  it.each([artifactUrl, simdDecoderArtifactUrl])(
    'refines sparse coefficients across a zero run and a two-block EOB run',
    async (url) => {
      const instance = await instantiateArtifact(url)
      const memory = memoryExport(instance)
      const input = memory.buffer.byteLength
      memory.grow(1)
      const bytes = new Uint8Array(memory.buffer)
      const ptr = (name: string) => numberExport(instance, `jpeg_decoder_${name}_ptr`)()
      bytes[ptr('horizontal_sampling')] = 1
      bytes[ptr('vertical_sampling')] = 1
      // Four three-bit codes: EOB, 16 zeros, two zeros plus a new AC, and a two-block EOB run.
      bytes[ptr('ac_counts') + 2] = 4
      bytes.set([0, 0xf0, 0x21, 0x10], ptr('ac_symbols'))
      expect(numberExport(instance, 'jpeg_progressive_scan')(1, 63, 1, 0, 1, 0, 0, 8, 0)).toBe(0)
      const positions = [1, 9, 17, 27, 29, 63] // spectral positions 1, 4, 8, 24, 40 and 63
      const values = [2, -2, 4, -4, 2, -2]
      const tile = new Int16Array(memory.buffer, input + 64, 128)
      for (const [i, pos] of positions.entries()) tile[pos] = values[i] ?? 0
      tile[64 + 63] = 6
      const expected = tile.slice()
      expected[1] = 3
      expected[9] = -3
      expected[2] = 1 // the new AC is in spectral position 5
      expected[27] = -5
      expected[63] = -3
      expected[127] = 7
      const bits = ['010', '1', '11', '001', '0', '011', '0', '101', '1'].join('').padEnd(24, '1')
      let length = 0
      for (let i = 0; i < 3; i++) {
        const value = Number.parseInt(bits.slice(i * 8, i * 8 + 8), 2)
        bytes[input + length++] = value
        if (value === 0xff) bytes[input + length++] = 0
      }
      expect(
        numberExport(instance, 'jpeg_progressive_batch')(
          input,
          length,
          1,
          tile.byteOffset,
          128,
          2,
          0,
        ),
      ).toBe(2)
      expect(tile).toEqual(expected)
    },
  )

  it('rebuilds the sparse refinement mask for each spectral band', async () => {
    const instance = await instantiateArtifact(simdDecoderArtifactUrl)
    const memory = memoryExport(instance)
    const input = memory.buffer.byteLength
    memory.grow(1)
    const bytes = new Uint8Array(memory.buffer)
    const ptr = (name: string) => numberExport(instance, `jpeg_decoder_${name}_ptr`)()
    bytes[ptr('horizontal_sampling')] = 1
    bytes[ptr('vertical_sampling')] = 1
    bytes[ptr('ac_counts')] = 1
    bytes[ptr('ac_symbols')] = 0
    bytes[input] = 0b0100_0000 // EOB followed by one correction bit.
    const tile = new Int16Array(memory.buffer, input + 64, 64)
    tile[1] = 4
    tile[63] = 8
    const scan = numberExport(instance, 'jpeg_progressive_scan')
    const batch = numberExport(instance, 'jpeg_progressive_batch')
    expect(scan(1, 32, 1, 0, 1, 0, 0, 8, 0)).toBe(0)
    expect(batch(input, 1, 1, tile.byteOffset, 64, 1, 0)).toBe(1)
    expect([tile[1], tile[63]]).toEqual([5, 8])
    expect(scan(33, 63, 1, 0, 1, 0, 0, 8, 0)).toBe(0)
    expect(batch(input, 1, 1, tile.byteOffset, 64, 1, 0)).toBe(1)
    expect([tile[1], tile[63]]).toEqual([5, 9])
  })

  it.each([artifactUrl, simdDecoderArtifactUrl])(
    'checks discarded minimum coefficients and mask bounds in compact scans',
    async (url) => {
      const instance = await instantiateArtifact(url)
      const memory = memoryExport(instance)
      const input = memory.buffer.byteLength
      memory.grow(1)
      const bytes = new Uint8Array(memory.buffer)
      const ptr = (name: string) => numberExport(instance, `jpeg_decoder_${name}_ptr`)()
      bytes[ptr('horizontal_sampling')] = 1
      bytes[ptr('vertical_sampling')] = 1
      bytes[ptr('ac_counts')] = 1
      bytes[ptr('ac_counts') + 1] = 1
      bytes.set([10, 0], ptr('ac_symbols'))
      const scan = numberExport(instance, 'jpeg_progressive_scan')
      const batch = numberExport(instance, 'jpeg_progressive_batch')
      // Retain only DC, plus four words each for occupancy and the minimum mask.
      const row = input + 64
      bytes.set([0x3f, 0xff, 0], input) // -512 shifted by six bits
      expect(scan(63, 63, 0, 6, 1, 0, 0, 3, 1)).not.toBe(0)
      expect(scan(63, 63, 0, 6, 1, 0, 0, 1, 0)).not.toBe(0)
      expect(scan(63, 63, 0, 6, 1, 0, 0, 1, 1)).toBe(0)
      expect(batch(input, 3, 1, row, 8, 1, 0)).toBeLessThan(0)
      expect(batch(input, 3, 1, row, 9, 1, 0)).toBe(1)
      for (const correction of [0x9f, 0xbf]) {
        bytes[input] = correction
        expect(scan(63, 63, 6, 5, 1, 0, 0, 1, 1)).toBe(0)
        expect(batch(input, 1, 1, row, 9, 1, 0) === 1).toBe(correction === 0x9f)
      }
    },
  )

  it('enforces progressive coefficient limits before loading WASM', async () => {
    const { output } = await encodePixels(jpegCodec, 'rgb8', '444', 0, 97, 65, undefined, true)
    let loads = 0
    const codec = createWasmJpegAcceleratorWithLoader(
      async () => {
        loads += 1
        return instantiate()
      },
      { minimumPixels: 1 },
    ).accelerate(jpegCodec)
    const limits = { ...defaultImageLimits, maxDecodedBytes: 97 * 65 * 4 }
    for (const c of [jpegCodec, codec]) {
      const options = { tolerantDecoding: false, [plannedDecodeScale]: () => 8 as const }
      await expect(
        c.createDecoder?.(new MemorySource(output), limits, options),
      ).rejects.toMatchObject({
        code: 'LIMIT_EXCEEDED',
      })
    }
    expect(loads).toBe(0)
  })

  it('resumes progressive reconstruction at the first missing row after a WASM failure', async () => {
    const { output } = await encodePixels(jpegCodec, 'rgb8', '420', 0, 95, 99, undefined, true)
    const instance = await instantiate()
    const next = numberExport(instance, 'jpeg_decoder_next')
    let emitted = false
    let failed = false
    const codec = createWasmJpegAcceleratorWithLoader(
      async () => ({
        exports: {
          ...instance.exports,
          jpeg_decoder_next() {
            if (emitted) {
              failed = true
              throw new Error('Injected reconstruction failure')
            }
            const status = next()
            emitted = status === 0
            return status
          },
        },
      }),
      { minimumPixels: 1 },
    ).accelerate(jpegCodec)
    for (const scaleDenominator of [1, 2, 4] as const) {
      emitted = false
      failed = false
      const options = { tolerantDecoding: false, [plannedDecodeScale]: () => scaleDenominator }
      const decoder = await codec.createDecoder?.(
        new MemorySource(output),
        defaultImageLimits,
        options,
      )
      if (!decoder) throw new Error('Missing progressive JPEG decoder')
      let expectedY = 0
      const width = Math.ceil(95 / scaleDenominator)
      const height = Math.ceil(99 / scaleDenominator)
      const rgb = new Uint8Array(width * height * 3)
      for await (const block of decoder.decode({ scaleDenominator })) {
        expect(block.y).toBe(expectedY)
        rgb.set(block.data.subarray(0, block.height * block.stride), expectedY * block.stride)
        expectedY += block.height
        block.release?.()
      }
      expect(expectedY).toBe(height)
      expect(failed).toBe(true)
      expect(rgb).toEqual(await decodeInput(jpegCodec, output, { scaleDenominator }))
    }
  })

  it.each(['scalar', 'simd'] as const)(
    'preserves reference errors and tolerant recovery for incomplete progressive scans in %s WASM',
    async (variant) => {
      const original = await readFile(
        new URL(
          '../benchmark/corpus/files/jpeg-reference/generated-progressive.jpg',
          import.meta.url,
        ),
      )
      const codec = createWasmJpegAcceleratorWithLoaders(
        variant === 'simd'
          ? { simdDecoder: () => instantiateArtifact(simdDecoderArtifactUrl) }
          : { decoder: instantiate },
        { minimumPixels: 1 },
      ).accelerate(jpegCodec)
      const sos = original.indexOf(Buffer.from([0xff, 0xda]))
      const invalidProfile = Buffer.concat([
        original.subarray(0, sos),
        Buffer.from([0xff, 0xe2, 0, 16]),
        Buffer.from('ICC_PROFILE\0'),
        Buffer.from([0, 1]),
        original.subarray(sos),
      ])
      for (const selected of [jpegCodec, codec]) {
        await expect(
          decodeInput(selected, invalidProfile, {}, { preserveIcc: true }),
        ).rejects.toThrow('JPEG ICC chunk numbering is invalid')
      }
      const damaged = Uint8Array.from(original)
      damaged[sos + 4] = 0
      const earlyEnd = Uint8Array.from(original.subarray(0, -12))
      earlyEnd.set([0xff, 0xd9], earlyEnd.length - 2)
      for (const input of [damaged, original.subarray(0, -1), earlyEnd]) {
        for (const tolerantDecoding of [false, true]) {
          for (const scaleDenominator of [1, 2, 4, 8] as const) {
            const options = { tolerantDecoding, [plannedDecodeScale]: () => scaleDenominator }
            const outcome = (c: ImageCodec) =>
              decodeInput(c, input, { scaleDenominator }, options).catch((error: unknown) => {
                if (!(error instanceof ImageError)) throw error
                return { code: error.code, message: error.message }
              })
            expect(await outcome(codec)).toEqual(await outcome(jpegCodec))
          }
        }
      }
    },
  )

  it('keeps tolerant restart decoding on the Rust/WASM path with strict opt-out', async () => {
    const { output } = await encodePixels(jpegCodec, 'rgb8', '420', 3, 128, 64)
    let restartMarkers = 0
    let secondMarkerOffset = -1
    for (let offset = 0; offset + 1 < output.byteLength; offset += 1) {
      const marker = output[offset + 1] ?? 0
      if (output[offset] !== 0xff || marker < 0xd0 || marker > 0xd7) continue
      restartMarkers += 1
      if (restartMarkers === 2) {
        secondMarkerOffset = offset
        break
      }
    }
    expect(secondMarkerOffset).toBeGreaterThan(0)

    const wrongSequence = Uint8Array.from(output)
    wrongSequence[secondMarkerOffset + 1] = 0xd7
    const extraBytes = new Uint8Array(output.byteLength + 3)
    extraBytes.set(output.subarray(0, secondMarkerOffset))
    extraBytes.set([0x12, 0x34, 0x56], secondMarkerOffset)
    extraBytes.set(output.subarray(secondMarkerOffset), secondMarkerOffset + 3)
    const prematureEnd = Uint8Array.from(output)
    prematureEnd[secondMarkerOffset + 1] = 0xd9
    let scanOffset = -1
    for (let offset = 0; offset + 3 < output.byteLength; offset += 1) {
      if (output[offset] !== 0xff || output[offset + 1] !== 0xda) continue
      const scanLength = ((output[offset + 2] ?? 0) << 8) | (output[offset + 3] ?? 0)
      scanOffset = offset + 2 + scanLength
      break
    }
    expect(scanOffset).toBeGreaterThan(0)
    const unexpectedOffset =
      output[scanOffset] === 0xff && output[scanOffset + 1] === 0 ? scanOffset + 2 : scanOffset + 1
    const unexpectedMarker = new Uint8Array(output.byteLength + 2)
    unexpectedMarker.set(output.subarray(0, unexpectedOffset))
    unexpectedMarker.set([0xff, 0xd7], unexpectedOffset)
    unexpectedMarker.set(output.subarray(unexpectedOffset), unexpectedOffset + 2)

    const accelerator = createWasmJpegAcceleratorWithLoader(instantiate, { minimumPixels: 1 })
    const accelerated = accelerator.accelerate(jpegCodec)
    for (const corrupted of [wrongSequence, extraBytes, prematureEnd, unexpectedMarker]) {
      let reads = 0
      const source: ImageSource = {
        size: corrupted.byteLength,
        async read(offset, length) {
          reads += 1
          if (reads > 2) throw new Error('TypeScript JPEG fallback was reached')
          return corrupted.subarray(offset, Math.min(offset + length, corrupted.byteLength))
        },
      }
      const decoder = await accelerated.createDecoder?.(source, defaultImageLimits, {
        tolerantDecoding: true,
      })
      if (!decoder) throw new Error('Accelerated JPEG decoder is unavailable')

      const expected = await decodeInput(jpegCodec, corrupted, {}, { tolerantDecoding: true })
      await expect(decoderPixels(decoder)).resolves.toEqual(expected)
      expect(reads).toBe(2)
    }
    await expect(
      decodeInput(accelerated, wrongSequence, {}, { tolerantDecoding: false }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('falls back to TypeScript when an accelerator fails before or during output', async () => {
    const { output } = await encodePixels(jpegCodec, 'rgb8', '420', 0, 128, 64)
    const expected = await decodeInput(jpegCodec, output)
    const unavailable: JpegDecodeAcceleration = {
      async decode() {
        throw new Error('accelerator setup failed')
      },
    }
    await expect(decodeInput(accelerateJpegCodec(jpegCodec, unavailable), output)).resolves.toEqual(
      expected,
    )

    const midstreamFailure: JpegDecodeAcceleration = {
      async decode(request) {
        return {
          async *[Symbol.asyncIterator]() {
            for await (const block of decodeBaselineJpeg(
              request.jpeg,
              request.region,
              request.scaleDenominator,
              undefined,
              request.tolerantDecoding,
            )) {
              yield block
              throw new Error('accelerator failed after yielding rows')
            }
          },
        }
      },
    }
    await expect(
      decodeInput(accelerateJpegCodec(jpegCodec, midstreamFailure), output),
    ).resolves.toEqual(expected)
  })

  it('falls back under concurrent use and releases the WASM lease after failure', async () => {
    const accelerator = createWasmJpegAcceleratorWithLoader(instantiate, { minimumPixels: 1 })
    const accelerated = accelerator.accelerate(jpegCodec)
    const expected = await decode(jpegCodec)
    const concurrent = await Promise.all([decode(accelerated), decode(accelerated)])
    expect(concurrent).toEqual([expected, expected])

    const corrupt = Uint8Array.from(await readFile(fixtureUrl))
    let mutated = false
    for (let offset = 0; offset + 1 < corrupt.byteLength; offset += 1) {
      if (corrupt[offset] === 0xff && corrupt[offset + 1] === 0) {
        corrupt[offset + 1] = 0xe0
        mutated = true
        break
      }
    }
    expect(mutated).toBe(true)
    await expect(decodeInput(accelerated, corrupt)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    await expect(decode(accelerated)).resolves.toEqual(expected)
  })

  it.each([
    ['scalar', artifactUrl],
    ['simd', simdDecoderArtifactUrl],
  ] as const)('finishes reduced IDCT in the %s module with exact pixels', async (variant, url) => {
    const inputs = [
      await readFile(fixtureUrl),
      await readFile(new URL('generated-yuv440.jpg', fixtureUrl)),
      await readFile(new URL('generated-yuv411.jpg', fixtureUrl)),
      (await encodePixels(jpegCodec, 'rgb8', '422', 3)).output,
    ]
    for (const scaleDenominator of [2, 4] as const) {
      for (const input of inputs) {
        const instance = await instantiateArtifact(url)
        const loader = async (): Promise<WebAssembly.Instance> => instance
        const codec = createWasmJpegAcceleratorWithLoaders(
          variant === 'scalar' ? { decoder: loader } : { simdDecoder: loader },
          { minimumPixels: 1 },
        ).accelerate(jpegCodec)
        const request = { scaleDenominator }
        expect(await decodeInput(codec, input, request)).toEqual(
          await decodeInput(jpegCodec, input, request),
        )
        expect(numberExport(instance, 'jpeg_decoder_next')()).toBe(1)
      }
    }
  })

  it('resumes short DC and AC decoding after long prefixes and stuffed bytes', async () => {
    const segment = (marker: number, payload: readonly number[]): number[] => [
      0xff,
      marker,
      (payload.length + 2) >> 8,
      (payload.length + 2) & 255,
      ...payload,
    ]
    // DC categories 0, 4, 8 and 6 have code lengths 1, 2, 3 and 9.
    // The AC table has EOB, a 16-zero run and a one-bit coefficient.
    const dcLengths = [1, 1, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]
    const acLengths = [1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
    const dc = ['0', '101000', '11011111111', '111000000011111', '100111', '11000000000']
    const ac = ['0', '100', '11010', '1011010']
    let bits = ''
    for (let block = 0; block < 24 * 3; block++) {
      bits += dc[block % dc.length]
      bits += ac[block % ac.length]
    }
    bits = bits.padEnd(Math.ceil(bits.length / 8) * 8, '1')
    const entropy: number[] = []
    for (let i = 0; i < bits.length; i += 8) {
      const value = Number.parseInt(bits.slice(i, i + 8), 2)
      entropy.push(value)
      if (value === 0xff) entropy.push(0)
    }
    expect(entropy).toContain(0xff)
    const input = Uint8Array.from([
      0xff,
      0xd8,
      ...segment(0xdb, [0, ...new Uint8Array(64).fill(1)]),
      ...segment(0xc0, [8, 0, 8, 0, 192, 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0]),
      ...segment(0xc4, [0, ...dcLengths, 0, 4, 8, 6, 0x10, ...acLengths, 0, 0xf0, 1]),
      ...segment(0xda, [3, 1, 0, 2, 0, 3, 0, 0, 63, 0]),
      ...entropy,
      0xff,
      0xd9,
    ])
    const expected = await decodeInput(jpegCodec, input)
    for (const [key, url] of [
      ['decoder', artifactUrl],
      ['simdDecoder', simdDecoderArtifactUrl],
    ] as const) {
      const instance = await instantiateArtifact(url)
      const codec = createWasmJpegAcceleratorWithLoaders(
        { [key]: async () => instance },
        { minimumPixels: 1 },
      ).accelerate(jpegCodec)
      expect(await decodeInput(codec, input)).toEqual(expected)
      expect(numberExport(instance, 'jpeg_decoder_next')()).toBe(1)
    }
  })

  it('reads dense signed AC amplitudes across word refills and restart markers', async () => {
    const { Writer, codes, writeJpegPreamble, writeJpegEntropyTables, writeScanHeader } =
      jpegCoefficientWriter()
    const writer = new Writer()
    writeJpegPreamble(writer, undefined, false)
    writer.word(0xffdb)
    writer.word(67)
    writer.byte(0)
    writer.bytes(new Uint8Array(64).fill(1))
    writer.word(0xffc0)
    writer.word(17)
    writer.bytes(Uint8Array.of(8, 0, 8, 0, 96, 3, 1, 17, 0, 2, 17, 0, 3, 17, 0))
    writeJpegEntropyTables(writer, false, false, 3)
    const channels = [
      { id: 1, table: 0 },
      { id: 2, table: 1 },
      { id: 3, table: 1 },
    ] as const
    writeScanHeader(writer, channels, 0, 63, 0, 0)
    for (let mcu = 0; mcu < 12; mcu++) {
      if (mcu > 0 && mcu % 3 === 0) {
        writer.flushBits()
        writer.word(0xffd0 + mcu / 3 - 1)
      }
      for (const channel of channels) {
        const { dc, ac } = codes[channel.table]
        writer.code(dc, 0)
        // Alternate dense blocks and early EOB. Cycle the amplitude widths
        // so positive and negative extremes span different bit alignments.
        const end = (mcu + channel.id) % 2 === 0 ? 63 : 24
        for (let k = 1; k <= end; ) {
          // A zero run with a large amplitude also exercises long AC codes.
          const run = k % 11 === 0 && k + 4 <= end ? 4 : 0
          const width = 1 + ((k + mcu) % 7)
          writer.code(ac, (run << 4) | width)
          writer.bits((k + channel.id) % 2 === 0 ? (1 << width) - 1 : 0, width)
          k += run + 1
        }
        if (end < 63) writer.code(ac, 0)
      }
    }
    writer.flushBits()
    writer.word(0xffd9)
    const input = writer.take()
    for (const [key, url] of [
      ['decoder', artifactUrl],
      ['simdDecoder', simdDecoderArtifactUrl],
    ] as const) {
      const instance = await instantiateArtifact(url)
      const codec = createWasmJpegAcceleratorWithLoaders(
        { [key]: async () => instance },
        { minimumPixels: 1 },
      ).accelerate(jpegCodec)
      for (const scaleDenominator of [1, 2, 4, 1] as const) {
        const request = { scaleDenominator }
        expect(await decodeInput(codec, input, request)).toEqual(
          await decodeInput(jpegCodec, input, request),
        )
        expect(numberExport(instance, 'jpeg_decoder_output_stride')()).toBe(
          (96 / scaleDenominator) * 3,
        )
        expect(numberExport(instance, 'jpeg_decoder_next')()).toBe(1)
      }
    }
  })

  it('replaces short AC entries when an instance switches Huffman tables', async () => {
    const segment = (marker: number, values: readonly number[]): number[] => [
      255,
      marker,
      (values.length + 2) >> 8,
      (values.length + 2) & 255,
      ...values,
    ]
    const fixture = (long: boolean, extraNineBitCodes = 0): Uint8Array => {
      const counts = new Array<number>(16).fill(0)
      counts[0] = 1
      counts[long ? 8 : 1] = 1 + extraNineBitCodes
      counts[long ? 9 : 2] = 1
      const one = 256 + extraNineBitCodes
      const ac = long
        ? {
            one: one.toString(2),
            run: ((one + 1) * 2).toString(2),
            end: '0',
            symbols: [
              0,
              ...Array.from({ length: extraNineBitCodes }, (_, run) => (run << 4) | 2),
              1,
              240,
            ],
          }
        : { one: '0', run: '10', end: '110', symbols: [1, 240, 0] }
      let bits = ''
      for (let block = 0; block < 48; block++) {
        bits += '0'
        if (block % 3 === 1) bits += ac.run
        if (block % 3 !== 0) bits += ac.one + (block % 2 === 0 ? '0' : '1')
        bits += ac.end
      }
      bits = bits.padEnd(Math.ceil(bits.length / 8) * 8, '1')
      const bytes: number[] = []
      for (let index = 0; index < bits.length; index += 8) {
        const byte = Number.parseInt(bits.slice(index, index + 8), 2)
        bytes.push(byte)
        if (byte === 255) bytes.push(0)
      }
      return Uint8Array.from([
        255,
        216,
        ...segment(219, [0, ...new Uint8Array(64).fill(8)]),
        ...segment(192, [8, 0, 8, 0, 128, 3, 1, 17, 0, 2, 17, 0, 3, 17, 0]),
        ...segment(196, [0, 1, ...new Uint8Array(15), 0, 16, ...counts, ...ac.symbols]),
        ...segment(218, [3, 1, 0, 2, 0, 3, 0, 0, 63, 0]),
        ...bytes,
        255,
        217,
      ])
    }
    const short = fixture(false)
    const long = fixture(true)
    // Sixteen unused nine-bit codes put the next symbol just beyond the
    // secondary lookup. Reuse the instance across both forms of the table.
    const outside = fixture(true, 16)
    const expected = await decodeInput(jpegCodec, short)
    expect(await decodeInput(jpegCodec, long)).toEqual(expected)
    expect(await decodeInput(jpegCodec, outside)).toEqual(expected)
    for (const [key, url] of [
      ['decoder', artifactUrl],
      ['simdDecoder', simdDecoderArtifactUrl],
    ] as const) {
      const instance = await instantiateArtifact(url)
      const codec = createWasmJpegAcceleratorWithLoaders(
        { [key]: async () => instance },
        { minimumPixels: 1 },
      ).accelerate(jpegCodec)
      for (const input of [short, long, outside, long, short]) {
        expect(await decodeInput(codec, input)).toEqual(expected)
        expect(numberExport(instance, 'jpeg_decoder_next')()).toBe(1)
      }
    }
  })

  it.each([4, 8])('preserves half-byte rounding at IDCT size %i', async (size) => {
    const instance = await instantiateArtifact(simdDecoderArtifactUrl)
    const call = (name: string, ...args: number[]) =>
      numberExport(instance, `jpeg_decoder_${name}`)(...args)
    const memory = memoryExport(instance)
    const input = memory.buffer.byteLength
    memory.grow(1)
    const coefficientBytes = 3 * 64 * Int16Array.BYTES_PER_ELEMENT
    const planes = input + coefficientBytes
    const planeBytes = 2 * 3 * size * (size + 2)
    const output = planes + planeBytes
    const outputBytes = size * size * 3
    new Uint8Array(memory.buffer, call('vertical_sampling_ptr'), 3).fill(1)
    new Uint8Array(memory.buffer, call('horizontal_sampling_ptr'), 3).fill(1)
    new Int32Array(memory.buffer, call('quantization_ptr'), 3 * 64).fill(1)
    const coefficients = new Int16Array(memory.buffer, input, 3 * 64)
    coefficients[0] = -1019
    const frequency = size / 2
    coefficients[frequency * 8 + frequency] = -1023
    expect(
      call(
        'start',
        input,
        coefficientBytes,
        planes,
        0,
        planes,
        planeBytes,
        output,
        outputBytes,
        0,
        size,
        size,
        1,
        1,
        1,
        1,
        0,
        0,
        size,
        1,
      ),
    ).toBe(0)
    expect(call('next')).toBe(2)
    expect(call('refill', coefficientBytes, 0)).toBe(0)
    expect(call('next')).toBe(0)
    // Binary32 gives identical half ties where the reference rounds to both
    // 128 and 129. For example, the 4x4 value at (1, 3) is 128.49999999999994.
    const luma =
      size === 4
        ? [0, 129, 129, 0, 129, 0, 0, 128, 129, 0, 0, 129, 0, 128, 129, 0]
        : [
            [0, 129, 129, 0, 0, 128, 128, 0],
            [129, 0, 0, 128, 129, 0, 0, 128],
            [129, 0, 0, 129, 129, 0, 0, 128],
            [0, 128, 129, 0, 0, 128, 128, 0],
            [0, 129, 129, 0, 0, 128, 128, 0],
            [128, 0, 0, 128, 128, 0, 0, 128],
            [128, 0, 0, 128, 128, 0, 0, 128],
            [0, 128, 128, 0, 0, 128, 128, 0],
          ].flat()
    expect([...new Uint8Array(memory.buffer, output, outputBytes)]).toEqual(
      luma.flatMap((y) => [y, y, y]),
    )
    expect(call('next')).toBe(1)
  })

  it.each(['420', '422'] as const)(
    'matches %s chroma interpolation at SIMD group boundaries',
    async (sampling) => {
      const instance = await instantiateArtifact(simdDecoderArtifactUrl)
      const codec = createWasmJpegAcceleratorWithLoaders(
        { simdDecoder: async () => instance },
        { minimumPixels: 1 },
      ).accelerate(jpegCodec)
      for (const width of [16, 17, 18, 32, 33, 34, 65, 66]) {
        const { output } = await encodePixels(jpegCodec, 'rgb8', sampling, 3, width, 19)
        for (const scaleDenominator of [1, 2, 4] as const) {
          const request = { scaleDenominator }
          expect(await decodeInput(codec, output, request)).toEqual(
            await decodeInput(jpegCodec, output, request),
          )
          expect(numberExport(instance, 'jpeg_decoder_next')()).toBe(1)
        }
      }
    },
  )

  it.each([1, 2] as const)(
    'keeps predictors across discarded 4:4:4 crop blocks at 1/%i scale',
    async (scaleDenominator) => {
      // No restart markers: the selected blocks depend on the earlier DC differences.
      const { output } = await encodePixels(jpegCodec, 'rgb8', '444', 0, 191, 125)
      const request = { x: 37, y: 23, width: 35, height: 17, scaleDenominator }
      const expected = await decodeInput(jpegCodec, output, request)
      for (const [key, url] of [
        ['decoder', artifactUrl],
        ['simdDecoder', simdDecoderArtifactUrl],
      ] as const) {
        const instance = await instantiateArtifact(url)
        const codec = createWasmJpegAcceleratorWithLoaders(
          { [key]: async () => instance },
          { minimumPixels: 1 },
        ).accelerate(jpegCodec)
        expect(await decodeInput(codec, output, request)).toEqual(expected)
        expect(
          numberExport(instance, 'jpeg_decoder_output_y')() +
            numberExport(instance, 'jpeg_decoder_output_height')(),
        ).toBe(request.height)
      }
    },
  )

  it('matches RGB ICC crop pixels and reads across restart rows and partial MCU edges', async () => {
    const width = 1537
    const { output: input } = await encodePixels(
      jpegCodec,
      'rgb8',
      '444',
      Math.ceil(width / 8),
      width,
      799,
      channelSwappingRgbProfile(),
    )
    const instance = await instantiateArtifact(simdDecoderArtifactUrl)
    const codec = createWasmJpegAcceleratorWithLoaders(
      { simdDecoder: async () => instance },
      { minimumPixels: 1 },
    ).accelerate(jpegCodec)
    for (const request of [
      { x: 333, y: 301, width: 121, height: 67, scaleDenominator: 1 },
      { x: 1514, y: 787, width: 23, height: 12, scaleDenominator: 1 },
      { x: 333, y: 301, width: 121, height: 19, scaleDenominator: 2 },
      { x: 365, y: 185, width: 20, height: 15, scaleDenominator: 4 },
      { x: 0, y: 0, width: 1, height: 1, scaleDenominator: 4 },
    ] as const) {
      const observed = async (selected: ImageCodec) => {
        const reads: [number, number][] = []
        const source: ImageSource = {
          size: input.byteLength,
          async read(offset, length) {
            reads.push([offset, length])
            return input.subarray(offset, offset + length)
          },
        }
        const decoder = await selected.createDecoder?.(source, defaultImageLimits)
        if (!decoder) throw new Error('Missing JPEG decoder')
        return { pixels: await decoderPixels(decoder, request), reads }
      }
      expect(await observed(codec)).toEqual(await observed(jpegCodec))
      expect(numberExport(instance, 'jpeg_decoder_next')()).toBe(1)
      expect(
        numberExport(instance, 'jpeg_decoder_output_y')() +
          numberExport(instance, 'jpeg_decoder_output_height')(),
      ).toBe(request.height)
    }
  })

  it('keeps the EOI prefix when the marker spans two input windows', async () => {
    const input = await readFile(fixtureUrl)
    const jpeg = await parseBaselineJpegSource(new MemorySource(input))
    if (!jpeg) throw new Error('Missing baseline JPEG fixture')
    const eoi = jpeg.scanOffset + 128 * 1024 - 1
    const padded = new Uint8Array(eoi + 2)
    padded.set(input.subarray(0, -2))
    padded.set([0xff, 0xd9], eoi)
    const instance = await instantiate()
    const codec = createWasmJpegAcceleratorWithLoader(async () => instance, {
      minimumPixels: 1,
    }).accelerate(jpegCodec)
    expect(await decodeInput(codec, padded)).toEqual(await decodeInput(jpegCodec, padded))
    expect(numberExport(instance, 'jpeg_decoder_next')()).toBe(1)
  })

  it('decodes a multi-window scan with bounded reads and resumes after a failed refill', async () => {
    const { output: input } = await encodePixels(jpegCodec, 'rgb8', '444', 0, 1001, 799)
    const request = { scaleDenominator: 4 } as const
    const expected = await decodeInput(jpegCodec, input, request)
    for (const interrupt of [false, true]) {
      const instance = await instantiate()
      let windowReads = 0
      let interrupted = false
      const source: ImageSource = {
        size: input.length,
        async read(offset, length) {
          expect(length).toBeLessThanOrEqual(128 * 1024)
          if (length > 65_536) {
            windowReads += 1
            if (interrupt && windowReads === 3) {
              interrupted = true
              throw new Error('Injected refill failure')
            }
          }
          return input.subarray(offset, offset + length)
        },
      }
      const codec = createWasmJpegAcceleratorWithLoader(async () => instance, {
        minimumPixels: 1,
      }).accelerate(jpegCodec)
      const decoder = await codec.createDecoder?.(source, defaultImageLimits)
      if (!decoder) throw new Error('Missing JPEG decoder')
      const actual = await decoderPixels(decoder, request)
      expect(Buffer.compare(actual, expected)).toBe(0)
      expect(windowReads).toBeGreaterThan(2)
      expect(interrupted).toBe(interrupt)
      expect(memoryExport(instance).buffer.byteLength).toBeLessThan(1024 * 1024)
      if (!interrupt) expect(numberExport(instance, 'jpeg_decoder_next')()).toBe(1)
    }
  })

  it('keeps small full-size and reduced decodes below the WASM threshold', async () => {
    let loads = 0
    const accelerator = createWasmJpegAcceleratorWithLoader(async () => {
      loads += 1
      return instantiate()
    })
    const accelerated = accelerator.accelerate(jpegCodec)

    await expect(decode(accelerated)).resolves.toEqual(await decode(jpegCodec))
    await expect(decode(accelerated, { scaleDenominator: 2 })).resolves.toEqual(
      await decode(jpegCodec, { scaleDenominator: 2 }),
    )
    expect(loads).toBe(0)
  })

  it('uses WASM for progressive JPEG and skips unsupported baseline crops and RGB JPEG', async () => {
    let loads = 0
    const accelerator = createWasmJpegAcceleratorWithLoader(
      async () => {
        loads += 1
        return instantiate()
      },
      { minimumPixels: 1 },
    )
    const accelerated = accelerator.accelerate(jpegCodec)
    const progressiveUrl = new URL(
      '../benchmark/corpus/files/jpeg-reference/generated-progressive.jpg',
      import.meta.url,
    )
    const rgbUrl = new URL(
      '../benchmark/corpus/files/jpeg-reference/generated-adobe-rgb.jpg',
      import.meta.url,
    )

    await expect(decode(accelerated, { x: 3, y: 2, width: 29, height: 17 })).resolves.toEqual(
      await decode(jpegCodec, { x: 3, y: 2, width: 29, height: 17 }),
    )
    await expect(decodeFile(accelerated, rgbUrl)).resolves.toEqual(
      await decodeFile(jpegCodec, rgbUrl),
    )
    expect(loads).toBe(0)
    await expect(decodeFile(accelerated, progressiveUrl)).resolves.toEqual(
      await decodeFile(jpegCodec, progressiveUrl),
    )
    expect(loads).toBe(1)
  })

  it('falls back to the TypeScript codec when the optional module cannot load', async () => {
    let loads = 0
    const accelerator = createWasmJpegAcceleratorWithLoader(
      async () => {
        loads += 1
        throw new Error('simulated unavailable WASM module')
      },
      { minimumPixels: 1 },
    )
    const accelerated = accelerator.accelerate(jpegCodec)

    await expect(decode(accelerated)).resolves.toEqual(await decode(jpegCodec))
    await expect(decode(accelerated)).resolves.toEqual(await decode(jpegCodec))
    expect(loads).toBe(1)
  })

  it('falls back when a loaded module does not implement the JPEG ABI', async () => {
    const emptyModule = new WebAssembly.Module(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0))
    const accelerator = createWasmJpegAcceleratorWithLoader(
      async () => new WebAssembly.Instance(emptyModule),
      { minimumPixels: 1 },
    )

    await expect(decode(accelerator.accelerate(jpegCodec))).resolves.toEqual(
      await decode(jpegCodec),
    )
  })

  it.each([
    ['scalar', scalarEncoderArtifactUrl] as const,
    ['simd', simdEncoderArtifactUrl] as const,
  ])('encodes provider-neutral baseline vectors with the %s artifact', async (kind, url) => {
    let loads = 0
    const loader = async (): Promise<WebAssembly.Instance> => {
      loads += 1
      return instantiateArtifact(url)
    }
    const accelerator = createWasmJpegAcceleratorWithLoaders(
      kind === 'simd' ? { simdEncoder: loader } : { encoder: loader },
      { minimumEncodePixels: 1 },
    )
    const codec = accelerator.accelerate(jpegCodec)
    for (const [format, sampling] of [
      ['gray8', '444'],
      ['rgb8', '420'],
      ['rgb8', '422'],
      ['rgba8', '444'],
    ] as const) {
      const { input, output } = await encodePixels(codec, format, sampling, 3)
      const reference = await encodePixels(jpegCodec, format, sampling, 3)
      expect(output).toEqual(reference.output)
      expect(output[0]).toBe(0xff)
      expect(output[1]).toBe(0xd8)
      expect(output.at(-2)).toBe(0xff)
      expect(output.at(-1)).toBe(0xd9)
      const metadata = await jpegCodec.metadata(new MemorySource(output), defaultImageLimits)
      expect(metadata).toMatchObject({
        chromaSubsampling: format === 'gray8' ? '400' : sampling,
        height: 27,
        width: 35,
      })
      expect(await decodedPsnr(output, input, format)).toBeGreaterThan(sampling === '420' ? 20 : 22)
      let hasRestartMarker = false
      for (let index = 0; index + 1 < output.byteLength; index += 1) {
        const marker = output[index + 1] ?? 0
        if (output[index] === 0xff && marker >= 0xd0 && marker <= 0xd7) {
          hasRestartMarker = true
          break
        }
      }
      expect(hasRestartMarker).toBe(true)
    }
    expect(loads).toBe(1)
  })

  it.each([
    ['scalar', scalarEncoderArtifactUrl] as const,
    ['simd', simdEncoderArtifactUrl] as const,
  ])(
    'preserves graphic tables, blank margins and restart markers in %s JPEG',
    async (kind, url) => {
      let loads = 0
      const loader = () => {
        loads++
        return instantiateArtifact(url)
      }
      const accelerated = createWasmJpegAcceleratorWithLoaders(
        kind === 'simd' ? { simdEncoder: loader } : { encoder: loader },
        { minimumEncodePixels: 1 },
      ).accelerate(jpegCodec)
      const width = 161
      const height = 139
      const pixels = new Uint8Array(width * height * 4)
      const stride = width * 4
      const encode = async (codec: ImageCodec, rows: number) => {
        const sink = new Uint8ArraySink()
        const writer = await codec.createEncoder?.(sink, {
          width,
          height,
          pixelFormat: 'rgba8',
          options: { quality: 80, restartInterval: 7, chromaSubsampling: '420' },
        })
        if (!writer) throw new Error('Missing JPEG encoder')
        for (let y = 0; y < height; y += rows) {
          await writer.write({
            x: 0,
            y,
            width,
            height: Math.min(rows, height - y),
            format: 'rgba8',
            stride,
            data: pixels.subarray(y * stride, (y + rows) * stride),
          })
        }
        await writer.finish()
        return sink.toUint8Array()
      }
      // Aligned black and white blocks have the same DC values with both DCTs.
      // Include the two sides of the 128-row lookahead and a wholly blank image.
      for (const top of [0, 48, 112, 128, height]) {
        pixels.fill(0)
        for (let y = top; y < height; y++) {
          for (let x = 32; x < 128; x++) pixels[y * stride + 4 * x + 3] = 255
        }
        const reference = await encode(jpegCodec, height)
        expect(await encode(accelerated, 13)).toEqual(reference)
        expect(await encode(accelerated, height)).toEqual(reference)
      }
      expect(loads).toBe(1)
    },
  )

  it('declines optimized JPEG before loading either encoder', async () => {
    let loads = 0
    const loader = async () => {
      loads += 1
      return instantiateArtifact(scalarEncoderArtifactUrl)
    }
    const codec = createWasmJpegAcceleratorWithLoaders(
      { encoder: loader, simdEncoder: loader },
      { minimumEncodePixels: 1 },
    ).accelerate(jpegCodec)
    const encode = (target: ImageCodec) =>
      encodePixels(target, 'rgb8', '444', 2, 35, 27, undefined, false, true)
    expect((await encode(codec)).output).toEqual((await encode(jpegCodec)).output)
    expect(loads).toBe(0)
  })

  it('encodes padded, recycled input blocks across MCU boundaries', async () => {
    const width = 35
    const height = 27
    const { input, output } = await encodePixels(jpegCodec, 'rgba8', '420', 2, width, height)
    const instance = await instantiateArtifact(scalarEncoderArtifactUrl)
    const codec = createWasmJpegAcceleratorWithLoaders(
      { encoder: async () => instance },
      { minimumEncodePixels: 1 },
    ).accelerate(jpegCodec)
    const sink = new Uint8ArraySink()
    const encoder = await codec.createEncoder?.(sink, {
      width,
      height,
      pixelFormat: 'rgba8',
      options: { quality: 86, chromaSubsampling: '420', restartInterval: 2 },
    })
    if (!encoder) throw new Error('Missing JPEG encoder')
    const rowBytes = width * 4
    const stride = rowBytes + 7
    let y = 0
    for (const rows of [1, 14, 5, 7]) {
      const data = new Uint8Array(rows * stride).fill(255)
      for (let row = 0; row < rows; row++) {
        const offset = (y + row) * rowBytes
        data.set(input.subarray(offset, offset + rowBytes), row * stride)
      }
      await encoder.write({ data, x: 0, y, width, height: rows, format: 'rgba8', stride })
      data.fill(0)
      y += rows
    }
    await encoder.finish()
    expect(sink.toUint8Array()).toEqual(output)
    expect(numberExport(instance, 'jpeg_encoder_output_length')()).toBeGreaterThan(0)
  })

  it('encodes isolated AC coefficients at every spectral position across restart markers', async () => {
    const width = 64
    const pixels = new Uint8Array(width * width)
    // Each 8x8 block contains its own cosine frequency. The first is constant.
    for (let y = 0; y < width; y++) {
      for (let x = 0; x < width; x++) {
        const u = x >> 3
        const v = y >> 3
        const horizontal = Math.cos(((2 * (x % 8) + 1) * u * Math.PI) / 16)
        const vertical = Math.cos(((2 * (y % 8) + 1) * v * Math.PI) / 16)
        const amplitude = (u + v) % 2 === 0 ? 80 : -80
        pixels[y * width + x] = Math.round(128 + amplitude * horizontal * vertical)
      }
    }
    const encode = async (codec: ImageCodec): Promise<Uint8Array> => {
      const sink = new Uint8ArraySink()
      const encoder = await codec.createEncoder?.(sink, {
        width,
        height: width,
        pixelFormat: 'gray8',
        options: { quality: 70, restartInterval: 3 },
      })
      if (!encoder) throw new Error('Missing grayscale JPEG encoder')
      await encoder.write({
        data: pixels,
        format: 'gray8',
        x: 0,
        y: 0,
        width,
        height: width,
        stride: width,
      })
      await encoder.finish()
      return sink.toUint8Array()
    }
    const expected = await encode(jpegCodec)
    const jpeg = await parseJpegCoefficientImage(
      new MemorySource(expected),
      defaultImageLimits,
      16_384,
    )
    const component = jpeg?.components[0]
    if (!component) throw new Error('Missing grayscale coefficient plane')
    for (let frequency = 0; frequency < 64; frequency++) {
      const start = frequency * 64
      expect(component.coefficients[start + frequency]).not.toBe(0)
      expect(
        component.coefficients.subarray(start + 1, start + 64).filter((value) => value !== 0),
      ).toHaveLength(frequency === 0 ? 0 : 1)
    }
    for (const [key, url] of [
      ['encoder', scalarEncoderArtifactUrl],
      ['simdEncoder', simdEncoderArtifactUrl],
    ] as const) {
      const instance = await instantiateArtifact(url)
      const codec = createWasmJpegAcceleratorWithLoaders(
        { [key]: async () => instance },
        { minimumEncodePixels: 1 },
      ).accelerate(jpegCodec)
      expect(await encode(codec)).toEqual(expected)
      expect(numberExport(instance, 'jpeg_encoder_output_length')()).toBeGreaterThan(0)
    }
  })

  it.each([
    // The DC product rounds to +/-0.5 in binary32 for all three divisors.
    // In binary64 its magnitude falls below, exactly on, or above that tie.
    [32, 100, 0, 0],
    [50, 64, 1, 0],
    [90, 12, 1, -1],
  ] as const)(
    'quantizes signed near-half DC values at quality %i',
    async (quality, sum, pos, neg) => {
      const instance = await instantiateArtifact(simdEncoderArtifactUrl)
      const codec = createWasmJpegAcceleratorWithLoaders(
        { simdEncoder: async () => instance },
        { minimumEncodePixels: 1 },
      ).accelerate(jpegCodec)
      const sink = new Uint8ArraySink()
      const encoder = await codec.createEncoder?.(sink, {
        width: 16,
        height: 8,
        pixelFormat: 'gray8',
        options: { quality },
      })
      if (!encoder) throw new Error('Missing JPEG encoder')
      const data = new Uint8Array(16 * 8).fill(128)
      data[0] = 128 + sum
      data[8] = 128 - sum
      await encoder.write({ data, x: 0, y: 0, width: 16, height: 8, stride: 16, format: 'gray8' })
      await encoder.finish()
      expect(numberExport(instance, 'jpeg_encoder_output_length')()).toBeGreaterThan(0)
      const jpeg = await parseJpegCoefficientImage(
        new MemorySource(sink.toUint8Array()),
        defaultImageLimits,
        4096,
      )
      expect(jpeg?.components[0]?.coefficients[0]).toBe(pos)
      expect(jpeg?.components[0]?.coefficients[64]).toBe(neg)
    },
  )

  it('matches JavaScript rounding immediately below a positive half-integer', async () => {
    const red = Uint8Array.of(
      55,
      52,
      52,
      55,
      55,
      52,
      53,
      57,
      52,
      56,
      56,
      53,
      53,
      56,
      57,
      53,
      52,
      56,
      56,
      53,
      53,
      56,
      56,
      53,
      55,
      51,
      51,
      54,
      55,
      52,
      52,
      56,
      56,
      52,
      50,
      53,
      55,
      53,
      53,
      57,
      54,
      56,
      54,
      51,
      53,
      58,
      59,
      56,
      53,
      55,
      54,
      52,
      55,
      60,
      60,
      56,
      54,
      50,
      50,
      56,
      60,
      57,
      56,
      58,
    )
    const input = new Uint8Array(8 * 8 * 3)
    for (let pixel = 0; pixel < red.byteLength; pixel += 1) {
      const value = red[pixel] ?? 0
      input[pixel * 3] = value
      input[pixel * 3 + 1] = value + 50
      input[pixel * 3 + 2] = value + 29
    }
    const encode = async (codec: ImageCodec): Promise<Uint8Array> => {
      const sink = new Uint8ArraySink()
      const encoder = await codec.createEncoder?.(sink, {
        height: 8,
        options: { chromaSubsampling: '444', quality: 80 },
        pixelFormat: 'rgb8',
        width: 8,
      })
      if (!encoder) throw new Error('JPEG encoder is unavailable')
      await encoder.write({
        data: input,
        format: 'rgb8',
        height: 8,
        stride: 24,
        width: 8,
        x: 0,
        y: 0,
      })
      await encoder.finish()
      return sink.toUint8Array()
    }
    const accelerated = createWasmJpegAcceleratorWithLoaders(
      { encoder: () => instantiateArtifact(scalarEncoderArtifactUrl) },
      { minimumEncodePixels: 1 },
    ).accelerate(jpegCodec)

    await expect(encode(accelerated)).resolves.toEqual(await encode(jpegCodec))
  })

  it('selects the measured default decoder threshold at 256x256', async () => {
    const vector = await encodePixels(jpegCodec, 'rgb8', '420', 0, 256, 256)
    let loads = 0
    const accelerator = createWasmJpegAcceleratorWithLoaders({
      decoder: async () => {
        loads += 1
        return instantiate()
      },
    }).accelerate(jpegCodec)
    await expect(decodeInput(accelerator, vector.output)).resolves.toEqual(
      await decodeInput(jpegCodec, vector.output),
    )
    expect(loads).toBe(1)
  })

  it('uses the public Node entry for baseline encoding and falls back before loading unsupported modes', async () => {
    const accelerated = createWasmJpegAccelerator({ minimumEncodePixels: 1 }).accelerate(jpegCodec)
    const acceleratedOutput = await encodePixels(accelerated, 'rgb8', '420', 0)
    expect(
      await decodedPsnr(acceleratedOutput.output, acceleratedOutput.input, 'rgb8'),
    ).toBeGreaterThan(20)

    let loads = 0
    const fallback = createWasmJpegAcceleratorWithLoaders(
      {
        encoder: async () => {
          loads += 1
          return instantiateArtifact(scalarEncoderArtifactUrl)
        },
      },
      { minimumEncodePixels: 1 },
    ).accelerate(jpegCodec)
    const sink = new Uint8ArraySink()
    const encoder = await fallback.createEncoder?.(sink, {
      width: 8,
      height: 8,
      pixelFormat: 'rgb8',
      options: { progressive: true, quality: 80 },
    })
    if (!encoder) throw new Error('JPEG fallback encoder is unavailable')
    await encoder.write({
      data: new Uint8Array(8 * 8 * 3),
      format: 'rgb8',
      height: 8,
      stride: 24,
      width: 8,
      x: 0,
      y: 0,
    })
    await encoder.finish()
    expect(loads).toBe(0)
    expect(
      (await jpegCodec.metadata(new MemorySource(sink.toUint8Array()), defaultImageLimits)).width,
    ).toBe(8)
  })

  it('rejects invalid selection thresholds before registration', () => {
    expect(() => createWasmJpegAcceleratorWithLoader(instantiate, { minimumPixels: 0 })).toThrow(
      'JPEG WASM minimumPixels must be a positive integer',
    )
    expect(() =>
      createWasmJpegAcceleratorWithLoader(instantiate, { maximumInputBytes: 0 }),
    ).toThrow('JPEG WASM maximumInputBytes must be a positive integer')
    expect(() =>
      createWasmJpegAcceleratorWithLoaders(
        { encoder: () => instantiateArtifact(scalarEncoderArtifactUrl) },
        { minimumEncodePixels: 0 },
      ),
    ).toThrow('JPEG WASM minimumEncodePixels must be a positive integer')
  })
})

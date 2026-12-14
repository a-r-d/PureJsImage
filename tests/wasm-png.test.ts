import { readFile } from 'node:fs/promises'
import { deflateSync, crc32 as nodeCrc32 } from 'node:zlib'

import { PNG } from 'pngjs'
import { describe, expect, it } from 'vitest'

import {
  createWasmPngAccelerator,
  type WasmPngAcceleratorOptions,
  wasmPngAccelerator,
} from '../src/accelerator-entries/wasm-png-node.ts'
import {
  createWasmPngAcceleratorWithLoader,
  createWasmPngAcceleratorWithLoaders,
} from '../src/accelerators/wasm/png.ts'
import type { DecodeRequest, ImageCodec, ImageDecoder, ImageEncoder } from '../src/codec.ts'
import { createPngCodec, pngCodec } from '../src/codec-entries/png.ts'
import { crc32 } from '../src/codecs/crc32.ts'
import { acceleratePngCodec, type PngDecodeAcceleration } from '../src/codecs/png.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { createNodeImageLibrary } from '../src/node-image.ts'
import { nodePlatform } from '../src/node-platform.ts'
import { nodeRuntime } from '../src/node-runtime.ts'
import type { PixelBlock, PixelFormat } from '../src/pixel.ts'
import type { ImageRuntime } from '../src/runtime.ts'
import type { ImageSink } from '../src/sink.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'
import { rgbLutOnlyProfile } from './icc-fixtures.ts'

const scalarArtifactUrl = new URL('../src/accelerator-entries/png-codec.wasm', import.meta.url)
const simdArtifactUrl = new URL('../src/accelerator-entries/png-codec-simd.wasm', import.meta.url)
const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

it('checks CRC across unaligned chunks and every eight-byte tail', () => {
  const bytes = Uint8Array.from({ length: 193 }, (_, index) => index * 37)
  for (let offset = 0; offset < 8; offset += 1) {
    const data = bytes.subarray(offset)
    for (let split = 60; split < 76; split += 1) {
      expect(crc32(data.subarray(0, split), data.subarray(split))).toBe(nodeCrc32(data))
    }
  }
})

interface SupportedFormat {
  readonly colorType: 0 | 2 | 6
  readonly format: 'gray8' | 'rgb8' | 'rgba8'
  readonly label: string
}

const grayFormat: SupportedFormat = { colorType: 0, format: 'gray8', label: 'gray8' }
const rgbFormat: SupportedFormat = { colorType: 2, format: 'rgb8', label: 'rgb8' }
const rgbaFormat: SupportedFormat = { colorType: 6, format: 'rgba8', label: 'rgba8' }
const supportedFormats: readonly SupportedFormat[] = [grayFormat, rgbFormat, rgbaFormat]

const artifactCases = [
  { kind: 'scalar', url: scalarArtifactUrl },
  { kind: 'simd', url: simdArtifactUrl },
] as const

const instantiateArtifact = async (url: URL): Promise<WebAssembly.Instance> => {
  const result = await WebAssembly.instantiate(await readFile(url))
  return result.instance
}

const pngChunk = (type: string, data: Uint8Array): Buffer => {
  const encodedType = Buffer.from(type, 'ascii')
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.byteLength)
  const checksum = Buffer.alloc(4)
  checksum.writeUInt32BE(crc32(encodedType, data))
  return Buffer.concat([length, encodedType, data, checksum])
}
interface PngChunkLocation {
  readonly dataOffset: number
  readonly length: number
  readonly offset: number
}

const pngChunkLocation = (input: Uint8Array, target: string): PngChunkLocation => {
  const view = new DataView(input.buffer, input.byteOffset, input.byteLength)
  let offset = signature.byteLength
  while (offset + 12 <= input.byteLength) {
    const length = view.getUint32(offset)
    const end = offset + length + 12
    if (end > input.byteLength) throw new Error(`PNG ${target} fixture is truncated`)
    const type = Buffer.from(input.subarray(offset + 4, offset + 8)).toString('ascii')
    if (type === target) return { dataOffset: offset + 8, length, offset }
    offset = end
  }
  throw new Error(`PNG fixture has no ${target} chunk`)
}

const withChunkBeforeIdat = (input: Uint8Array, type: string, data: Uint8Array): Buffer => {
  const idat = pngChunkLocation(input, 'IDAT')
  return Buffer.concat([
    input.subarray(0, idat.offset),
    pngChunk(type, data),
    input.subarray(idat.offset),
  ])
}

const singleUseIdatSource = (
  input: Uint8Array,
): { readonly idatReads: () => number; readonly source: ImageSource } => {
  const idat = pngChunkLocation(input, 'IDAT')
  const idatEnd = idat.dataOffset + idat.length
  let reads = 0
  return {
    idatReads: () => reads,
    source: {
      size: input.byteLength,
      async read(offset, length) {
        const end = Math.min(offset + length, input.byteLength)
        if (offset < idatEnd && end > idat.dataOffset) {
          reads += 1
          if (reads > 1) throw new Error('TypeScript PNG fallback reread IDAT')
        }
        return input.subarray(offset, end)
      },
    },
  }
}

const pngFromScanlines = (
  width: number,
  height: number,
  bitDepth: number,
  colorType: number,
  scanlines: Uint8Array,
  options: {
    readonly interlace?: boolean
    readonly palette?: Uint8Array
    readonly transparency?: Uint8Array
  } = {},
): Buffer => {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = bitDepth
  header[9] = colorType
  header[12] = options.interlace ? 1 : 0
  return Buffer.concat([
    signature,
    pngChunk('IHDR', header),
    ...(options.palette ? [pngChunk('PLTE', options.palette)] : []),
    ...(options.transparency ? [pngChunk('tRNS', options.transparency)] : []),
    pngChunk('IDAT', deflateSync(scanlines)),
    pngChunk('IEND', new Uint8Array()),
  ])
}

const channelCount = (format: PixelFormat): number =>
  format === 'gray8' ? 1 : format === 'rgb8' ? 3 : 4

const sample = (x: number, y: number, channel: number): number =>
  (x * 29 + y * 17 + channel * 61 + ((x * y + channel * 13) % 37)) & 255

const sourceRow = (
  width: number,
  y: number,
  format: SupportedFormat,
  startX = 0,
  stepX = 1,
): Uint8Array => {
  const channels = channelCount(format.format)
  const row = new Uint8Array(width * channels)
  for (let x = 0; x < width; x += 1) {
    for (let channel = 0; channel < channels; channel += 1) {
      row[x * channels + channel] = sample(startX + x * stepX, y, channel)
    }
  }
  return row
}

const paeth = (left: number, above: number, upperLeft: number): number => {
  const prediction = left + above - upperLeft
  const leftDistance = Math.abs(prediction - left)
  const aboveDistance = Math.abs(prediction - above)
  const upperLeftDistance = Math.abs(prediction - upperLeft)
  if (leftDistance <= aboveDistance && leftDistance <= upperLeftDistance) return left
  return aboveDistance <= upperLeftDistance ? above : upperLeft
}

const filteredRow = (
  row: Uint8Array,
  previous: Uint8Array,
  bytesPerPixel: number,
  filter: number,
): Uint8Array => {
  const output = new Uint8Array(row.byteLength + 1)
  output[0] = filter
  for (let index = 0; index < row.byteLength; index += 1) {
    const value = row[index] ?? 0
    const left = index >= bytesPerPixel ? (row[index - bytesPerPixel] ?? 0) : 0
    const above = previous[index] ?? 0
    const upperLeft = index >= bytesPerPixel ? (previous[index - bytesPerPixel] ?? 0) : 0
    let predictor = 0
    if (filter === 1) predictor = left
    else if (filter === 2) predictor = above
    else if (filter === 3) predictor = Math.floor((left + above) / 2)
    else if (filter === 4) predictor = paeth(left, above, upperLeft)
    output[index + 1] = (value - predictor) & 255
  }
  return output
}

const supportedFixture = (
  format: SupportedFormat,
  filter: number,
  width = 43,
  height = 67,
): Buffer => {
  const rows: Uint8Array[] = []
  let previous: Uint8Array = new Uint8Array(width * channelCount(format.format))
  for (let y = 0; y < height; y += 1) {
    const row = sourceRow(width, y, format)
    rows.push(filteredRow(row, previous, channelCount(format.format), filter))
    previous = row
  }
  return pngFromScanlines(width, height, 8, format.colorType, Buffer.concat(rows))
}

const adam7Passes = [
  { startX: 0, startY: 0, stepX: 8, stepY: 8 },
  { startX: 4, startY: 0, stepX: 8, stepY: 8 },
  { startX: 0, startY: 4, stepX: 4, stepY: 8 },
  { startX: 2, startY: 0, stepX: 4, stepY: 4 },
  { startX: 0, startY: 2, stepX: 2, stepY: 4 },
  { startX: 1, startY: 0, stepX: 2, stepY: 2 },
  { startX: 0, startY: 1, stepX: 1, stepY: 2 },
] as const

const passLength = (size: number, start: number, step: number): number =>
  start >= size ? 0 : Math.floor((size - start + step - 1) / step)

const adam7Fixture = (format: SupportedFormat, width = 43, height = 41): Buffer => {
  const rows: Uint8Array[] = []
  let filter = 0
  for (const pass of adam7Passes) {
    const passWidth = passLength(width, pass.startX, pass.stepX)
    const passHeight = passLength(height, pass.startY, pass.stepY)
    if (passWidth === 0 || passHeight === 0) continue
    let previous: Uint8Array = new Uint8Array(passWidth * channelCount(format.format))
    for (let y = 0; y < passHeight; y += 1) {
      const sourceY = pass.startY + y * pass.stepY
      const row = sourceRow(passWidth, sourceY, format, pass.startX, pass.stepX)
      rows.push(filteredRow(row, previous, channelCount(format.format), filter % 5))
      previous = row
      filter += 1
    }
  }
  return pngFromScanlines(width, height, 8, format.colorType, Buffer.concat(rows), {
    interlace: true,
  })
}

const paletteFixture = (width = 43, height = 41): Buffer => {
  const rows: Uint8Array[] = []
  for (let y = 0; y < height; y += 1) {
    const row = new Uint8Array(width + 1)
    for (let x = 0; x < width; x += 1) row[x + 1] = (x + y * 3) & 3
    rows.push(row)
  }
  return pngFromScanlines(width, height, 8, 3, Buffer.concat(rows), {
    palette: Uint8Array.of(3, 5, 7, 29, 31, 37, 101, 103, 107, 211, 223, 227),
  })
}

const gray16Fixture = (width = 43, height = 41): Buffer => {
  const rows: Uint8Array[] = []
  for (let y = 0; y < height; y += 1) {
    const row = new Uint8Array(width * 2 + 1)
    for (let x = 0; x < width; x += 1) {
      const value = (x * 997 + y * 811) & 65_535
      row[x * 2 + 1] = value >>> 8
      row[x * 2 + 2] = value & 255
    }
    rows.push(row)
  }
  return pngFromScanlines(width, height, 16, 0, Buffer.concat(rows))
}

interface DecodedPixels {
  readonly blockHeights: readonly number[]
  readonly data: Uint8Array
  readonly format: PixelFormat
  readonly height: number
  readonly width: number
}

const appendBlock = (
  output: Uint8Array,
  outputWidth: number,
  channels: number,
  block: PixelBlock,
): void => {
  for (let row = 0; row < block.height; row += 1) {
    output.set(
      block.data.subarray(row * block.stride, row * block.stride + block.width * channels),
      ((block.y + row) * outputWidth + block.x) * channels,
    )
  }
  block.release?.()
}

const decoderPixels = async (
  decoder: ImageDecoder,
  request: DecodeRequest = {},
): Promise<DecodedPixels> => {
  const width = request.width ?? decoder.width - (request.x ?? 0)
  const height = request.height ?? decoder.height - (request.y ?? 0)
  const channels = channelCount(decoder.pixelFormat)
  const output = new Uint8Array(width * height * channels)
  const blockHeights: number[] = []
  for await (const block of decoder.decode(request)) {
    expect(block.format).toBe(decoder.pixelFormat)
    appendBlock(output, width, channels, block)
    blockHeights.push(block.height)
  }
  return { blockHeights, data: output, format: decoder.pixelFormat, height, width }
}

const decode = async (
  codec: ImageCodec,
  input: Uint8Array,
  request: DecodeRequest = {},
): Promise<DecodedPixels> => {
  const decoder = await codec.createDecoder?.(new MemorySource(input), defaultImageLimits)
  if (!decoder) throw new Error('PNG decoder is unavailable')
  return decoderPixels(decoder, request)
}

const createDecoder = async (codec: ImageCodec, input: Uint8Array): Promise<ImageDecoder> => {
  const decoder = await codec.createDecoder?.(new MemorySource(input), defaultImageLimits)
  if (!decoder) throw new Error('PNG decoder is unavailable')
  return decoder
}

const makePixelBlock = (
  format: SupportedFormat['format'],
  width: number,
  y: number,
  height: number,
  stridePadding: number,
): PixelBlock => {
  const channels = channelCount(format)
  const stride = width * channels + stridePadding
  const data = new Uint8Array(stride * height)
  data.fill(0xa5)
  for (let row = 0; row < height; row += 1) {
    for (let x = 0; x < width; x += 1) {
      for (let channel = 0; channel < channels; channel += 1) {
        data[row * stride + x * channels + channel] = sample(x, y + row, channel)
      }
    }
  }
  return { data, format, height, stride, width, x: 0, y }
}

const createEncoder = async (
  codec: ImageCodec,
  sink: ImageSink,
  format: SupportedFormat['format'],
  width: number,
  height: number,
  compressionLevel = 6,
  runtime = nodeRuntime,
): Promise<ImageEncoder> => {
  const encoder = await codec.createEncoder?.(sink, {
    height,
    options: { compressionLevel },
    pixelFormat: format,
    runtime,
    width,
  })
  if (!encoder) throw new Error('PNG encoder is unavailable')
  return encoder
}

const encode = async (
  codec: ImageCodec,
  format: SupportedFormat['format'],
  width = 47,
  height = 69,
  compressionLevel = 6,
): Promise<Uint8Array> => {
  const sink = new Uint8ArraySink()
  const encoder = await createEncoder(codec, sink, format, width, height, compressionLevel)
  let y = 0
  for (const [preferredHeight, stridePadding] of [
    [17, 7],
    [32, 3],
    [height, 11],
  ] as const) {
    if (y === height) break
    const blockHeight = Math.min(preferredHeight, height - y)
    await encoder.write(makePixelBlock(format, width, y, blockHeight, stridePadding))
    y += blockHeight
  }
  await encoder.finish()
  return sink.toUint8Array()
}

const ordinaryDeflateRuntime: ImageRuntime = {
  ...nodeRuntime,
  createDeflateEncoder: (options, onData, hint) =>
    nodeRuntime.createDeflateEncoder(options, onData, hint),
}

const writeNoiseRows = async (
  encoder: ImageEncoder,
  format: 'rgb8' | 'rgba8',
  width: number,
  height: number,
  bandRows: number,
): Promise<void> => {
  const stride = width * channelCount(format)
  const band = new Uint8Array(bandRows * stride)
  let state = 991
  for (let y = 0; y < height; y += bandRows) {
    const rows = Math.min(bandRows, height - y)
    for (let i = 0; i < rows * stride; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      band[i] = state >>> 24
    }
    await encoder.write({ data: band, x: 0, y, width, height: rows, stride, format })
  }
}

it('preserves every IDAT boundary for tiny images, short rows and wide output pages', async () => {
  const accelerated = createWasmPngAccelerator({ minimumEncodePixels: 1 }).accelerate(pngCodec)
  // 41 filtered 400-pixel rows reach the default 64 KiB high-water mark.
  for (const [format, width, height, rows] of [
    ['rgba8', 64, 24, 1],
    ['rgba8', 400, 82, 1],
    ['rgba8', 400, 83, 1],
    ['rgba8', 400, 84, 1],
    ['rgba8', 400, 99, 1],
    // RGB filtered rows immediately below and above the 2 KiB short-row limit.
    ['rgb8', 682, 97, 1],
    ['rgb8', 683, 97, 1],
    // 32-row filtered bands immediately below and exactly at the 128 KiB page threshold.
    ['rgb8', 1364, 96, 32],
    ['rgb8', 1365, 96, 32],
    ['rgba8', 1204, 97, 32],
    ['rgb8', 2400, 65, 16],
  ] as const) {
    const expected = new Uint8ArraySink()
    const ordinary = await createEncoder(
      pngCodec,
      expected,
      format,
      width,
      height,
      6,
      ordinaryDeflateRuntime,
    )
    await writeNoiseRows(ordinary, format, width, height, rows)
    await ordinary.finish()
    for (const codec of [pngCodec, accelerated]) {
      const collected = nodePlatform.createCollectedOutput()
      const encoder = await createEncoder(codec, collected.sink, format, width, height)
      await writeNoiseRows(encoder, format, width, height, rows)
      await encoder.finish()
      await collected.sink.close()
      expect(collected.result().equals(expected.toUint8Array())).toBe(true)
    }
  }
})

it('preserves an external sink failure in the middle of the compressed image', async () => {
  const reason = new Error('sink rejected IDAT')
  const accelerated = createWasmPngAccelerator({ minimumEncodePixels: 1 }).accelerate(pngCodec)
  for (const codec of [pngCodec, accelerated]) {
    for (const runtime of [ordinaryDeflateRuntime, nodeRuntime]) {
      const sink = new Uint8ArraySink()
      let count = 0
      const refusing: ImageSink = {
        write: async (chunk) => {
          if (++count === 88) throw reason
          await sink.write(chunk)
        },
        close: () => sink.close(),
        abort: (error) => sink.abort(error),
      }
      const encoder = await createEncoder(codec, refusing, 'rgba8', 1204, 97, 6, runtime)
      try {
        await expect(writeNoiseRows(encoder, 'rgba8', 1204, 97, 32)).rejects.toBe(reason)
        expect(count).toBe(88)
      } finally {
        await encoder.abort?.(reason)
      }
    }
  }
})

const expectedRgba = (format: SupportedFormat['format'], width: number, height: number): Buffer => {
  const output = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4
      if (format === 'gray8') {
        output[offset] = sample(x, y, 0)
        output[offset + 1] = sample(x, y, 0)
        output[offset + 2] = sample(x, y, 0)
        output[offset + 3] = 255
      } else {
        output[offset] = sample(x, y, 0)
        output[offset + 1] = sample(x, y, 1)
        output[offset + 2] = sample(x, y, 2)
        output[offset + 3] = format === 'rgba8' ? sample(x, y, 3) : 255
      }
    }
  }
  return output
}

it('preserves borrowed PNG filter output across consecutive large writes', async () => {
  const width = 769
  const height = 96
  const rowBytes = width * 4
  const filtered = new Uint8Array((rowBytes + 1) * 32)
  const codec = acceleratePngCodec(pngCodec, {
    async encode() {
      return {
        filter(data, stride, rows) {
          for (let row = 0; row < rows; row++) {
            filtered.set(
              data.subarray(row * stride, row * stride + rowBytes),
              row * (rowBytes + 1) + 1,
            )
          }
          return filtered.subarray(0, rows * (rowBytes + 1))
        },
        release() {},
      }
    },
  })
  const sink = new Uint8ArraySink()
  const encoder = await createEncoder(codec, sink, 'rgba8', width, height)
  for (let y = 0; y < height; y += 32) {
    await encoder.write(makePixelBlock('rgba8', width, y, 32, 0))
  }
  await encoder.finish()
  expect(
    PNG.sync
      .read(Buffer.from(sink.toUint8Array()))
      .data.equals(expectedRgba('rgba8', width, height)),
  ).toBe(true)
})

const instrumentPngUnfilter = (
  instance: WebAssembly.Instance,
  onUnfilter: () => void,
): WebAssembly.Instance => {
  const unfilter: unknown = instance.exports.png_unfilter_rows
  if (typeof unfilter !== 'function') throw new Error('PNG WASM unfilter export is missing')
  const instrumentedUnfilter = (...arguments_: readonly number[]): number => {
    onUnfilter()
    const result: unknown = Reflect.apply(unfilter, undefined, arguments_)
    if (typeof result !== 'number') throw new Error('PNG WASM unfilter export returned no number')
    return result
  }
  return {
    exports: {
      ...instance.exports,
      png_unfilter_rows: instrumentedUnfilter,
    },
  }
}

const acceleratedWithArtifact = (
  kind: 'scalar' | 'simd',
  url: URL,
  direction: 'decode' | 'encode',
  onLoad?: () => void,
  onUnfilter?: () => void,
  reference = pngCodec,
): ImageCodec => {
  const loader = async (): Promise<WebAssembly.Instance> => {
    onLoad?.()
    const instance = await instantiateArtifact(url)
    return onUnfilter ? instrumentPngUnfilter(instance, onUnfilter) : instance
  }
  const loaders =
    direction === 'decode'
      ? kind === 'simd'
        ? { simdDecoder: loader }
        : { decoder: loader }
      : kind === 'simd'
        ? { simdEncoder: loader }
        : { encoder: loader }
  return createWasmPngAcceleratorWithLoaders(loaders, {
    minimumEncodePixels: 1,
    minimumPixels: 1,
  }).accelerate(reference)
}

class FailingSink implements ImageSink {
  write(_chunk: Uint8Array): Promise<void> {
    return Promise.reject(new Error('simulated PNG sink failure'))
  }

  close(): Promise<void> {
    return Promise.resolve()
  }

  abort(reason: unknown): Promise<void> {
    void reason
    return Promise.resolve()
  }
}

const transparentRgbRows = (width: number, height: number): Uint8Array => {
  const rows = new Uint8Array((width * 3 + 1) * height)
  for (let y = 0; y < height; y += 1) {
    const offset = y * (width * 3 + 1)
    for (let x = 0; x < width; x += 1) {
      rows[offset + x * 3 + 1] = sample(x, y, 0)
      rows[offset + x * 3 + 2] = sample(x, y, 1)
      rows[offset + x * 3 + 3] = sample(x, y, 2)
    }
  }
  return rows
}

describe('Rust/WASM PNG accelerator', () => {
  it.each(artifactCases)(
    'retains $kind acceleration when accepting bounded inflated padding',
    async ({ kind, url }) => {
      let calls = 0
      const codec = acceleratedWithArtifact(
        kind,
        url,
        'decode',
        undefined,
        () => {
          calls += 1
        },
        createPngCodec({ maxExtraInflatedBytes: 2 }),
      )
      const fixture = (...padding: number[]) =>
        pngFromScanlines(1, 1, 8, 2, Uint8Array.of(0, 1, 2, 3, ...padding))
      const guarded = singleUseIdatSource(fixture(4, 5))
      const decoder = await codec.createDecoder?.(guarded.source, defaultImageLimits)
      if (!decoder) throw new Error('Missing PNG decoder')
      expect([...(await decoderPixels(decoder)).data]).toEqual([1, 2, 3])
      expect(guarded.idatReads()).toBe(1)
      expect(calls).toBeGreaterThan(0)
      await expect(decode(codec, fixture(4, 5, 6))).rejects.toMatchObject({
        code: 'LIMIT_EXCEEDED',
      })
    },
  )

  it.each(artifactCases)(
    'keeps the initial $kind memory within four WASM pages',
    async ({ url }) => {
      const instance = await instantiateArtifact(url)
      const memory: unknown = instance.exports.memory
      expect(memory).toBeInstanceOf(WebAssembly.Memory)
      if (!(memory instanceof WebAssembly.Memory)) throw new Error('Missing WASM memory export')
      expect(memory.buffer.byteLength).toBeLessThanOrEqual(4 * 65_536)
    },
  )

  it.each(
    artifactCases.flatMap((artifact) =>
      supportedFormats.flatMap((format) =>
        [0, 1, 2, 3, 4].map((filter) => ({ artifact, filter, format })),
      ),
    ),
  )(
    'decodes $format.label filter $filter exactly with the $artifact.kind artifact',
    async ({ artifact, filter, format }) => {
      let loads = 0
      const input = supportedFixture(format, filter)
      const accelerated = acceleratedWithArtifact(artifact.kind, artifact.url, 'decode', () => {
        loads += 1
      })
      const expected = await decode(pngCodec, input)
      const actual = await decode(accelerated, input)

      expect(actual).toEqual(expected)
      expect(actual.blockHeights).toEqual([32, 32, 3])
      expect(loads).toBe(1)
    },
  )

  it.each(artifactCases)(
    'resolves RGB Paeth ties independently across a $kind block boundary',
    async ({ kind, url }) => {
      // At pixel two, red ties above with the corner, green ties left with
      // the corner, and blue strictly prefers the corner. All three wrap.
      const top = Uint8Array.of(100, 100, 128, 120, 90, 255)
      const bottom = Uint8Array.of(90, 120, 0, 0, 1, 127)
      const rows = new Uint8Array(33 * 7)
      rows.set(top, 31 * 7 + 1)
      rows.set(filteredRow(bottom, top, 3, 4), 32 * 7)
      const input = pngFromScanlines(2, 33, 8, 2, rows)
      let calls = 0
      const codec = acceleratedWithArtifact(kind, url, 'decode', undefined, () => {
        calls += 1
      })
      const guarded = singleUseIdatSource(input)
      const decoder = await codec.createDecoder?.(guarded.source, defaultImageLimits)
      if (!decoder) throw new Error('Missing PNG decoder')
      const actual = await decoderPixels(decoder)
      expect(calls).toBeGreaterThanOrEqual(2)
      expect(guarded.idatReads()).toBe(1)
      expect(actual.data.subarray(-6)).toEqual(bottom)
      expect(actual).toEqual(await decode(pngCodec, input))
    },
  )

  it.each(artifactCases)(
    'checks the entire $kind RGB Paeth residual before copying the previous row',
    async ({ kind, url }) => {
      const width = 17
      const stride = 3 * width + 1
      const rows = new Uint8Array(3 * stride)
      rows.set(sourceRow(width, 0, rgbFormat), 1)
      rows[stride] = 4
      rows[2 * stride] = 4
      // The last residual sits beyond both the zero prefix and the last full word.
      rows[3 * stride - 1] = 1
      const input = pngFromScanlines(width, 3, 8, 2, rows)
      let calls = 0
      const codec = acceleratedWithArtifact(kind, url, 'decode', undefined, () => {
        calls += 1
      })
      expect(await decode(codec, input)).toEqual(await decode(pngCodec, input))
      expect(calls).toBeGreaterThan(0)
    },
  )

  it.each(artifactCases)(
    'keeps wide mixed-filter rows exact after a consumer edits a yielded $kind block',
    async ({ kind, url }) => {
      const width = 8191
      const height = 35
      const rows: Uint8Array[] = []
      let previous: Uint8Array = new Uint8Array(width * 4)
      for (let y = 0; y < height; y += 1) {
        const row = sourceRow(width, y, rgbaFormat)
        // Row 31 finishes a block with None. Row 32 uses its unmodified pixels.
        const filter = y === 32 ? 4 : y % 2 === 0 ? 1 + ((y / 2) % 4) : 0
        rows.push(filteredRow(row, previous, 4, filter))
        previous = row
      }
      const input = pngFromScanlines(width, height, 8, 6, Buffer.concat(rows))
      const expected = await decode(pngCodec, input)
      let calls = 0
      const codec = acceleratedWithArtifact(kind, url, 'decode', undefined, () => {
        calls += 1
      })
      const decoder = await createDecoder(codec, input)
      const heights: number[] = []
      let previousCalls = 0
      for await (const block of decoder.decode()) {
        expect(calls).toBeGreaterThan(previousCalls)
        previousCalls = calls
        heights.push(block.height)
        const start = block.y * block.stride
        expect(
          Buffer.from(block.data).equals(expected.data.subarray(start, start + block.data.length)),
        ).toBe(true)
        block.data.fill(0xa5)
      }
      expect(heights).toEqual(expected.blockHeights)
    },
  )

  it.each(artifactCases)(
    'preserves unreleased blocks across later releases in the $kind decoder',
    async ({ kind, url }) => {
      const codec = acceleratedWithArtifact(kind, url, 'decode')
      const decoder = await createDecoder(codec, supportedFixture(rgbaFormat, 4, 67, 161))
      const held: { data: Uint8Array; expected: Uint8Array }[] = []
      let previousRelease: (() => void) | undefined
      for await (const block of decoder.decode()) {
        previousRelease?.()
        if (block.y % 64 === 0) {
          held.push({ data: block.data, expected: block.data.slice() })
        } else {
          block.release?.()
          previousRelease = block.release
        }
      }
      for (const { data, expected } of held) expect(data).toEqual(expected)
    },
  )

  it.each(artifactCases)(
    'preserves trailing IEND, cICP, and ICC mAB fixes through the $kind artifact',
    async ({ kind, url }) => {
      const base = supportedFixture(rgbFormat, 4)
      const trailing = Buffer.concat([base, Buffer.of(0xde, 0xad, 0xbe, 0xef)])
      const displayP3 = withChunkBeforeIdat(base, 'cICP', Uint8Array.of(12, 13, 0, 1))
      const icc = withChunkBeforeIdat(
        base,
        'iCCP',
        Buffer.concat([
          Buffer.from('PureJsImage\0', 'latin1'),
          Buffer.of(0),
          deflateSync(rgbLutOnlyProfile([0, 2, 47])),
        ]),
      )
      let loads = 0
      let unfilterCalls = 0
      const accelerated = acceleratedWithArtifact(
        kind,
        url,
        'decode',
        () => {
          loads += 1
        },
        () => {
          unfilterCalls += 1
        },
      )
      const basePixels = await decode(pngCodec, base)

      for (const input of [trailing, displayP3, icc]) {
        const expected = await decode(pngCodec, input)
        const guarded = singleUseIdatSource(input)
        const callsBeforeDecode = unfilterCalls
        const decoder = await accelerated.createDecoder?.(guarded.source, defaultImageLimits)
        if (!decoder) throw new Error('Accelerated PNG decoder is unavailable')
        const actual = await decoderPixels(decoder)
        expect(actual).toEqual(expected)
        expect(guarded.idatReads()).toBe(1)
        expect(unfilterCalls).toBeGreaterThan(callsBeforeDecode)
      }
      expect((await decode(pngCodec, trailing)).data).toEqual(basePixels.data)
      expect((await decode(pngCodec, displayP3)).data).not.toEqual(basePixels.data)
      expect((await decode(pngCodec, icc)).data).not.toEqual(basePixels.data)
      expect(loads).toBe(1)
    },
  )

  it.each(artifactCases)(
    'encodes gray8, rgb8, and rgba8 exactly with ordered strided blocks using the $kind artifact',
    async ({ kind, url }) => {
      let loads = 0
      const accelerated = acceleratedWithArtifact(kind, url, 'encode', () => {
        loads += 1
      })
      for (const format of supportedFormats) {
        const expected = await encode(pngCodec, format.format)
        const actual = await encode(accelerated, format.format)
        expect(actual).toEqual(expected)
        const decoded = PNG.sync.read(Buffer.from(actual))
        expect({ height: decoded.height, width: decoded.width }).toEqual({ height: 69, width: 47 })
        expect(decoded.data).toEqual(expectedRgba(format.format, 47, 69))
      }
      expect(loads).toBe(1)
    },
  )

  it.each(artifactCases)(
    'preserves complete PNG bytes across recycled large blocks using the $kind encoder',
    async ({ kind, url }) => {
      const accelerated = acceleratedWithArtifact(kind, url, 'encode')
      const reference = await encode(pngCodec, 'rgba8', 1204, 181)
      const actual = await encode(accelerated, 'rgba8', 1204, 181)
      expect(Buffer.from(actual).equals(reference)).toBe(true)
    },
  )

  it.each(artifactCases)(
    'matches adaptive ties, signed residuals and vector tails with the $kind encoder',
    async ({ kind, url }) => {
      const accelerated = acceleratedWithArtifact(kind, url, 'encode')
      for (const width of [15, 16, 17, 31, 32, 33]) {
        const data = new Uint8Array(width * 6)
        for (let x = 0; x < width; x += 1) {
          data[width + x] = x % 2 === 0 ? 128 : 255
          data[width * 2 + x] = (x * 127 + 1) & 255
          data[width * 3 + x] = data[width * 2 + x] ?? 0
          data[width * 5 + x] = 128
        }
        const bytes = async (codec: ImageCodec): Promise<Uint8Array> => {
          const sink = new Uint8ArraySink()
          const encoder = await createEncoder(codec, sink, 'gray8', width, 6)
          await encoder.write({
            data,
            width,
            height: 6,
            x: 0,
            y: 0,
            format: 'gray8',
            stride: width,
          })
          await encoder.finish()
          return sink.toUint8Array()
        }
        expect(await bytes(accelerated)).toEqual(await bytes(pngCodec))
      }
    },
  )

  it('loads checked-in artifacts through the public Node entry', async () => {
    const input = supportedFixture(rgbaFormat, 4)
    const options: WasmPngAcceleratorOptions = {
      minimumEncodePixels: 1,
      minimumPixels: 1,
    }
    const accelerated = createWasmPngAccelerator(options).accelerate(pngCodec)

    await expect(decode(accelerated, input)).resolves.toEqual(await decode(pngCodec, input))
    await expect(encode(accelerated, 'rgba8')).resolves.toEqual(await encode(pngCodec, 'rgba8'))
    expect(wasmPngAccelerator.accelerate).toBeTypeOf('function')
  })

  it('loads lazily and caches independent warm decoder and encoder instances', async () => {
    let decoderLoads = 0
    let encoderLoads = 0
    const accelerator = createWasmPngAcceleratorWithLoaders(
      {
        decoder: async () => {
          decoderLoads += 1
          return instantiateArtifact(scalarArtifactUrl)
        },
        encoder: async () => {
          encoderLoads += 1
          return instantiateArtifact(scalarArtifactUrl)
        },
      },
      { minimumEncodePixels: 1, minimumPixels: 1 },
    )
    const codec = accelerator.accelerate(pngCodec)
    expect(decoderLoads).toBe(0)
    expect(encoderLoads).toBe(0)

    const input = supportedFixture(rgbFormat, 3)
    await decode(codec, input)
    await decode(codec, input)
    await encode(codec, 'rgb8')
    await encode(codec, 'rgb8')
    expect(decoderLoads).toBe(1)
    expect(encoderLoads).toBe(1)
  })

  it('uses the measured 65,536-pixel default decode and encode selector boundary', async () => {
    let decoderLoads = 0
    let encoderLoads = 0
    const codec = createWasmPngAcceleratorWithLoaders({
      decoder: async () => {
        decoderLoads += 1
        return instantiateArtifact(scalarArtifactUrl)
      },
      encoder: async () => {
        encoderLoads += 1
        return instantiateArtifact(scalarArtifactUrl)
      },
    }).accelerate(pngCodec)
    const input = supportedFixture(rgbFormat, 4, 256, 256)
    await expect(decode(codec, input)).resolves.toEqual(await decode(pngCodec, input))
    await expect(encode(codec, 'rgb8', 256, 256)).resolves.toEqual(
      await encode(pngCodec, 'rgb8', 256, 256),
    )
    expect(decoderLoads).toBe(1)
    expect(encoderLoads).toBe(1)
  })

  it('prefers SIMD and falls back independently to scalar decode and encode modules', async () => {
    const input = supportedFixture(rgbaFormat, 4)
    let preferredScalarLoads = 0
    let preferredSimdLoads = 0
    const preferred = createWasmPngAcceleratorWithLoaders(
      {
        decoder: async () => {
          preferredScalarLoads += 1
          return instantiateArtifact(scalarArtifactUrl)
        },
        encoder: async () => {
          preferredScalarLoads += 1
          return instantiateArtifact(scalarArtifactUrl)
        },
        simdDecoder: async () => {
          preferredSimdLoads += 1
          return instantiateArtifact(simdArtifactUrl)
        },
        simdEncoder: async () => {
          preferredSimdLoads += 1
          return instantiateArtifact(simdArtifactUrl)
        },
      },
      { minimumEncodePixels: 1, minimumPixels: 1 },
    ).accelerate(pngCodec)
    await expect(decode(preferred, input)).resolves.toEqual(await decode(pngCodec, input))
    await expect(encode(preferred, 'rgba8')).resolves.toEqual(await encode(pngCodec, 'rgba8'))
    expect(preferredSimdLoads).toBe(2)
    expect(preferredScalarLoads).toBe(0)

    let scalarLoads = 0
    let unavailableSimdLoads = 0
    const scalarFallback = createWasmPngAcceleratorWithLoaders(
      {
        decoder: async () => {
          scalarLoads += 1
          return instantiateArtifact(scalarArtifactUrl)
        },
        encoder: async () => {
          scalarLoads += 1
          return instantiateArtifact(scalarArtifactUrl)
        },
        simdDecoder: async () => {
          unavailableSimdLoads += 1
          throw new Error('simulated unavailable SIMD decoder')
        },
        simdEncoder: async () => {
          unavailableSimdLoads += 1
          throw new Error('simulated unavailable SIMD encoder')
        },
      },
      { minimumEncodePixels: 1, minimumPixels: 1 },
    ).accelerate(pngCodec)
    await expect(decode(scalarFallback, input)).resolves.toEqual(await decode(pngCodec, input))
    await expect(encode(scalarFallback, 'rgba8')).resolves.toEqual(await encode(pngCodec, 'rgba8'))
    expect(unavailableSimdLoads).toBe(2)
    expect(scalarLoads).toBe(2)
  })

  it('falls back without loading for small, cropped, Adam7, palette, transparent, 16-bit, and oversized-row inputs', async () => {
    const supported = rgbaFormat
    let defaultLoads = 0
    const defaultThreshold = createWasmPngAcceleratorWithLoader(async () => {
      defaultLoads += 1
      return instantiateArtifact(scalarArtifactUrl)
    }).accelerate(pngCodec)
    const small = supportedFixture(supported, 0, 31, 29)
    await expect(decode(defaultThreshold, small)).resolves.toEqual(await decode(pngCodec, small))
    expect(defaultLoads).toBe(0)

    let smallEncoderLoads = 0
    const smallEncoder = createWasmPngAcceleratorWithLoaders({
      encoder: async () => {
        smallEncoderLoads += 1
        return instantiateArtifact(scalarArtifactUrl)
      },
    }).accelerate(pngCodec)
    await expect(encode(smallEncoder, 'rgba8', 31, 29)).resolves.toEqual(
      await encode(pngCodec, 'rgba8', 31, 29),
    )
    expect(smallEncoderLoads).toBe(0)

    let nonAdaptiveLoads = 0
    const nonAdaptive = createWasmPngAcceleratorWithLoaders(
      {
        encoder: async () => {
          nonAdaptiveLoads += 1
          return instantiateArtifact(scalarArtifactUrl)
        },
      },
      { minimumEncodePixels: 1 },
    ).accelerate(pngCodec)
    await expect(encode(nonAdaptive, 'rgba8', 47, 69, 0)).resolves.toEqual(
      await encode(pngCodec, 'rgba8', 47, 69, 0),
    )
    expect(nonAdaptiveLoads).toBe(0)

    let loads = 0
    const fallback = createWasmPngAcceleratorWithLoader(
      async () => {
        loads += 1
        return instantiateArtifact(scalarArtifactUrl)
      },
      { minimumPixels: 1 },
    ).accelerate(pngCodec)
    const regular = supportedFixture(supported, 1)
    const transparent = pngFromScanlines(43, 67, 8, 2, transparentRgbRows(43, 67), {
      transparency: Uint8Array.of(0, 1, 0, 2, 0, 3),
    })
    for (const [input, request] of [
      [regular, { height: 19, width: 23, x: 3, y: 5 }],
      [adam7Fixture(supported), {}],
      [paletteFixture(), {}],
      [transparent, {}],
      [gray16Fixture(), {}],
    ] as const) {
      await expect(decode(fallback, input, request)).resolves.toEqual(
        await decode(pngCodec, input, request),
      )
    }
    expect(loads).toBe(0)

    let rowLimitDecoderLoads = 0
    let rowLimitEncoderLoads = 0
    const rowLimited = createWasmPngAcceleratorWithLoaders(
      {
        decoder: async () => {
          rowLimitDecoderLoads += 1
          return instantiateArtifact(scalarArtifactUrl)
        },
        encoder: async () => {
          rowLimitEncoderLoads += 1
          return instantiateArtifact(scalarArtifactUrl)
        },
      },
      { maximumRowBytes: 64, minimumEncodePixels: 1, minimumPixels: 1 },
    ).accelerate(pngCodec)
    await expect(decode(rowLimited, regular)).resolves.toEqual(await decode(pngCodec, regular))
    await expect(encode(rowLimited, 'rgba8')).resolves.toEqual(await encode(pngCodec, 'rgba8'))
    expect(rowLimitDecoderLoads).toBe(0)
    expect(rowLimitEncoderLoads).toBe(0)
  })

  it('caches unavailable and invalid modules as reference-codec fallbacks', async () => {
    const input = supportedFixture(rgbFormat, 2)
    let unavailableDecoderLoads = 0
    let unavailableEncoderLoads = 0
    const unavailable = createWasmPngAcceleratorWithLoaders(
      {
        decoder: async () => {
          unavailableDecoderLoads += 1
          throw new Error('simulated unavailable PNG decoder module')
        },
        encoder: async () => {
          unavailableEncoderLoads += 1
          throw new Error('simulated unavailable PNG encoder module')
        },
      },
      { minimumEncodePixels: 1, minimumPixels: 1 },
    ).accelerate(pngCodec)
    await expect(decode(unavailable, input)).resolves.toEqual(await decode(pngCodec, input))
    await expect(decode(unavailable, input)).resolves.toEqual(await decode(pngCodec, input))
    await expect(encode(unavailable, 'rgb8')).resolves.toEqual(await encode(pngCodec, 'rgb8'))
    await expect(encode(unavailable, 'rgb8')).resolves.toEqual(await encode(pngCodec, 'rgb8'))
    expect(unavailableDecoderLoads).toBe(1)
    expect(unavailableEncoderLoads).toBe(1)

    const emptyModule = new WebAssembly.Module(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0))
    let invalidDecoderLoads = 0
    let invalidEncoderLoads = 0
    const invalid = createWasmPngAcceleratorWithLoaders(
      {
        decoder: async () => {
          invalidDecoderLoads += 1
          return new WebAssembly.Instance(emptyModule)
        },
        encoder: async () => {
          invalidEncoderLoads += 1
          return new WebAssembly.Instance(emptyModule)
        },
      },
      { minimumEncodePixels: 1, minimumPixels: 1 },
    ).accelerate(pngCodec)
    await expect(decode(invalid, input)).resolves.toEqual(await decode(pngCodec, input))
    await expect(decode(invalid, input)).resolves.toEqual(await decode(pngCodec, input))
    await expect(encode(invalid, 'rgb8')).resolves.toEqual(await encode(pngCodec, 'rgb8'))
    await expect(encode(invalid, 'rgb8')).resolves.toEqual(await encode(pngCodec, 'rgb8'))
    expect(invalidDecoderLoads).toBe(1)
    expect(invalidEncoderLoads).toBe(1)
  })

  it('withholds the final partial block when the stream contains an extra scanline', async () => {
    const width = 11
    const height = 35
    const scanlines = new Uint8Array((width * 4 + 1) * (height + 1))
    const input = pngFromScanlines(width, height, 8, 6, scanlines)
    const codec = acceleratedWithArtifact('simd', simdArtifactUrl, 'decode')
    const decoder = await createDecoder(codec, input)
    const rows = decoder.decode()[Symbol.asyncIterator]()
    const first = await rows.next()
    if (first.done) throw new Error('Missing first PNG block')
    expect(first.value.height).toBe(32)
    await expect(rows.next()).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('falls back to TypeScript when decode acceleration fails before or during output', async () => {
    const input = supportedFixture(rgbaFormat, 4, 83, 97)
    const expected = await decode(pngCodec, input)
    const unavailable: PngDecodeAcceleration = {
      async decode() {
        throw new Error('accelerator setup failed')
      },
    }
    await expect(decode(acceleratePngCodec(pngCodec, unavailable), input)).resolves.toEqual(
      expected,
    )

    const referenceDecoder = await createDecoder(pngCodec, input)
    const referenceIterator = referenceDecoder.decode()[Symbol.asyncIterator]()
    const first = await referenceIterator.next()
    if (first.done) throw new Error('PNG reference decoder did not yield its first block')
    await referenceIterator.return?.()
    const midstreamFailure: PngDecodeAcceleration = {
      async decode() {
        return {
          async *[Symbol.asyncIterator]() {
            yield first.value
            throw new Error('accelerator failed after yielding rows')
          },
        }
      },
    }
    await expect(decode(acceleratePngCodec(pngCodec, midstreamFailure), input)).resolves.toEqual(
      expected,
    )
  })

  it('resumes after a WASM kernel fails following a released output block', async () => {
    const input = supportedFixture(rgbaFormat, 4)
    const expected = await decode(pngCodec, input)
    let emitted = false
    let failed = false
    const codec = acceleratedWithArtifact('simd', simdArtifactUrl, 'decode', undefined, () => {
      if (emitted) {
        failed = true
        throw new Error('simulated PNG kernel failure after output')
      }
    })
    const decoder = await createDecoder(codec, input)
    const pixels = new Uint8Array(expected.data.length)
    const starts: number[] = []
    for await (const block of decoder.decode()) {
      starts.push(block.y)
      appendBlock(pixels, decoder.width, 4, block)
      emitted = true
    }
    expect(failed).toBe(true)
    expect(starts).toEqual([0, 32, 64])
    expect(pixels).toEqual(expected.data)
  })

  it('releases a cancelled decode before the next Node render uses the same WASM kernel', async () => {
    let calls = 0
    const codec = acceleratedWithArtifact('scalar', scalarArtifactUrl, 'decode', undefined, () => {
      calls++
    })
    const input = supportedFixture(rgbaFormat, 4, 43, 67)
    const decoder = await createDecoder(codec, input)
    for await (const block of decoder.decode()) {
      block.release?.()
      break
    }
    expect(calls).toBeGreaterThan(0)
    const afterCancel = calls
    const image = await createNodeImageLibrary([codec]).open(input)
    const output = await image.png().toBuffer()
    expect(PNG.sync.read(output).data.equals(expectedRgba('rgba8', 43, 67))).toBe(true)
    expect(calls).toBeGreaterThan(afterCancel)
  })

  it('restarts native inflate after losing the WASM kernel on the second output block', async () => {
    let calls = 0
    const codec = acceleratedWithArtifact('simd', simdArtifactUrl, 'decode', undefined, () => {
      if (++calls === 2) throw new Error('simulated PNG kernel failure')
    })
    // All 67 small scanlines fit in one native inflate chunk. The first 32-row block
    // has reached the encoder before the second unfilter call fails.
    const input = supportedFixture(rgbaFormat, 4, 43, 67)
    const image = await createNodeImageLibrary([codec]).open(input)
    const output = await image.png().toBuffer()
    expect(calls).toBe(2)
    expect(PNG.sync.read(output).data.equals(expectedRgba('rgba8', 43, 67))).toBe(true)
  })

  it('falls back while instances are leased and releases decoder and encoder leases after completion', async () => {
    const input = supportedFixture(rgbaFormat, 4, 83, 97)
    const codec = createWasmPngAcceleratorWithLoaders(
      {
        decoder: () => instantiateArtifact(scalarArtifactUrl),
        encoder: () => instantiateArtifact(scalarArtifactUrl),
      },
      { minimumEncodePixels: 1, minimumPixels: 1 },
    ).accelerate(pngCodec)
    const firstDecoder = await createDecoder(codec, input)
    const iterator = firstDecoder.decode()[Symbol.asyncIterator]()
    const first = await iterator.next()
    if (first.done) throw new Error('PNG decoder did not yield its first block')

    await expect(decode(codec, input)).resolves.toEqual(await decode(pngCodec, input))

    const channels = channelCount(firstDecoder.pixelFormat)
    const firstOutput = new Uint8Array(firstDecoder.width * firstDecoder.height * channels)
    appendBlock(firstOutput, firstDecoder.width, channels, first.value)
    const heights = [first.value.height]
    for (;;) {
      const next = await iterator.next()
      if (next.done) break
      appendBlock(firstOutput, firstDecoder.width, channels, next.value)
      heights.push(next.value.height)
    }
    expect({
      blockHeights: heights,
      data: firstOutput,
      format: firstDecoder.pixelFormat,
      height: firstDecoder.height,
      width: firstDecoder.width,
    }).toEqual(await decode(pngCodec, input))
    await expect(decode(codec, input)).resolves.toEqual(await decode(pngCodec, input))

    const firstSink = new Uint8ArraySink()
    const firstEncoder = await createEncoder(codec, firstSink, 'rgba8', 47, 69)
    await expect(encode(codec, 'rgba8')).resolves.toEqual(await encode(pngCodec, 'rgba8'))
    await firstEncoder.write(makePixelBlock('rgba8', 47, 0, 69, 5))
    await firstEncoder.finish()
    expect(firstSink.toUint8Array()).toEqual(await encode(pngCodec, 'rgba8'))
    await expect(encode(codec, 'rgba8')).resolves.toEqual(await encode(pngCodec, 'rgba8'))
  })

  it('releases decoder and encoder leases after failures', async () => {
    const format = rgbaFormat
    const valid = supportedFixture(format, 4)
    const invalidFilterRows = new Uint8Array((43 * 4 + 1) * 67)
    invalidFilterRows[0] = 5
    const invalidFilter = pngFromScanlines(43, 67, 8, 6, invalidFilterRows)
    const codec = createWasmPngAcceleratorWithLoaders(
      {
        decoder: () => instantiateArtifact(scalarArtifactUrl),
        encoder: () => instantiateArtifact(scalarArtifactUrl),
      },
      { minimumEncodePixels: 1, minimumPixels: 1 },
    ).accelerate(pngCodec)

    await expect(decode(codec, invalidFilter)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(decode(codec, valid)).resolves.toEqual(await decode(pngCodec, valid))

    // 8-bit RGB and RGBA output stays staged until the encoder knows whether a palette fits,
    // so the sink failure surfaces while writing or finishing. The executor then aborts.
    const failing = await createEncoder(codec, new FailingSink(), 'rgba8', 47, 69)
    const writeAll = async (): Promise<void> => {
      await failing.write(makePixelBlock('rgba8', 47, 0, 69, 5))
      await failing.finish()
    }
    await expect(writeAll()).rejects.toThrow('simulated PNG sink failure')
    await failing.abort?.(new Error('simulated PNG sink failure'))
    await expect(encode(codec, 'rgba8')).resolves.toEqual(await encode(pngCodec, 'rgba8'))
  })

  it('rejects invalid selection and row-bound options before registration', () => {
    const loader = () => instantiateArtifact(scalarArtifactUrl)
    expect(() => createWasmPngAcceleratorWithLoader(loader, { minimumPixels: 0 })).toThrow(
      /minimumPixels must be a positive integer/,
    )
    expect(() =>
      createWasmPngAcceleratorWithLoaders({ encoder: loader }, { minimumEncodePixels: 1.5 }),
    ).toThrow(/minimumEncodePixels must be a positive integer/)
    expect(() => createWasmPngAcceleratorWithLoader(loader, { maximumRowBytes: 0 })).toThrow(
      /maximumRowBytes must be a positive integer/,
    )
  })
})

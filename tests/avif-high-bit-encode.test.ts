import { createHash } from 'node:crypto'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { Av1TileSymbols } from '../src/codecs/av1-encode-symbols.ts'
import { parseAv1FrameObus } from '../src/codecs/av1-frame.ts'
import { type Av1DecodedFrame, decodeRestrictedAv1Intra } from '../src/codecs/av1-intra.ts'
import { Av1SymbolDecoder } from '../src/codecs/av1-symbol.ts'
import { Av1SymbolEncoder } from '../src/codecs/av1-symbol-encode.ts'
import { inspectAvifBitstreams } from '../src/codecs/avif.ts'
import { createAvifEncoder } from '../src/codecs/avif-encode.ts'
import { resolveLimits } from '../src/limits.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { MemorySource } from '../src/source.ts'
import { Image } from './image-library.ts'

const nativeHash = (frame: Av1DecodedFrame, alpha: boolean): string => {
  const hash = createHash('sha256')
  const row = Buffer.alloc(frame.width * 2)
  for (const [data, stride, width, height] of [
    [frame.y, frame.yStride, frame.width, frame.height],
    [frame.u, frame.chromaStride, frame.chromaWidth, frame.chromaHeight],
    [frame.v, frame.chromaStride, frame.chromaWidth, frame.chromaHeight],
  ] as const) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) row.writeUInt16LE(data[y * stride + x] ?? 0, 2 * x)
      hash.update(row.subarray(0, 2 * width))
    }
    if (alpha) break
  }
  return hash.digest('hex')
}

// FFmpeg 7.1.5, matching native rawvideo from both libdav1d and libaom-av1.
// ffmpeg -c:v libdav1d -i image.avif -map 0:0 -f rawvideo - | sha256sum
// Use 0:1 for alpha, and libaom-av1 for the second independent decoder.
it.each([
  [10, 'rgb', 'ba69071ebdf1651345b26620e0fd56796c2e4365d58820157141b6d18b71a30b'],
  [10, true, '7c5ada9721c375d671b564709656904ba0ade9dc985a03ad51c9e9a331142eb4'],
  [12, 'rgb', '036e72628eab6e6f503217e720806ef69215fc7d81c760a255faf8c843794025'],
  [12, true, '7ac9d9b3b81e3b29cf41d49eca97de3123bef8d8887f46b31fb607a419211c12'],
] as const)(
  'matches native %i-bit color and late alpha across bands with lossless=%s',
  async (bitDepth, lossless, colorHash) => {
    const width = 71,
      height = 203
    const source = Uint16Array.from({ length: width * height * 4 }, (_, i) =>
      i % 4 === 3 && i < 143 * width * 4 ? 65535 : i * 1031 + ((i * 17) ^ (i >>> 3)),
    )
    const image = Image.fromRaw(source, { width, height, format: 'rgba16' })
    const options = { lossless, bitDepth }
    const file = await image.avif(options).toUint8Array()
    const alphaHash =
      bitDepth === 10
        ? 'a3be1753c7a956879fef816d1864a1c953505cb31e13245d226865271318cb2f'
        : '8408de7190812d76890142d287fec3b6ab7d3fc1e86dd3a0183da3616d4eb4ae'
    const { codedImages } = await inspectAvifBitstreams(new MemorySource(file))
    expect(codedImages).toHaveLength(2)
    for (const item of codedImages) {
      const alpha = item.role === 'alpha'
      expect(item.configurationMatchesSequence).toBe(true)
      expect(item.sequence).toMatchObject({
        bitDepth,
        profile: bitDepth === 12 ? 2 : alpha || lossless === true ? 0 : 1,
        chromaSubsampling: alpha ? '400' : lossless === true ? '420' : '444',
        fullRange: true,
      })
      const coded = parseAv1FrameObus(item.sequence, item.obus)
      expect(coded.header.codedLossless).toBe(true)
      const decoded = decodeRestrictedAv1Intra(item.sequence, coded)
      expect(nativeHash(decoded, alpha)).toBe(alpha ? alphaHash : colorHash)
      if (alpha || lossless === 'rgb') {
        const max = (1 << bitDepth) - 1
        const channels = alpha ? [3] : [1, 2, 0]
        for (const [plane, channel] of channels.entries()) {
          const samples = plane === 0 ? decoded.y : plane === 1 ? decoded.u : decoded.v
          const stride = plane === 0 ? decoded.yStride : decoded.chromaStride
          let errors = 0
          for (let y = 0; y < height; y++)
            for (let x = 0; x < width; x++) {
              const input = source[4 * (y * width + x) + channel] ?? 0
              if (samples[y * stride + x] !== Math.round((input * max) / 65535)) errors++
            }
          expect(errors).toBe(0)
        }
      }
    }
  },
)

it('preserves irregular 8-bit luma when the two lifting passes round differently', async () => {
  const data = Uint8Array.of(31, 52, 128, 255, 255, 255, 255, 255, 3, 2, 1, 0, 1, 2, 3, 4)
  const image = Image.fromRaw(data, { width: 4, height: 4, format: 'gray8' })
  const file = await image.avif({ lossless: true }).toUint8Array()
  const decoded = await sharp(file).raw().toBuffer()
  expect(decoded.length).toBe(3 * data.length)
  expect(decoded.every((value, i) => value === data[Math.floor(i / 3)])).toBe(true)
})

it.each([10, 12] as const)(
  'accepts unaligned %i-bit input blocks with padding and rejects truncated rows',
  async (bitDepth) => {
    const width = 9,
      height = 133
    const stride = width * 8 + 3
    const source = Buffer.alloc(height * stride + 1, 0x77).subarray(1)
    const bytes = Uint8Array.from({ length: width * height * 4 }, (_, i) => (i * 53) & 255)
    for (let y = 0; y < height; y++)
      for (let i = 0; i < width * 4; i++)
        source.writeUInt16BE((bytes[y * width * 4 + i] ?? 0) * 257, y * stride + i * 2)
    for (const lossless of [true, 'rgb'] as const) {
      const options = { bitDepth, lossless }
      const expected = await Image.fromRaw(bytes, { width, height, format: 'rgba8' })
        .avif(options)
        .toUint8Array()
      const sink = new Uint8ArraySink()
      const encoder = await createAvifEncoder(sink, {
        width,
        height,
        pixelFormat: 'rgba16',
        options,
      })
      const block = { x: 0, width, format: 'rgba16', stride } as const
      await expect(
        encoder.write({ ...block, y: 0, height: 1, data: source.subarray(0, width * 8 - 1) }),
      ).rejects.toThrow(/truncated/)
      for (let y = 0; y < height; y += 13) {
        const rows = Math.min(height - y, 13)
        await encoder.write({
          ...block,
          y,
          height: rows,
          data: source.subarray(y * stride, (y + rows) * stride - 3),
        })
      }
      await encoder.finish()
      expect(sink.toUint8Array()).toEqual(new Uint8Array(expected))
    }
  },
)

it('checks two-byte color and alpha limits before allocating high-depth bands', async () => {
  const request = {
    width: 8,
    height: 8,
    pixelFormat: 'rgba16',
    options: { bitDepth: 12, lossless: 'rgb' },
  } as const
  const make = (maxDecodedBytes: number) =>
    createAvifEncoder(new Uint8ArraySink(), {
      ...request,
      limits: resolveLimits({ maxDecodedBytes }),
    })
  await expect(make(64 * 6 - 1)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  const encoder = await make(64 * 8 - 1)
  await expect(
    encoder.write({
      x: 0,
      y: 0,
      width: 8,
      height: 8,
      stride: 64,
      format: 'rgba16',
      data: new Uint8Array(64 * 8),
    }),
  ).rejects.toThrow(/alpha encoder working set/)
})

it('keeps long coefficient sign and magnitude streams exact across byte carries', () => {
  // This sequence exercises 21,907 range carries, 89 through a preceding 0xff.
  const initial = Uint16Array.of(1, 2, 3, 32768, 0)
  const fast = new Av1TileSymbols()
  const reference = new Av1SymbolEncoder()
  const fastCdf = initial.slice()
  const referenceCdf = initial.slice()
  let seed = 0x773002dd
  const words = new Uint32Array(65536)
  for (let i = 0; i < words.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    words[i] = seed
    reference.writeSymbol(referenceCdf, seed >>> 30)
    fast.writeSymbol(fastCdf, seed >>> 30)
    for (let k = 0; k < 6; k++) {
      reference.writeBoolean((seed >>> k) & 1)
      fast.writeBoolean((seed >>> k) & 1)
    }
  }
  const bytes = fast.finish()
  expect(Buffer.from(bytes).equals(reference.finish())).toBe(true)
  const reader = new Av1SymbolDecoder(bytes, true)
  const decodedCdf = initial.slice()
  let mismatches = 0
  for (const word of words) {
    if (reader.readSymbol(decodedCdf) !== word >>> 30) mismatches++
    for (let k = 0; k < 6; k++) if (reader.readBoolean() !== ((word >>> k) & 1)) mismatches++
  }
  expect(mismatches).toBe(0)
  expect(decodedCdf).toEqual(referenceCdf)
})

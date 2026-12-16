import sharp from 'sharp'
import { expect, it } from 'vitest'
import { parseAv1FrameObus } from '../src/codecs/av1-frame.ts'
import { decodeRestrictedAv1Intra } from '../src/codecs/av1-intra.ts'
import { inspectAvifBitstreams } from '../src/codecs/avif.ts'
import { MemorySource } from '../src/source.ts'
import { nativeHash } from './avif-native-hash.ts'
import { Image } from './image-library.ts'

// FFmpeg 7.1.5 with both libdav1d and libaom-av1, on native planes.
// ffmpeg -c:v libdav1d -i image.avif -map 0:0 -f rawvideo - | sha256sum
// Select 0:1 for the auxiliary alpha image.
it.each([
  [
    10,
    '420',
    'a30b1ccaaf2e6c3e8921ac1429b6e13f19bf85aa5ad9b90ab3ba6dc5ab4e2ba0',
    'b971c7d5c9faa8acff2c6a0256f1af1adaebaff9a1c3dece385c1e3210adaa5a',
  ],
  [
    10,
    '444',
    'b9daddf384999e8542344322eb9e24158d0e75a804835a44c0087185d2c0caba',
    '16271b4bf010a5c5e2aafb55b24a5568c23aa1b339c25c0e127064463310341e',
  ],
  [
    12,
    '420',
    'f0c6fc635484281dd9d50256d342ec222fbc223e1e6c16518118583341419166',
    'b482f8d905310cc23fde30885835f779cef67cc92b884df5bd5cc2d0c8f0ef48',
  ],
  [
    12,
    '444',
    '1554cbd3631c6ac3c6b8ca7aa7f21754a1a61b653b3c93da508f9ab61c02ea62',
    'ad1379869ceff7e40515945432419c8bb482e73fb97a4b0df15e062670e708a4',
  ],
] as const)(
  'matches independent %i-bit lossy %s decoding with late alpha and partial bands',
  async (bitDepth, chromaSubsampling, colorHash, alphaHash) => {
    const width = 133,
      height = 139
    const samples = Uint16Array.from({ length: width * height * 4 }, (_, i) =>
      i % 4 === 3 && i < width * 4 * 75 ? 65535 : i * 1031 + ((i * 17) ^ (i >>> 3)),
    )
    const image = Image.fromRaw(samples, { width, height, format: 'rgba16' })
    const options = {
      bitDepth,
      chromaSubsampling,
      quality: 78,
      effort: 2,
      ...(chromaSubsampling === '444' ? { alpha: 64 } : {}),
    }
    const output = image.avif(options)
    const bytes = await output.toUint8Array()
    const profile = bitDepth === 12 ? 2 : chromaSubsampling === '444' ? 1 : 0
    const expected = { bitDepth, chromaSubsampling, codecProfile: profile, hasAlpha: true }
    expect(await output.metadata()).toMatchObject(expected)
    expect(await (await Image.open(bytes)).metadata()).toMatchObject(expected)
    const { codedImages } = await inspectAvifBitstreams(new MemorySource(bytes))
    expect(codedImages).toHaveLength(2)
    for (const item of codedImages) {
      const alpha = item.role === 'alpha'
      expect(item.configurationMatchesSequence).toBe(true)
      expect(item.sequence).toMatchObject({
        bitDepth,
        chromaSubsampling: alpha ? '400' : chromaSubsampling,
        fullRange: true,
      })
      const frame = parseAv1FrameObus(item.sequence, item.obus)
      expect(frame.header.codedLossless).toBe(alpha && !options.alpha)
      const decoded = decodeRestrictedAv1Intra(item.sequence, frame)
      expect(nativeHash(decoded, alpha)).toBe(alpha ? alphaHash : colorHash)
    }
  },
)

it.each([10, 12] as const)(
  'retains low bits in %i-bit monochrome and both chroma modes',
  async (bitDepth) => {
    const width = 64,
      height = 32
    const gray = Uint16Array.from({ length: width * height }, (_, i) =>
      i % width < 32 ? 32780 : 33014,
    )
    const rgb = Uint16Array.from(
      { length: gray.length * 3 },
      (_, i) => gray[Math.floor(i / 3)] ?? 0,
    )
    const expected = bitDepth === 10 ? [512, 515] : [2048, 2063]
    for (const chroma of ['400', '420', '444'] as const) {
      const mono = chroma === '400'
      const image = Image.fromRaw(mono ? gray : rgb, {
        width,
        height,
        format: mono ? 'gray16' : 'rgb16',
      })
      const options = {
        bitDepth,
        quality: 100,
        chromaSubsampling: chroma === '444' ? '444' : '420',
      } as const
      const output = image.avif(options)
      const bytes = await output.toUint8Array()
      const reduced = image.to8Bit()
      expect((await reduced.toRaw()).data.every((v) => v === 128)).toBe(true)
      expect(bytes).not.toEqual(await reduced.avif(options).toUint8Array())
      expect(await output.metadata()).toMatchObject({ bitDepth, chromaSubsampling: chroma })
      const [item] = (await inspectAvifBitstreams(new MemorySource(bytes))).codedImages
      if (!item) throw new Error('Missing color plane')
      expect(item.sequence.monochrome).toBe(mono)
      const frame = parseAv1FrameObus(item.sequence, item.obus)
      expect(frame.header.baseQuantizer).toBe(1)
      const decoded = decodeRestrictedAv1Intra(item.sequence, frame)
      expect([decoded.y[0], decoded.y[32]]).toEqual(expected)
      // Sharp/libheif aligns samples to the high bits of each 16-bit channel.
      const raw = await sharp(bytes).toColourspace('rgb16').raw({ depth: 'ushort' }).toBuffer()
      const samples = new Uint16Array(raw.buffer, raw.byteOffset, raw.length / 2)
      expect([samples[0] ?? 0, samples[96] ?? 0].map((v) => v >>> (16 - bitDepth))).toEqual(
        expected,
      )
    }
  },
)

it('writes 12-bit screen colors, cached palette entries and modular chroma deltas', async () => {
  const width = 131,
    height = 69
  const colors = [
    [65535, 0, 0, 0],
    [0, 65535, 0, 775],
    [0, 0, 65535, 16505],
    [65535, 65535, 65535, 65535],
    [0, 0, 0, 65362],
    [65535, 65535, 0, 65535],
    [0, 65535, 65535, 256],
    [65535, 0, 65535, 16256],
  ]
  const data = new Uint16Array(width * height * 4)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const color = colors[((x >> 1) + (y >> 2) * 3) % 8]
      if (!color) throw new Error('Missing palette entry')
      data.set(color, (y * width + x) * 4)
    }
  const file = await Image.fromRaw(data, { width, height, format: 'rgba16' })
    .avif({ bitDepth: 12, chromaSubsampling: '444', quality: 78, effort: 2, alpha: 78 })
    .toUint8Array()
  const { codedImages } = await inspectAvifBitstreams(new MemorySource(file))
  expect(codedImages).toHaveLength(2)
  for (const item of codedImages) {
    const frame = parseAv1FrameObus(item.sequence, item.obus)
    expect(frame.header.allowScreenContentTools).toBe(true)
    const decoded = decodeRestrictedAv1Intra(item.sequence, frame)
    const alpha = item.role === 'alpha'
    expect(nativeHash(decoded, alpha)).toBe(
      alpha
        ? '55d29c239baa9bf8789312af100bc42e3fc07bbb36a088160d860e29952b22ce'
        : '3e7df5ed07e1a10df63708691ef060036d519d73218576db054544d3e42fb448',
    )
  }
})

it.each([10, 12] as const)(
  'matches equivalent inputs and flattening on %i-bit lossy 4:4:4 grids',
  async (bitDepth) => {
    const width = 65,
      height = 13
    const rgba = Uint8Array.from({ length: width * height * 4 }, (_, i) =>
      i % 4 === 3 ? 0 : i * 37,
    )
    const high = Image.fromRaw(
      Uint16Array.from(rgba, (v) => v * 257),
      { width, height, format: 'rgba16' },
    )
    const low = Image.fromRaw(rgba, { width, height, format: 'rgba8' })
    const options = { bitDepth, tileSize: 64, quality: 92, alpha: 78 }
    expect(await high.avif(options).toUint8Array()).toEqual(await low.avif(options).toUint8Array())
    const solid = Image.fromRaw(
      Uint16Array.from({ length: width * height * 3 }, (_, i) => ((i % 3) + 1) * 17 * 257),
      { width, height, format: 'rgb16' },
    )
    const flattened = await high.avif({ ...options, background: '#112233' }).toUint8Array()
    expect(flattened).toEqual(await solid.avif(options).toUint8Array())
    const { codedImages, grid } = await inspectAvifBitstreams(new MemorySource(flattened))
    expect(grid).toMatchObject({ rows: 1, columns: 2 })
    expect(codedImages).toHaveLength(2)
    expect(
      codedImages.every(
        (i) => i.sequence.bitDepth === bitDepth && i.sequence.chromaSubsampling === '444',
      ),
    ).toBe(true)
  },
)

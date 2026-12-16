import { readFileSync } from 'node:fs'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { parseAv1FrameObus } from '../src/codecs/av1-frame.ts'
import { decodeRestrictedAv1Intra } from '../src/codecs/av1-intra.ts'
import { inspectAvifBitstreams } from '../src/codecs/avif.ts'
import {
  encodeHdrAvif,
  type GainMapRenderedBlock,
  openGainMapImage,
  writeHdrAvif,
} from '../src/hdr/index.ts'
import { MemorySource } from '../src/source.ts'
import { nativeHash } from './avif-native-hash.ts'
import { Image } from './image-library.ts'

const width = 96,
  height = 34
const colors = [
  [0, 0, 0],
  [1, 1, 1],
  [4, 4, 4],
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
]
const data = Float32Array.from({ length: width * height * 4 }, (_, i) => {
  const x = Math.floor(i / 4) % width
  return i % 4 === 3 ? x / (width - 1) : (colors[x >> 4]?.[i % 4] ?? 0)
})
const input = { width, height, data, pixelFormat: 'rgbaf32', primaries: 'rec2020' } as const

// Active YUV and alpha planes independently decoded by FFmpeg with libaom-av1
// and libdav1d. Sampled luma checks cover black, 203 and 812 cd/m² and R, G, B.
it.each([
  [
    'pq',
    10,
    '420',
    [1, 594, 746, 156, 403, 35],
    '8ea398488d01c8e0acf1e8a76add5034ca2c8b69e0d7d62971c706591c5f7b0c',
  ],
  [
    'pq',
    12,
    '444',
    [1, 2378, 2986, 626, 1612, 141],
    '268266aa82030770fdc1de1235ef0cb310128f0315c01b234506cdbf12bb0b88',
  ],
  [
    'hlg',
    10,
    '444',
    [1, 767, 990, 213, 529, 51],
    '8929acf3a7e64ecbe7a5290ef221bf149436db16664241938826d69b9ae3f733',
  ],
  [
    'hlg',
    12,
    '420',
    [1, 3070, 3965, 854, 2117, 204],
    'd4112711d38d45abdc1836bad2e2a8146caa2980a3529188d282475f6353bde2',
  ],
] as const)(
  'writes Rec. 2020 %s at %i bits with %s chroma and straight alpha',
  async (transfer, bitDepth, chromaSubsampling, levels, hash) => {
    const bytes = await encodeHdrAvif(input, {
      transfer,
      bitDepth,
      chromaSubsampling,
      quality: 100,
      contentLightLevel: { maxCLL: 1000, maxFALL: 400 },
    })
    const image = await Image.open(bytes)
    const transferCharacteristics = transfer === 'pq' ? 16 : 18
    await expect(image.metadata()).resolves.toMatchObject({
      width,
      height,
      bitDepth,
      chromaSubsampling,
      hasAlpha: true,
      colorProfile: {
        kind: 'nclx',
        primaries: 9,
        transferCharacteristics,
        matrixCoefficients: 9,
        fullRange: true,
      },
    })
    const { codedImages } = await inspectAvifBitstreams(new MemorySource(bytes))
    expect(codedImages.map((item) => item.role)).toEqual(['color', 'alpha'])
    const clli = Buffer.from(bytes).indexOf('clli')
    expect(clli).toBeGreaterThan(0)
    expect([...bytes.subarray(clli + 4, clli + 8)]).toEqual([3, 232, 1, 144])
    for (const item of codedImages) {
      expect(item.configurationMatchesSequence).toBe(true)
      const frame = decodeRestrictedAv1Intra(
        item.sequence,
        parseAv1FrameObus(item.sequence, item.obus),
      )
      const metadata = item.obus.find((obu) => obu.type === 5)
      if (item.role === 'color') {
        expect(item.sequence).toMatchObject({
          colorPrimaries: 9,
          transferCharacteristics,
          matrixCoefficients: 9,
          fullRange: true,
        })
        expect(metadata?.payload).toEqual(Uint8Array.of(1, 3, 232, 1, 144, 128))
        expect(nativeHash(frame, false)).toBe(hash)
        expect(levels.map((_, i) => frame.y[i * 16 + 7])).toEqual(levels)
      } else {
        expect(metadata).toBeUndefined()
        const maximum = (1 << bitDepth) - 1
        expect([...frame.y.subarray(0, width)]).toEqual(
          Array.from({ length: width }, (_, x) => Math.round((x * maximum) / (width - 1))),
        )
      }
    }
    const { info } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true })
    expect(info).toMatchObject({ width, height, channels: 4 })
    const raw = await image.toRaw()
    expect(raw.data.length).toBe(width * height * 4)
    expect(raw.data[3]).toBe(0)
    expect(raw.data[width * 4 - 1]).toBe(255)
  },
)

const block = (y: number, rows: number, release: () => void): GainMapRenderedBlock => {
  const stride = width * 4 + 3
  const padded = new Float32Array(stride * rows).fill(NaN)
  for (let row = 0; row < rows; row++) {
    const offset = (y + row) * width * 4
    padded.set(data.subarray(offset, offset + width * 4), row * stride)
  }
  return {
    x: 0,
    y,
    width,
    height: rows,
    stride,
    data: padded,
    pixelFormat: 'rgbaf32',
    colorSemantics: {
      family: 'rgb',
      primaries: 'display-p3',
      transfer: { kind: 'linear' },
      matrix: 'identity',
      range: 'full',
      alpha: 'straight',
      provenance: 'container-signaled',
    },
    release,
  }
}

it('preserves output across padded block boundaries and compensating changes in exposure', async () => {
  let released = 0
  const release = () => {
    released++
  }
  const blocks = [block(0, 3, release), block(3, 16, release), block(19, 15, release)]
  const result = await encodeHdrAvif({ width, height, blocks })
  expect(released).toBe(3)
  const p3 = { ...input, primaries: 'display-p3' } as const
  expect(result).toEqual(await encodeHdrAvif(p3))
  expect(result).toEqual(
    await encodeHdrAvif(
      { ...p3, data: data.map((v, i) => (i % 4 === 3 ? v : v * 2)) },
      { referenceWhiteNits: 101.5 },
    ),
  )
  expect(result).not.toEqual(await encodeHdrAvif(input))
})

it('encodes transformed JPEG gain map radiance directly and through the block API', async () => {
  const source = await openGainMapImage(
    readFileSync('benchmark/corpus/files/hdr-surgery-synthetic-dual.jpg'),
  )
  try {
    const image = source.resize({ width: 64, height: 32 })
    const displayBoost = 4
    const bytes = await image.hdrAvif({ displayBoost })
    expect(bytes).toEqual(
      await encodeHdrAvif({ width: 64, height: 32, blocks: image.render({ displayBoost }) }),
    )
    await expect((await Image.open(bytes)).metadata()).resolves.toMatchObject({
      width: 64,
      height: 32,
      bitDepth: 10,
      chromaSubsampling: '444',
      colorProfile: { transferCharacteristics: 16 },
    })
  } finally {
    source.close()
  }
})

it('rejects truncated or inconsistent rows, releases them and aborts the sink', async () => {
  let released = 0,
    aborted = 0
  const release = () => {
    released++
  }
  const first = block(0, 1, release)
  const sink = {
    async write() {
      throw Error('unexpected write')
    },
    async close() {
      throw Error('unexpected close')
    },
    async abort() {
      aborted++
    },
  }
  for (const blocks of [
    [first],
    [first, first],
    [{ ...first, stride: 1 }],
    [{ ...first, data: new Float32Array(4) }],
    [{ ...first, data: new Float32Array(width * 4).fill(NaN) }],
    [{ ...first, data: new Float32Array(width * 4).fill(1.1) }],
  ]) {
    await expect(writeHdrAvif(sink, { width, height, blocks })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
  }
  expect(released).toBe(7)
  expect(aborted).toBe(6)
})

it('validates light levels and limits before consuming rows, and honors cancellation', async () => {
  for (const options of [
    { referenceWhiteNits: 0 },
    { transfer: 'hlg', referenceWhiteNits: 1001 },
    { quality: 101 },
    { contentLightLevel: { maxCLL: 10, maxFALL: 20 } },
    { maxOutputBytes: 0 },
  ] as const) {
    const blocks = {
      [Symbol.iterator](): Iterator<GainMapRenderedBlock> {
        throw Error('consumed rows')
      },
    }
    await expect(encodeHdrAvif({ width, height, blocks }, options)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
  }
  await expect(encodeHdrAvif(input, { imageLimits: { maxPixels: 12 } })).rejects.toMatchObject({
    code: 'LIMIT_EXCEEDED',
  })
  await expect(encodeHdrAvif(input, { maxOutputBytes: 16 })).rejects.toMatchObject({
    code: 'LIMIT_EXCEEDED',
  })
  await expect(encodeHdrAvif(input, { signal: AbortSignal.abort() })).rejects.toMatchObject({
    name: 'AbortError',
  })
})

it('applies AVIF size limits before reading a large float source', async () => {
  const blocks = {
    [Symbol.iterator](): Iterator<GainMapRenderedBlock> {
      throw Error('consumed rows')
    },
  }
  await expect(encodeHdrAvif({ width: 4097, height, blocks })).rejects.toMatchObject({
    code: 'UNSUPPORTED_OPERATION',
  })
  await expect(
    encodeHdrAvif(
      { width, height, blocks },
      { imageLimits: { maxDecodedBytes: width * height * 5 } },
    ),
  ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
})

it('rounds straight alpha at the requested depth without intermediate rounding', async () => {
  const values = Float32Array.from([0, 0.00049, 0.00342, 0.09922, 0.5, 0.99951, 1])
  const data = Float32Array.from({ length: 4 * values.length }, (_, i) =>
    i % 4 === 3 ? (values[i >> 2] ?? 0) : 0.7,
  )
  for (const bitDepth of [10, 12] as const) {
    const bytes = await encodeHdrAvif(
      { ...input, data, width: values.length, height: 1 },
      { bitDepth },
    )
    const { codedImages } = await inspectAvifBitstreams(new MemorySource(bytes))
    const item = codedImages.find((item) => item.role === 'alpha')
    if (!item) throw Error('Missing alpha')
    const frame = decodeRestrictedAv1Intra(
      item.sequence,
      parseAv1FrameObus(item.sequence, item.obus),
    )
    expect([...frame.y.subarray(0, values.length)]).toEqual(
      Array.from(values, (a) => Math.round(a * ((1 << bitDepth) - 1))),
    )
  }
})

// FFmpeg 7.1.5, packed RGB separated into gbrpf32le planes. zscale with
// pin=bt709 or smpte432, tin=linear, min=gbr, rin=full, p=bt2020,
// t=smpte2084, m=bt2020nc, r=full, npl=203, then format=yuv444p12le.
// Test chromatic inputs as neutral patches cannot detect a missing gamut conversion.
it.each([
  [
    'srgb',
    [
      [1534, 1712, 2486],
      [2176, 1647, 1873],
      [996, 2757, 2177],
    ],
  ],
  [
    'display-p3',
    [
      [1409, 1299, 2624],
      [2101, 1420, 1789],
      [1023, 2765, 2179],
    ],
  ],
] as const)(
  'matches zscale for linear %s primaries converted to 12-bit Rec. 2020 PQ',
  async (primaries, patches) => {
    const bytes = await encodeHdrAvif({ ...input, primaries }, { quality: 100, bitDepth: 12 })
    const { codedImages } = await inspectAvifBitstreams(new MemorySource(bytes))
    const item = codedImages.find((item) => item.role === 'color')
    if (!item) throw Error('Missing color')
    const frame = decodeRestrictedAv1Intra(
      item.sequence,
      parseAv1FrameObus(item.sequence, item.obus),
    )
    for (const [index, [y, u, v]] of patches.entries()) {
      const x = 16 * (3 + index) + 7
      expect(Math.abs((frame.y[x] ?? NaN) - y)).toBeLessThanOrEqual(1)
      expect(Math.abs((frame.u[x] ?? NaN) - u)).toBeLessThanOrEqual(1)
      expect(Math.abs((frame.v[x] ?? NaN) - v)).toBeLessThanOrEqual(1)
    }
  },
)

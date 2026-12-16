import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'

import { avifCorpusDirectory } from '../benchmark/avif/corpus.ts'
import { avifHighBitExpandedFixtures } from '../benchmark/avif/high-bit-expanded-fixtures.ts'
import {
  av1ToRgbaRegion,
  decodeAv1FilteredRows,
  decodeRestrictedAv1Intra,
  estimateAv1FilteredRowWorkingBytes,
} from '../src/codecs/av1-intra.ts'
import { avifCodec, inspectAvifBitstreams } from '../src/codecs/avif.ts'
import { applyAlphaRegion, parseCodedImageFrame } from '../src/codecs/avif-decode.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { MemorySource } from '../src/source.ts'

const fixture = async (file: string) =>
  new MemorySource(await readFile(join(avifCorpusDirectory, file)))

it.each([
  'libaom-lossy-multitile-yuv420-256x256.avif',
  'rav1e-segmentation-q60-512x512.avif',
  'diagnostic-baby-ffmpeg-crf45-yuv444.avif',
  'fox.profile2.8bpc.yuv422.avif',
])('matches full reconstruction at every rolling filter boundary for %s', async (file) => {
  const inspection = await inspectAvifBitstreams(await fixture(file))
  const coded = inspection.codedImages[0]
  if (!coded) throw new Error('Missing AVIF color item')
  const frame = parseCodedImageFrame(coded, defaultImageLimits)
  const sequence = coded.sequence
  const reference = decodeRestrictedAv1Intra(sequence, frame)
  const expected = createHash('sha256')
  const actual = createHash('sha256')
  const planes = new Set<ArrayBufferLike>()
  let y = 3
  for (const band of decodeAv1FilteredRows(sequence, frame)) {
    planes.add(band.frame.y.buffer)
    expect(band.frame.y.byteLength).toBeLessThan(reference.y.byteLength)
    while (y < reference.height) {
      const height = Math.min(32, reference.height - y)
      if (y + height > band.end) break
      const region = { x: 1, y, width: reference.width - 1, height }
      expected.update(av1ToRgbaRegion(sequence, reference, region, inspection.nclx))
      actual.update(av1ToRgbaRegion(sequence, band.frame, region, inspection.nclx))
      y += height
    }
  }
  expect(y).toBe(reference.height)
  expect(planes.size).toBe(1)
  expect(actual.digest('hex')).toBe(expected.digest('hex'))
})

it('bounds 4K filter storage by superblock rows across tile boundaries', async () => {
  const input = await fixture('libavif-bounded-filtered-yuv420-3840x2160.avif')
  const coded = (await inspectAvifBitstreams(input)).codedImages[0]
  if (!coded) throw new Error('Missing AVIF color item')
  const frame = parseCodedImageFrame(coded, defaultImageLimits)
  const estimate = (height: number) =>
    estimateAv1FilteredRowWorkingBytes(coded.sequence, {
      header: { ...frame.header, frameHeight: height },
      tiles: frame.tiles.map((tile) => ({
        ...tile,
        miRowStart: tile.miRowStart * (height / coded.height),
        miRowEnd: tile.miRowEnd * (height / coded.height),
      })),
    })
  expect(estimate(coded.height)).toBeLessThan(10 * 1024 * 1024)
  expect(estimate(coded.height * 2)).toBe(estimate(coded.height))
})

// Crop hashes from the reference decoder before enabling high-depth strips.
it.each([
  [
    'ms-bbb-alpha-inverted.avif',
    'rgba8',
    'f024b36ea0ccd8f6b5b0c9a780462c78cac512af1ad7b060fb67bccd38883a6a',
  ],
  [
    'linku-plum-10bpc-alpha-full.avif',
    'rgba8',
    '25e8e79b5bde873162485923ccf441a566939d374055be2b09d07c59c4f86354',
  ],
  [
    'linku-plum-10bpc-alpha-full.avif',
    'rgba16',
    '52c44fb82f9997cd530bdc06c59f9cdf584a3171300c112fcec5536058a045be',
  ],
])('keeps color and alpha aligned for an odd crop in %s at %s', async (file, format, expected) => {
  const source = await fixture(file)
  const decoder = await avifCodec.createDecoder?.(
    source,
    defaultImageLimits,
    format === 'rgba16' ? { colorOutput: 'preserve' } : {},
  )
  if (!decoder) throw new Error('Missing AVIF decoder')
  const hash = createHash('sha256')
  const heights: number[] = []
  const buffers = new Set<ArrayBufferLike>()
  for await (const block of decoder.decode({ x: 77, y: 219, width: 127, height: 99 })) {
    expect(block.format).toBe(format)
    expect(block.stride).toBe(127 * (format === 'rgba16' ? 8 : 4))
    expect(block.data.byteLength).toBe(block.height * block.stride)
    heights.push(block.height)
    buffers.add(block.data.buffer)
    hash.update(block.data)
    block.release?.()
    if (heights.length === 4) break
  }
  expect(heights).toEqual([32, 32, 32, 3])
  expect(buffers.size).toBe(1)
  expect(hash.digest('hex')).toBe(expected)
})

it('checks the last tile even after previous tile rows were emitted', async () => {
  const input = await fixture('libaom-lossy-multitile-yuv420-256x256.avif')
  const coded = (await inspectAvifBitstreams(input)).codedImages[0]
  if (!coded) throw new Error('Missing AVIF color item')
  const frame = parseCodedImageFrame(coded, defaultImageLimits)
  const tiles = frame.tiles.slice()
  const last = tiles.pop()
  if (!last) throw new Error('Missing AV1 tile')
  const data = new Uint8Array(last.data.length + 1)
  data.set(last.data)
  data[data.length - 1] = 1
  tiles.push({ ...last, data })
  const rows = decodeAv1FilteredRows(coded.sequence, { ...frame, tiles })
  expect(rows.next().done).toBe(false)
  expect(() => Array.from(rows)).toThrow(/AV1 tile trailing padding/)
})

it.for(avifHighBitExpandedFixtures.filter((item) => item.file.startsWith('restoration-matrix-')))(
  'matches the native 12-bit YUV oracle across strip and unit edges for $file',
  async ({ file, width, height, chromaSubsampling, nativeYuvSha256 }) => {
    const coded = (await inspectAvifBitstreams(await fixture(file))).codedImages[0]
    if (!coded) throw new Error('Missing AVIF color item')
    const frame = parseCodedImageFrame(coded, defaultImageLimits)
    const chromaWidth = chromaSubsampling === '444' ? width : Math.ceil(width / 2)
    const sy = chromaSubsampling === '420' ? 1 : 0
    const chromaHeight = Math.ceil(height / (1 << sy))
    const ySize = width * height
    const uvSize = chromaWidth * chromaHeight
    const samples = Buffer.alloc((ySize + 2 * uvSize) * 2)
    let first = 0
    for (const { frame: band, end } of decodeAv1FilteredRows(coded.sequence, frame)) {
      expect(band.y).toBeInstanceOf(Uint16Array)
      for (const [data, stride, origin, w, shift, start] of [
        [band.y, band.yStride, band.yOrigin, width, 0, 0],
        [band.u, band.chromaStride, band.chromaYOrigin, chromaWidth, sy, ySize],
        [band.v, band.chromaStride, band.chromaYOrigin, chromaWidth, sy, ySize + uvSize],
      ] as const) {
        for (let y = first >> shift; y < Math.ceil(end / (1 << shift)); y++) {
          let source = (y - (origin ?? 0)) * stride
          let target = (start + y * w) * 2
          for (let x = 0; x < w; x++, target += 2)
            samples.writeUInt16LE(data[source++] ?? 0, target)
        }
      }
      first = end
    }
    expect(first).toBe(height)
    expect(createHash('sha256').update(samples).digest('hex')).toBe(nativeYuvSha256)
  },
)

it('accounts for native output once while synchronizing color and alpha', async () => {
  const input = await fixture('linku-plum-10bpc-alpha-full.avif')
  const { codedImages } = await inspectAvifBitstreams(input)
  const color = codedImages.find((item) => item.role === 'color')
  const alpha = codedImages.find((item) => item.role === 'alpha')
  if (!color || !alpha) throw new Error('Missing AVIF source')
  const parsed = parseCodedImageFrame(color, defaultImageLimits)
  const alphaBytes = estimateAv1FilteredRowWorkingBytes(
    alpha.sequence,
    parseCodedImageFrame(alpha, defaultImageLimits),
    0,
  )
  const display = estimateAv1FilteredRowWorkingBytes(color.sequence, parsed)
  const native = estimateAv1FilteredRowWorkingBytes(color.sequence, parsed, 8)
  expect(native - display).toBe(color.width * 32 * 4)
  expect(native + alphaBytes).toBeLessThan(16 * 1024 * 1024)
})

it('expands every full and limited range alpha sample after a nonzero strip origin', async () => {
  const input = await fixture('alpha-full-12bpc-64x48.avif')
  const coded = (await inspectAvifBitstreams(input)).codedImages.find(
    (item) => item.role === 'alpha',
  )
  if (!coded) throw new Error('Missing AVIF alpha')
  const base = decodeRestrictedAv1Intra(
    coded.sequence,
    parseCodedImageFrame(coded, defaultImageLimits),
  )
  for (const bitDepth of [8, 10, 12] as const) {
    const width = 1 << bitDepth
    const y = bitDepth === 8 ? new Uint8Array(width) : new Uint16Array(width)
    for (let x = 0; x < width; x++) y[x] = x
    const frame = { ...base, width, y, yOrigin: 8, yStride: width }
    for (const fullRange of [true, false]) {
      const sequence = { ...coded.sequence, bitDepth, fullRange }
      const pixels = new Uint8Array(width * 4)
      const expected = new Uint8Array(width * 4)
      const scale = 1 << (bitDepth - 8)
      for (let x = 0; x < width; x++) {
        const value = fullRange ? x / (width - 1) : (x / scale - 16) / 219
        expected[x * 4 + 3] = Math.max(0, Math.min(255, Math.round(value * 255)))
      }
      applyAlphaRegion(
        pixels,
        { x: 0, y: 8, width, height: 1 },
        { coded: { ...coded, sequence }, frame },
        false,
      )
      expect(pixels).toEqual(expected)
    }
  }
})

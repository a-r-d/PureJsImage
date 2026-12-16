import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'

import { avifCorpusDirectory } from '../benchmark/avif/corpus.ts'
import {
  av1ToRgbaRegion,
  decodeAv1FilteredRows,
  decodeRestrictedAv1Intra,
  estimateAv1FilteredRowWorkingBytes,
} from '../src/codecs/av1-intra.ts'
import { avifCodec, inspectAvifBitstreams } from '../src/codecs/avif.ts'
import { parseCodedImageFrame } from '../src/codecs/avif-decode.ts'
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

it('keeps 4K color and alpha aligned for an odd crop with a partial last block', async () => {
  const source = await fixture('ms-bbb-alpha-inverted.avif')
  const decoder = await avifCodec.createDecoder?.(source, defaultImageLimits)
  if (!decoder) throw new Error('Missing AVIF decoder')
  const hash = createHash('sha256')
  const heights: number[] = []
  const buffers = new Set<ArrayBufferLike>()
  for await (const block of decoder.decode({ x: 77, y: 219, width: 127, height: 99 })) {
    heights.push(block.height)
    buffers.add(block.data.buffer)
    hash.update(block.data)
    block.release?.()
    if (heights.length === 4) break
  }
  expect(heights).toEqual([32, 32, 32, 3])
  expect(buffers.size).toBe(1)
  // Hash from the full-frame reference decoder.
  expect(hash.digest('hex')).toBe(
    'f024b36ea0ccd8f6b5b0c9a780462c78cac512af1ad7b060fb67bccd38883a6a',
  )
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

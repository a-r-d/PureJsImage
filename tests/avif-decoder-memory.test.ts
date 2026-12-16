import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'

import { avifCorpusDirectory } from '../benchmark/avif/corpus.ts'
import { avifPostFilterFixtures } from '../benchmark/avif/post-filter-fixtures.ts'
import {
  decodeRestrictedAv1Intra,
  estimateRestrictedAv1RowWorkingBytes,
  estimateRestrictedAv1WorkingBytes,
  supportsRestrictedAv1IntraRows,
} from '../src/codecs/av1-intra.ts'
import { avifCodec, inspectAvifBitstreams } from '../src/codecs/avif.ts'
import { parseCodedImageFrame } from '../src/codecs/avif-decode.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { MemorySource } from '../src/source.ts'

const readFrame = async (file: string) => {
  const input = await readFile(join(avifCorpusDirectory, file))
  const inspection = await inspectAvifBitstreams(new MemorySource(input))
  const coded = inspection.codedImages.find((item) => item.role === 'color')
  if (!coded) throw new Error('Missing AVIF color item')
  return { sequence: coded.sequence, frame: parseCodedImageFrame(coded, defaultImageLimits) }
}

it('bounds filter-free entropy and palette storage independently of frame height', async () => {
  const { sequence, frame } = await readFrame('bounded-row-lossless-64x192.avif')
  const tile = frame.tiles[0]
  if (!tile) throw new Error('Missing AV1 tile')
  const bytes = (height: number) => {
    const resized = {
      header: {
        ...frame.header,
        frameHeight: height,
        renderHeight: height,
        allowScreenContentTools: true,
      },
      tiles: [{ ...tile, miRowEnd: height / 4 }],
    }
    expect(supportsRestrictedAv1IntraRows(resized)).toBe(true)
    return estimateRestrictedAv1RowWorkingBytes(sequence, resized)
  }
  expect(bytes(8192)).toBe(bytes(4096))
})

it('keeps 4K screen-content reconstruction and entropy below 20 MiB', async () => {
  const { sequence, frame } = await readFrame('ms-bbb-4k.avif')
  expect(frame.header.allowIntrabc).toBe(true)
  expect(estimateRestrictedAv1WorkingBytes(sequence, frame)).toBeLessThan(20 * 1024 * 1024)
})

it('retains deblocking maps for segment deltas only with a nonzero luma base', async () => {
  const { frame } = await readFrame('bounded-row-lossless-64x192.avif')
  const header = {
    ...frame.header,
    baseQuantizer: 64,
    codedLossless: false,
    allLossless: false,
    loopFilterDeltaEnabled: true,
    loopFilterRefDeltas: [-1],
    segmentation: {
      enabled: true,
      lastActiveId: 1,
      preSkip: true,
      featureEnabled: [[], [false, true]],
      featureData: [[], [0, 20]],
    },
  }
  expect(supportsRestrictedAv1IntraRows({ ...frame, header })).toBe(true)
  const enabled = { ...header, loopFilterLevels: [1, 0, 0, 0] }
  expect(supportsRestrictedAv1IntraRows({ ...frame, header: enabled })).toBe(false)
  expect(
    supportsRestrictedAv1IntraRows({
      ...frame,
      header: { ...enabled, segmentation: frame.header.segmentation },
    }),
  ).toBe(true)
})

it('rebuilds filter maps after partial acceleration and context wraparound', async () => {
  const fixture = avifPostFilterFixtures.find(({ id }) => id === 'kodak-full-frame')
  if (!fixture) throw new Error('Missing filtered AVIF fixture')
  const { sequence, frame } = await readFrame(fixture.file)
  let calls = 0
  const decoded = decodeRestrictedAv1Intra(sequence, frame, undefined, undefined, (_, state) => {
    if (!state) throw new Error('Missing filter state')
    return () => {
      calls++
      state.skips.fill(1)
      state.cdefIndices.fill(0)
      state.verticalDeblockComplete = true
      state.restoration[0].types.fill(1)
      for (const widths of state.transformWidths) widths.fill(64)
      return calls === 1
    }
  })
  expect(calls).toBe(2)
  expect(
    createHash('sha256').update(decoded.y).update(decoded.u).update(decoded.v).digest('hex'),
  ).toBe(fixture.yuvSha256)
})

it('recycles released RGBA bands while preserving retained blocks and partial rows', async () => {
  const input = await readFile(join(avifCorpusDirectory, 'post-filter-deblock-96x74.avif'))
  const decoder = await avifCodec.createDecoder?.(new MemorySource(input), defaultImageLimits)
  if (!decoder) throw new Error('Missing AVIF decoder')
  const region = { x: 9, y: 3, width: 77, height: 69 }
  const retained = []
  for await (const block of decoder.decode(region)) retained.push(block)
  expect(retained.map((block) => block.height)).toEqual([32, 32, 5])
  expect(new Set(retained.map((block) => block.data.buffer)).size).toBe(3)
  const storage = new Set<ArrayBufferLike>()
  let index = 0
  for await (const block of decoder.decode(region)) {
    expect(block.data).toEqual(retained[index++]?.data)
    expect(block.data.byteLength).toBe(region.width * block.height * 4)
    storage.add(block.data.buffer)
    block.release?.()
  }
  expect(index).toBe(3)
  expect(storage.size).toBe(1)
})

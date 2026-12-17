import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { openTiffDocument } from '../src/codecs/tiff.ts'
import type { ScientificDataset, ScientificPlaneReadRequest } from '../src/scientific/dataset.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { scnReader } from '../src/scientific/readers/scn.ts'
import { tiffReader } from '../src/scientific/readers/tiff.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

const bytes = (name: string) => readFileSync(`tests/fixtures/scientific-containers/${name}.scn`)
const context = (data: Uint8Array) => ({
  primary: { id: 'slide', name: 'test.scn', source: new MemorySource(data) },
})
const open = (name: string) =>
  new ScientificReaderRegistry([tiffReader, scnReader]).open(context(bytes(name)))
const changed = (name: string, from: string, to: string) => {
  const data = bytes(name)
  const offset = data.indexOf(from)
  if (offset < 0 || from.length !== to.length) throw new Error('Invalid SCN fixture edit')
  data.write(to, offset)
  return context(data)
}
const read = async (
  dataset: ScientificDataset,
  options: Partial<ScientificPlaneReadRequest> = {},
) => {
  const { x = 0, y = 0, width = 2, height = 1 } = options
  const values: number[] = []
  for await (const block of dataset.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: [],
    width,
    height,
    ...options,
  })) {
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    const { channels, sampleType } = block.format
    for (let row = 0; row < block.height; row++)
      for (let i = 0; i < block.width * channels; i++)
        values[((block.y + row - y) * width + block.x - x) * channels + i] =
          sampleType === 'uint16'
            ? view.getUint16(row * block.stride + i * 2)
            : view.getUint8(row * block.stride + i)
    block.release?.()
  }
  return values
}

describe('Leica SCN', () => {
  it('maps each XML view independently when IFD order differs from region and level order', async () => {
    const doc = await open('areas')
    expect(doc.reader.id).toBe('purejsimage/scn')
    expect(doc.datasets.map(({ id, name }) => [id, name])).toEqual([
      ['region-0', 'Left'],
      ['region-1', 'Right'],
      ['macro', 'Overview'],
    ])
    const left = await doc.openDataset('region-0')
    expect(left.descriptor).toMatchObject({
      sampleType: 'uint8',
      components: [{ kind: 'red' }, { kind: 'green' }, { kind: 'blue' }],
      axes: [
        {
          id: 'x',
          length: 20,
          unit: 'µm',
          coordinates: { origin: 2.3, step: 0.5 },
          calibration: { resourceId: 'slide' },
        },
        { id: 'y', length: 18, unit: 'µm', coordinates: { origin: 4.1, step: 0.5 } },
      ],
      metadata: {
        scn: {
          kind: 'region',
          objective: '20',
          illumination: 'brightfield',
          levels: [{ ifds: [3] }, { ifds: [2] }],
        },
      },
    })
    expect(left.descriptor.levels[1]).toMatchObject({
      axisLengths: [
        { axisId: 'x', length: 10 },
        { axisId: 'y', length: 9 },
      ],
      axisCoordinates: [
        { coordinates: { origin: 2.3, step: 1 } },
        { coordinates: { origin: 4.1, step: 1 } },
      ],
    })
    expect(await read(left)).toEqual([1, 2, 3, 4, 5, 6])
    expect(await read(left, { resolutionLevel: 1 })).toEqual([51, 52, 53, 54, 55, 56])
    expect(await read(await doc.openDataset('region-1'))).toEqual([101, 102, 103, 104, 105, 106])
    expect(await read(await doc.openDataset('macro'))).toEqual([151, 152, 153, 154, 155, 156])
    await expect(read(left, { resolutionLevel: 1, x: 9 })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    await expect(read(left, { signal: AbortSignal.abort() })).rejects.toMatchObject({
      name: 'AbortError',
    })
  })

  it('reads only the selected tile from a large range source', async () => {
    const data = bytes('areas')
    const source = new MemorySource(data)
    const tiff = await openTiffDocument(source)
    const offsets = await tiff.topLevelDirectories[3]?.getTag(324)
    if (offsets?.kind !== 'bigints') throw new Error('Expected BigTIFF tile offsets')
    const tileStarts = offsets.values.map(Number)
    const reads: number[] = []
    const tracked: ImageSource = {
      size: 5_000_000_000,
      read(offset, length, options) {
        for (const [index, start] of tileStarts.entries())
          if (offset < start + 768 && offset + length > start) reads.push(index)
        return source.read(offset, length, options)
      },
    }
    const doc = await new ScientificReaderRegistry([scnReader]).open({
      primary: { source: tracked, id: 'slide', name: 'slide.scn' },
      probeLimits: { maxTotalBytes: 2048, maxTotalReads: 4 },
    })
    expect(reads).toEqual([])
    const dataset = await doc.openDataset('region-0')
    expect(await read(dataset, { x: 16, y: 16 })).toEqual([161, 162, 163, 164, 165, 166])
    expect([...new Set(reads)]).toEqual([3])
  })

  it('uses explicit channel and Z coordinates for big-endian 16-bit planes', async () => {
    const doc = await open('channels')
    const dataset = await doc.openDataset('region-0')
    expect(dataset.descriptor.axes.slice(2)).toMatchObject([
      {
        id: 'channel',
        entries: [
          { name: 'Blue', color: 255 },
          { name: 'Green', color: 65280 },
        ],
      },
      { id: 'z', length: 2, unit: 'µm', coordinates: { origin: 0, step: 0.4 } },
    ])
    expect(dataset.descriptor.sampleType).toBe('uint16')
    for (const z of [0, 1])
      for (const c of [0, 1]) {
        const fixedIndices = [
          { axisId: 'z', index: z },
          { axisId: 'channel', index: c },
        ]
        const first = (z + 1) * 1000 + (c + 1) * 10
        expect(await read(dataset, { fixedIndices })).toEqual([first, first + 3])
      }
    await expect(read(dataset)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('agrees with libtiff at a four-tile JPEG boundary and keeps both macro images', async () => {
    const doc = await open('tiles')
    expect(doc.datasets.map(({ id }) => id)).toEqual(['region-0', 'macro', 'macro-1'])
    const sample = await read(await doc.openDataset('region-0'), {
      x: 14,
      y: 15,
      width: 4,
      height: 3,
    })
    // libtiff TIFFReadTile, JPEGCOLORMODE_RGB, synthetic 4:4:4 JPEG tiles.
    const reference = [
      101, 129, 153, 104, 130, 155, 110, 130, 157, 112, 132, 159, 102, 134, 155, 105, 136, 157, 110,
      136, 159, 113, 137, 161, 103, 138, 158, 107, 139, 160, 113, 139, 162, 115, 141, 164,
    ]
    expect(sample).toHaveLength(reference.length)
    for (const [index, value] of reference.entries())
      expect(Math.abs((sample[index] ?? NaN) - value)).toBeLessThanOrEqual(2)
    expect(await read(await doc.openDataset('macro-1'))).toEqual([24, 26])
  })

  it('requires a resource hint, tiled IFD and recognized SCN XML namespace', async () => {
    const primary = context(bytes('areas')).primary
    expect((await scnReader.probe({ primary: { ...primary, name: 'other.tif' } })).confidence).toBe(
      0,
    )
    const unrecognized = changed('areas', '2010/10/01', '2010/12/31')
    expect((await scnReader.probe(unrecognized)).confidence).toBe(0)
    await expect(scnReader.open(unrecognized)).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
    const oversized = bytes('areas')
    oversized.writeBigUInt64LE(513n, 16)
    expect((await scnReader.probe(context(oversized))).confidence).toBe(0)
    const rotated = bytes('areas')
    // First IFD has six tags before Orientation.
    rotated.writeUInt16LE(6, 16 + 8 + 6 * 20 + 12)
    await expect(scnReader.open(context(rotated))).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
  })

  it.each([
    ['areas', 'ifd="1"', 'ifd="0"', 'INVALID_INPUT'],
    ['areas', 'ifd="1"', 'ifd="9"', 'INVALID_INPUT'],
    ['areas', 'sizeX="10"', 'sizeX="11"', 'INVALID_INPUT'],
    ['areas', 'r="1"', 'r="9"', 'UNSUPPORTED_OPERATION'],
    ['channels', 'c="1" z="1"', 'c="0" z="1"', 'INVALID_INPUT'],
    ['channels', 'c="1" z="1"', 'c="1" t="1"', 'UNSUPPORTED_OPERATION'],
    ['channels', 'c="1" z="1"', 'c="8" z="1"', 'UNSUPPORTED_OPERATION'],
    ['channels', 'index="1"', 'index="0"', 'INVALID_INPUT'],
  ])('rejects ambiguous XML in %s when %s becomes %s', async (name, from, to, code) => {
    await expect(scnReader.open(changed(name, from, to))).rejects.toMatchObject({ code })
  })
})

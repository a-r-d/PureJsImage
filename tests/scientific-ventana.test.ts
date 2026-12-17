import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset, ScientificPlaneReadRequest } from '../src/scientific/dataset.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { tiffReader } from '../src/scientific/readers/tiff.ts'
import { ventanaReader } from '../src/scientific/readers/ventana.ts'
import { MemorySource } from '../src/source.ts'

// Synthetic DP 200 profile. The TIFF has three 16-pixel columns but the
// AOI uses only two. Frames in the second row are numbered right to left.
// Store raw X and Y as red and green to make seam placement observable.
const fixture = () => readFileSync('tests/fixtures/scientific-containers/joints.bif')
const registry = new ScientificReaderRegistry([tiffReader, ventanaReader])
const context = (bytes: Uint8Array, name = 'slide.bif') => ({
  primary: { id: 'input', name, source: new MemorySource(bytes) },
})
const changed = (from: string, to: string) => {
  const bytes = fixture()
  const at = bytes.indexOf(from)
  if (at < 0 || from.length !== to.length) throw new Error('Invalid Ventana fixture edit')
  bytes.write(to, at)
  return context(bytes)
}
const read = async (
  dataset: ScientificDataset,
  region: Partial<ScientificPlaneReadRequest> = {},
) => {
  const { x = 0, y = 0, width = 2, height = 1 } = region
  const channels = dataset.descriptor.components.length
  const output = new Uint8Array(width * height * channels)
  const seen = new Set<number>()
  for await (const block of dataset.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: [],
    width,
    height,
    ...region,
  })) {
    for (let j = 0; j < block.height; j++) {
      const start = (block.y + j - y) * width + block.x - x
      for (let i = 0; i < block.width; i++) seen.add(start + i)
      output.set(
        block.data.subarray(j * block.stride, j * block.stride + block.width * channels),
        start * channels,
      )
    }
    block.release?.()
  }
  expect(seen.size).toBe(width * height)
  return [...output]
}

describe('Ventana BIF', () => {
  it('requires XMP and a BIF hint for automatic detection', async () => {
    expect((await registry.detect(context(fixture()))).reader.id).toBe('purejsimage/ventana')
    expect((await registry.detect(context(fixture(), 'plain.tif'))).reader.id).toBe(
      'purejsimage/tiff',
    )
    expect((await registry.detect(changed('Magnification', 'MagnificatioX'))).reader.id).toBe(
      'purejsimage/tiff',
    )
    const raw = fixture()
    raw.writeUInt16LE(701, 16 + 8 + 11 * 20)
    expect((await ventanaReader.probe(context(raw))).confidence).toBe(0)
    await expect(ventanaReader.open(context(raw))).rejects.toThrow('XMP')
  })
  it('maps out-of-order levels and keeps associated images separate', async () => {
    const doc = await registry.open(context(fixture()))
    expect(doc.datasets.map((d) => d.id)).toEqual(['pyramid', 'macro', 'probability'])
    expect(doc.metadata.ventana).toMatchObject({
      columns: 2,
      rows: 2,
      overlap: [4],
      spacing: 0.25,
      magnification: 40,
    })
    const data = await doc.openDataset('pyramid')
    expect(data.descriptor.axes).toMatchObject([
      { id: 'x', length: 28, unit: 'µm', coordinates: { step: 0.25 } },
      { id: 'y', length: 32, unit: 'µm', coordinates: { step: 0.25 } },
    ])
    expect(data.descriptor.levels[1]).toMatchObject({
      axisLengths: [
        { axisId: 'x', length: 14 },
        { axisId: 'y', length: 16 },
      ],
      axisCoordinates: [
        { axisId: 'x', coordinates: { step: 0.5 } },
        { axisId: 'y', coordinates: { step: 0.5 } },
      ],
    })
    expect(await read(data)).toEqual([0, 0, 40, 1, 0, 40])
    expect(await read(await doc.openDataset('macro'))).toEqual([0, 0, 90, 1, 0, 90])
    expect(await read(await doc.openDataset('probability'))).toEqual([150, 151])
  })
  it('splits repeated strips at their midpoint and clips the unscanned column at both levels', async () => {
    const data = await (await registry.open(context(fixture()))).openDataset('pyramid')
    expect(await read(data, { x: 13, y: 15, width: 2, height: 2 })).toEqual([
      13, 15, 40, 18, 15, 40, 13, 16, 40, 18, 16, 40,
    ])
    expect(await read(data, { x: 6, y: 12, width: 3, resolutionLevel: 1 })).toEqual([
      6, 12, 70, 9, 12, 70, 10, 12, 70,
    ])
    expect(await read(data, { x: 26, y: 31 })).toEqual([30, 31, 40, 31, 31, 40])
    expect(await read(data, { x: 12, resolutionLevel: 1 })).toEqual([14, 0, 70, 15, 0, 70])
    await expect(read(data, { x: 27 })).rejects.toThrow()
  })
  it('does not fetch padded tiles or unrelated level pixels to read a stitched crop', async () => {
    const bytes = fixture()
    const ranges: number[][] = []
    const source = {
      size: bytes.length,
      async read(offset: number, length: number) {
        ranges.push([offset, offset + length])
        return bytes.subarray(offset, offset + length)
      },
    }
    const doc = await ventanaReader.open({ primary: { id: 'slide', source } })
    ranges.length = 0
    expect(await read(await doc.openDataset('pyramid'), { x: 13, y: 1 })).toEqual([
      13, 1, 40, 18, 1, 40,
    ])
    for (const [lo, hi] of [
      [1160, 2696],
      [4592, 7664],
    ] as const)
      expect(ranges.every(([a = 0, b = 0]) => b <= lo || a >= hi)).toBe(true)
  })
  it('declines ambiguous registration, drift, incomplete grids and inconsistent XML', async () => {
    for (const [from, to] of [
      ['DP 200', 'DP 600'],
      ['Z-layers="1"', 'Z-layers="2"'],
      ['Method="None"', 'Method="Warp"'],
      ['Direction="LEFT"', 'Direction="DOWN"'],
      ['FlagJoined="1"', 'FlagJoined="0"'],
      ['Confidence="100"', 'Confidence="099"'],
      ['OverlapY="0"', 'OverlapY="1"'],
      ['OverlapX="4"', 'OverlapX="3"'],
      ['Tile1="4"', 'Tile1="1"'],
      ['OriginX="0"', 'OriginX="1"'],
      ['NumCols="2"', 'NumCols="3"'],
      ['XY="1,1"', 'XY="0,0"'],
      ['AOIIndex="0"', 'AOIIndex="1"'],
      ['level=1', 'level=0'],
      ['mag=20', 'mag=21'],
      ['ScanRes="0.25"', 'ScanRes="0.20"'],
    ] as const)
      await expect(ventanaReader.open(changed(from, to))).rejects.toThrow()
    await expect(
      ventanaReader.open({ ...context(fixture()), signal: AbortSignal.abort() }),
    ).rejects.toThrow()
  })
})

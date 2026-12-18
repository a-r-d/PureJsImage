import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { pcidskReader } from '../src/geo/readers/pcidsk.ts'
import { MemorySource } from '../src/source.ts'
import { pciBytes } from './helpers/pcidsk.ts'

const open = (bytes: Uint8Array) =>
  pcidskReader.open({ primary: { id: 'test.pix', source: new MemorySource(bytes) } })
async function read(
  doc: Awaited<ReturnType<typeof open>>,
  sourceBands: number[],
  x: number,
  y: number,
  width: number,
  height: number,
  signal?: AbortSignal,
) {
  const ds = await doc.openDataset('grid')
  const view = ds.createView({
    levelId: ds.descriptor.primaryLevelId,
    spatialDimensions: ['x', 'y'],
    nonSpatial: [],
    sourceBands,
  })
  const result = new Uint8Array(width * height * sourceBands.length)
  for await (const t of view.readPixelRegion({
    region: { x, y, width, height },
    ...(signal ? { signal } : {}),
  })) {
    try {
      for (let row = 0; row < t.height; row++) {
        const start = ((t.y + row - y) * width + t.x - x) * sourceBands.length
        for (let i = 0; i < t.width * sourceBands.length; i++)
          result[start + i] = Number(t.data[row * t.rowStrideElements + i])
      }
    } finally {
      t.release()
    }
  }
  return result
}
function edit(data: Uint8Array, p: number, text: string) {
  data.set(new TextEncoder().encode(text), p)
  return data
}

describe('PCIDSK', () => {
  for (const layout of ['BAND', 'TILEV1', 'TILEV2', 'TILEV2-WIDE'] as const) {
    it(`reads ${layout} windows, including the last row and column`, async () => {
      const doc = await open(pciBytes(layout))
      const ds = await doc.openDataset('grid')
      expect(ds.descriptor.grid.pixelToWorld).toEqual([2, 0, 500000, 0, -3, 4100000])
      expect(ds.descriptor.grid.noData.kind).toBe('none')
      expect(ds.descriptor.formatEvidence?.projection).toBe('UTM    11   E000')
      expect(ds.descriptor.levels[0]?.storage?.byteOrder).toBe('not-applicable')
      expect(ds.descriptor.levels[0]?.storage?.organization).toBe(
        layout === 'BAND' ? 'contiguous' : 'tiled',
      )
      expect(await read(doc, [0], 30, 31, 4, 3)).toEqual(
        Uint8Array.of(50, 57, 64, 71, 61, 68, 75, 82, 72, 79, 86, 93),
      )
      expect(await read(doc, [0], 64, 64, 1, 1)).toEqual(Uint8Array.of(149))
      // Rasterio 1.5.2 read the synthetic files independently.
      expect(
        createHash('sha256')
          .update(await read(doc, [0], 0, 0, 65, 65))
          .digest('hex'),
      ).toBe('42b3df98b9e8175c4dd072a6dea89f5953255d8c832e9b28b1de5eacc01874d0')
      await expect(read(doc, [1], 0, 0, 1, 1)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    })
  }
  it('keeps planes contiguous without sector padding and honors selected band order', async () => {
    const four = await open(pciBytes('BAND', 4))
    expect(await read(four, [3, 1, 2, 0], 64, 64, 1, 1)).toEqual(Uint8Array.of(206, 168, 187, 149))
    const doc = await open(pciBytes('BAND', 3))
    const ds = await doc.openDataset('grid')
    expect(ds.descriptor.bands.map((b) => b.name)).toEqual(['band-1', 'band-2', 'band-3'])
    expect(await read(doc, [2, 0], 61, 62, 4, 3)).toEqual(
      Uint8Array.of(
        144,
        106,
        151,
        113,
        158,
        120,
        165,
        127,
        155,
        117,
        162,
        124,
        169,
        131,
        176,
        138,
        166,
        128,
        173,
        135,
        180,
        142,
        187,
        149,
      ),
    )
  })
  it('reads one tile for a corner pixel and stops on cancellation', async () => {
    const b = pciBytes('TILEV2')
    const ranges: number[][] = []
    const doc = await pcidskReader.open({
      primary: {
        id: 'test',
        source: {
          size: b.length,
          async read(p, n) {
            ranges.push([p, n])
            return b.subarray(p, p + n)
          },
        },
      },
    })
    const before = ranges.length
    expect(await read(doc, [0], 64, 64, 1, 1)).toEqual(Uint8Array.of(149))
    await expect(read(doc, [0], 1, 1, 2, 2, AbortSignal.abort())).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(ranges.slice(before)).toEqual([[9216, 1024]])
  })
  it('checks block ownership, chain cycles, overlapping segments and truncated pages', async () => {
    const directory = 7168
    const cycle = edit(pciBytes('TILEV1'), directory + 512 + 20, '       0')
    const wrong = edit(pciBytes('TILEV1'), directory + 512 + 12, '       1')
    const beyond = pciBytes('TILEV2')
    new DataView(beyond.buffer).setUint32(directory + 588, 4, true)
    const badTile = pciBytes('TILEV2')
    new DataView(badTile.buffer).setUint32(9216 + 8192, 10, true)
    const overlap = edit(pciBytes('TILEV2'), 1536 + 32 + 12, '          5')
    for (const bad of [cycle, wrong, beyond, badTile, overlap, pciBytes('TILEV2').subarray(0, -1)])
      await expect(open(bad)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })
  it('limits layer sizes before allocating a page map', async () => {
    const huge = pciBytes('TILEV2-WIDE')
    new DataView(huge.buffer).setBigUint64(7168 + 522, 2147483649n, true)
    await expect(open(huge)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })
  it('rejects unsupported layouts, sample types, compression and missing values', async () => {
    const badPage = pciBytes('TILEV2')
    new DataView(badPage.buffer).setUint32(7168 + 14, 8193, true)
    const sparse = pciBytes('TILEV2')
    new DataView(sparse.buffer).setUint32(9216 + 8192 + 8, 0, true)
    const constant = pciBytes('TILEV2')
    const index = 9216 + 8192
    const table = new DataView(constant.buffer, index)
    table.setBigInt64(0, -1n, true)
    table.setUint32(8, 0x07070707, true)
    for (const file of [
      edit(pciBytes('BAND'), 360, 'PIXEL   '),
      edit(pciBytes('BAND'), 512 + 160, '16U'),
      edit(pciBytes('TILEV2'), 512 + 64, 'x.tif '),
      edit(pciBytes('TILEV2'), 512 + 257, '1'),
      edit(pciBytes('TILEV2'), 7168 + 530 + 20, 'RLE '),
      edit(pciBytes('TILEV2'), 7168 + 530 + 28, '\x01'),
      badPage,
      sparse,
      constant,
      sparse.subarray(0, index + 9 * 12),
    ])
      await expect(open(file)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
  })
  it('does not assign a transform when the georeference is missing, skewed or malformed', async () => {
    await expect(open(edit(pciBytes('TILEV1'), 1536, 'D'))).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
    await expect(
      open(edit(pciBytes('TILEV1'), 3072 + 212 + 52, '1'.padStart(26))),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    await expect(open(edit(pciBytes('TILEV1'), 3072 + 212, 'x'))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
  })
})

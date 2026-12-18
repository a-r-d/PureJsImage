import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { hfaReader } from '../src/geo/readers/hfa.ts'
import { MemorySource } from '../src/source.ts'

function fixture(type = 'uint8') {
  return readFileSync(`tests/fixtures/geo/synthetic-hfa-${type}.img`)
}

const open = (bytes: Uint8Array) =>
  hfaReader.open({ primary: { id: 'test.img', source: new MemorySource(bytes) } })

async function crop(
  doc: Awaited<ReturnType<typeof open>>,
  x: number,
  y: number,
  signal?: AbortSignal,
) {
  const ds = await doc.openDataset('grid')
  const view = ds.createView({
    levelId: ds.descriptor.primaryLevelId,
    spatialDimensions: ['x', 'y'],
    nonSpatial: [],
    sourceBands: [0],
  })
  const output = new Float64Array(12).fill(NaN)
  for await (const tile of view.readPixelRegion({
    region: { x, y, width: 4, height: 3 },
    ...(signal ? { signal } : {}),
  })) {
    try {
      for (let j = 0; j < tile.height; j++)
        for (let i = 0; i < tile.width; i++)
          output[(tile.y - y + j) * 4 + tile.x - x + i] = Number(
            tile.data[j * tile.rowStrideElements + i],
          )
    } finally {
      tile.release()
    }
  }
  return Array.from(output)
}

describe('ERDAS IMAGINE', () => {
  it.each(['uint8', 'int32', 'float32'])(
    'reads %s across four compressed blocks and the padded edge',
    async (type) => {
      const doc = await open(fixture(type))
      const { grid, sampleType } = (await doc.openDataset('grid')).descriptor
      expect(sampleType).toBe(type)
      expect(grid.pixelToWorld).toEqual([2, 0, 500000, 0, -3, 4900000])
      expect(grid.noData).toEqual(
        type === 'uint8' ? { kind: 'scalar', value: 7 } : { kind: 'none' },
      )
      const native = (n: number) =>
        type === 'uint8' ? n : type === 'int32' ? n - 20 : (n - 20) / 4
      expect(await crop(doc, 30, 30)).toEqual(
        [8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13].map(native),
      )
      expect(await crop(doc, 71, 32)).toEqual(
        [17, 18, 18, 18, 19, 20, 20, 20, 21, 22, 22, 22].map(native),
      )
    },
  )

  it('fetches the selected block once and preserves the no-data sample', async () => {
    const bytes = fixture()
    const ranges: number[][] = []
    const doc = await hfaReader.open({
      primary: {
        id: 'test.img',
        source: {
          size: bytes.length,
          async read(x, n) {
            ranges.push([x, n])
            return bytes.subarray(x, x + n)
          },
        },
      },
    })
    expect(ranges.every(([x = 0, n = 0]) => x + n <= 4775 || x >= 5628)).toBe(true)
    const before = ranges.length
    expect(await crop(doc, 8, 2)).toEqual([5, 5, 5, 5, 7, 7, 7, 7, 9, 9, 9, 9])
    await expect(crop(doc, 30, 30, AbortSignal.abort())).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(ranges.slice(before)).toEqual([[4775, 269]])
  })

  it('checks directory cycles, dictionary definitions and layer types', async () => {
    const loop = fixture()
    const root = loop.readUInt32LE(loop.readUInt32LE(16) + 8)
    loop.writeUInt32LE(root, root)
    await expect(open(loop)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    const dict = fixture()
    dict[dict.indexOf('1:lwidth,1:lheight') + 2] = 100
    await expect(open(dict)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    const layer = fixture()
    layer.writeUInt16LE(12, 4599 + 10)
    await expect(open(layer)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    const large = fixture()
    large.writeUInt32LE(1048576, 4599 + 12)
    await expect(open(large)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })

  it('rejects broken pointers and contradictory pixel centers', async () => {
    const table = fixture()
    table.writeUInt32LE(1, 3930 + 18)
    await expect(open(table)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    const marker = fixture()
    marker.writeUInt32LE(2, 4747 + 8)
    await expect(open(marker)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    const map = fixture()
    map.writeDoubleLE(0, 5756 + 48)
    await expect(open(map)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
  })

  it('rejects invalid tile extents, unsupported external blocks and corrupt runs on access', async () => {
    const block = fixture()
    block.writeUInt32LE(block.length, 3930 + 22 + 2)
    await expect(crop(await open(block), 0, 0)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    const external = fixture()
    external.writeUInt16LE(1, 3930 + 22)
    await expect(crop(await open(external), 0, 0)).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
    const run = fixture()
    run[4775 + 13] = 0
    await expect(crop(await open(run), 0, 0)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    const extent = fixture()
    extent.writeUInt32LE(0xffffffff, 4775 + 8)
    await expect(crop(await open(extent), 0, 0)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })
})

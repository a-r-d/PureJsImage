import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { nitfReader } from '../src/geo/readers/nitf.ts'
import { MemorySource } from '../src/source.ts'

const bytes = readFileSync('tests/fixtures/geo/synthetic-NC.ntf')
const multiple = readFileSync('tests/fixtures/geo/synthetic-images.ntf')
const open = (data: Uint8Array) =>
  nitfReader.open({ primary: { id: 'input', source: new MemorySource(data) } })
function change(at: number, s: string) {
  const data = Buffer.from(bytes)
  data.write(s, at)
  return data
}

describe('NITF 2.1', () => {
  it('keeps SAR I and Q separate when all four reported corners coincide', async () => {
    const doc = await open(readFileSync('tests/fixtures/geo/synthetic-iq.ntf'))
    expect(doc.datasets).toEqual([])
    const ds = await doc.pixelSpace?.openDataset('image-1')
    if (!ds) throw Error('Missing SAR samples')
    expect(ds.descriptor.components.map((c) => c.id)).toEqual(['I', 'Q'])
    const samples: number[] = []
    for await (const block of ds.readPlane({
      displayAxes: ['x', 'y'],
      fixedIndices: [],
      x: 2,
      y: 1,
      width: 2,
      height: 2,
    })) {
      const data = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
      for (let i = 0; i < data.byteLength; i += 4) samples.push(data.getFloat32(i))
    }
    expect(samples).toEqual([3.75, -7.5, 4.75, -8.5, 8.75, -12.5, 9.75, -13.5])
  })

  it('reads a region crossing two planar RGB blocks and converts geographic centers to edges', async () => {
    const ranges: number[][] = []
    const doc = await nitfReader.open({
      primary: {
        id: 'test',
        source: {
          size: bytes.length,
          async read(p, n) {
            ranges.push([p, n])
            return bytes.subarray(p, p + n)
          },
        },
      },
    })
    const ds = await doc.openDataset('grid')
    expect(ds.descriptor.grid.pixelToWorld).toEqual([
      1 / 3600,
      0,
      10 - 1 / 7200,
      0,
      -1 / 3600,
      35 + 1 / 7200,
    ])
    expect(ds.descriptor.bands.map((b) => b.colorInterpretation)).toEqual(['red', 'green', 'blue'])
    const view = ds.createView({
      levelId: ds.descriptor.primaryLevelId,
      spatialDimensions: ['x', 'y'],
      nonSpatial: [],
      sourceBands: [2, 0],
    })
    const result: number[] = []
    const before = ranges.length
    for await (const t of view.readPixelRegion({ region: { x: 14, y: 2, width: 4, height: 1 } })) {
      result.push(...Array.from(t.data, Number))
      t.release()
    }
    expect(result).toEqual([146, 18, 147, 19, 148, 20, 149, 21])
    expect(ranges.slice(before)).toEqual([
      [929, 768],
      [1697, 768],
    ])
  })

  it('checks each unregistered image against Rasterio including JPEG and JPEG 2000', async () => {
    const doc = await open(multiple)
    expect(doc.datasets).toEqual([])
    await expect(doc.openDataset('grid')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect(doc.pixelSpace?.datasets.map((d) => d.id)).toEqual(['image-1', 'image-2', 'image-3'])
    for (const id of ['image-1', 'image-2', 'image-3']) {
      const ds = await doc.pixelSpace?.openDataset(id)
      if (!ds) throw Error('Missing segment')
      const hash = createHash('sha256')
      for await (const t of ds.readPlane({ displayAxes: ['x', 'y'], fixedIndices: [] }))
        hash.update(t.data)
      expect(hash.digest('hex')).toBe(
        id === 'image-2'
          ? 'c262f8dcdc6445a041146ef7a9903d4939622d2a25067bdcc90b9cd191fa7793'
          : '36e6d80f80efad4867fa0bf99b56943904eaf5d907c8467e9eba2dd4581f4174',
      )
    }
  })

  it('rejects malformed segment lengths, block counts and nondecimal fields', async () => {
    await expect(open(bytes.subarray(0, bytes.length - 1))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    await expect(open(change(363, '999999'))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(open(change(369, '0000001535'))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(open(change(bytes.indexOf('B00020001') + 1, '0003'))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    await expect(open(change(404 + 333, '-'))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })
  it('does not guess from unsupported compression, coordinate layouts or encryption', async () => {
    for (const input of [
      change(8, '1'),
      change(296, '1'),
      change(404 + 290, '1'),
      change(bytes.indexOf('NC3R'), 'C1'),
      change(404 + 371, 'U'),
    ])
      await expect(open(input)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    const south = bytes.indexOf('345945N0100000E')
    await expect(open(change(south, '345945N0100001E'))).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
    await expect(open(change(south, '349945N'))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })
})

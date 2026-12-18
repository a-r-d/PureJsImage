import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { bagReader } from '../src/geo/readers/bag.ts'
import { MemorySource } from '../src/source.ts'

const source = readFileSync('tests/fixtures/geo/synthetic-grid.bag')
function context(bytes: Uint8Array = source) {
  return { primary: { id: 'grid', source: new MemorySource(bytes) } }
}
function replace(before: string, after: string) {
  const bytes = Buffer.from(source)
  const p = bytes.indexOf(before)
  if (p < 0 || before.length !== after.length) throw Error('Invalid synthetic BAG modification')
  bytes.write(after, p)
  return context(bytes)
}

describe('Bathymetric Attributed Grid', () => {
  it('keeps point coordinates and three independent no-data values across compressed chunks', async () => {
    const doc = await bagReader.open(context())
    try {
      const ds = await doc.openDataset('grid')
      const { bands, grid, primaryLevelId } = ds.descriptor
      expect(grid.pixelRegistration).toBe('pixel-is-point')
      expect(grid.pixelToWorld).toEqual([2, 0, 100, 0, -3, 209])
      expect(grid.noData).toEqual({ kind: 'components', values: [1e6, 1e6, 0] })
      expect(bands.map((b) => [b.name, b.noData, b.unit])).toEqual([
        ['elevation', 1e6, 'm'],
        ['uncertainty', 1e6, 'm'],
        ['nominal_elevation', 0, 'm'],
      ])
      // Rasterio reads these 3 x 2 windows from the same synthetic file.
      const expected = [
        [-11.5, 1e6, -13.5, -6.5, -7.5, -8.5],
        [1.375, 1.5, 1.625, 0.75, 0.875, 1e6],
        [31, 32, 33, 0, 27, 28],
      ]
      for (const [index, samples] of expected.entries()) {
        const view = ds.createView({
          levelId: primaryLevelId,
          spatialDimensions: ['x', 'y'],
          nonSpatial: [],
          sourceBands: [index],
        })
        const values: number[] = []
        for await (const tile of view.readPixelRegion({
          region: { x: 1, y: 1, width: 3, height: 2 },
        })) {
          values.push(...Array.from(tile.data, Number))
          tile.release()
        }
        expect(values).toEqual(samples)
      }
    } finally {
      await doc.close?.()
    }
  })
  it('reports a stale northeast extent without moving the southwest node', async () => {
    const doc = await bagReader.open(replace('108,209', '105,203'))
    expect(doc.datasets[0]?.diagnostics.map((d) => d.code)).toContain('source-bounds-differ')
    expect(doc.datasets[0]?.descriptor.grid.pixelToWorld).toEqual([2, 0, 100, 0, -3, 209])
    await doc.close?.()
  })
  it('rejects invalid axis sizes, invalid spacing and unsupported registration', async () => {
    await expect(
      bagReader.open(replace('dimensionSize>5', 'dimensionSize>7')),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(bagReader.open(replace('value>3', 'value>0'))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    await expect(bagReader.open(replace('>point<', '> area<'))).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
    await expect(bagReader.open(replace('1.4.0', '2.0.0'))).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
  })
  it('requires a BAG root in the HDF5 probe and respects cancellation', async () => {
    expect((await bagReader.probe(context())).confidence).toBeGreaterThan(0)
    expect((await bagReader.probe(replace('BAG_root', 'XYZ_root'))).confidence).toBe(0)
    expect((await bagReader.probe(context(new Uint8Array(8)))).confidence).toBe(0)
    await expect(
      bagReader.open({ ...context(), signal: AbortSignal.abort() }),
    ).rejects.toMatchObject({ name: 'AbortError' })
  })
})

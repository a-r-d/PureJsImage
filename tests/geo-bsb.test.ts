import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { bsbReader, renderBsbRgba } from '../src/geo/readers/bsb.ts'
import type { GeoRasterDocument } from '../src/geo/readers/index.ts'
import { MemorySource } from '../src/source.ts'
import { chartBytes } from './helpers/bsb.ts'

const open = (b: Uint8Array) =>
  bsbReader.open({ primary: { id: 'chart.kap', source: new MemorySource(b) } })
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
async function read(
  doc: GeoRasterDocument,
  x = 0,
  y = 0,
  width = 300,
  height = 130,
  signal?: AbortSignal,
) {
  const ds = doc.pixelSpace
    ? await doc.pixelSpace.openDataset('palette')
    : (await doc.openDataset('grid')).scientificDataset
  const values = new Uint8Array(width * height)
  for await (const t of ds.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: [],
    x,
    y,
    width,
    height,
    ...(signal ? { signal } : {}),
  })) {
    try {
      expect([t.x, t.width, t.height]).toEqual([x, width, 1])
      values.set(t.data, (t.y - y) * width)
    } finally {
      t.release?.()
    }
  }
  return values
}

function replace(bytes: Uint8Array, text: string, change: string) {
  const i = new TextDecoder().decode(bytes.subarray(0, bytes.indexOf(26))).indexOf(text)
  if (i < 0 || text.length !== change.length) throw Error('Invalid fixture edit')
  bytes.set(new TextEncoder().encode(change), i)
  return bytes
}

describe('BSB nautical charts', () => {
  // Rasterio 1.5.2 independently decoded all six synthetic files.
  for (const layout of ['pixel', 'conic', 'transverse'] as const)
    for (const indexed of [true, false]) {
      it(`reads ${layout} with indexedRows=${indexed} and keeps indices separate from color`, async () => {
        const doc = await open(chartBytes(layout, indexed))
        expect(doc.metadata.indexedRows).toBe(indexed)
        if (layout === 'pixel') {
          expect(doc.datasets).toEqual([])
          expect(doc.metadata.controlPoints).toBeUndefined()
          await expect(doc.openDataset('grid')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
        } else {
          const d = (await doc.openDataset('grid')).descriptor
          expect(doc.pixelSpace).toBeUndefined()
          expect(d.spatialReference.state).toBe('unknown')
          expect(d.diagnostics.some((v) => v.code === 'bsb-affine-fit')).toBe(true)
          expect(d.bands[0]).toMatchObject({ categorical: true, colorInterpretation: 'palette' })
          const affine =
            layout === 'conic'
              ? [
                  642.9404246614894, 0, -96762.53391155294, 0, -1712.1559449993974,
                  -3346110.7187684504,
                ]
              : [
                  1.9222508146721247, 0, -1.9222508146721247, 0.00014378812937778174,
                  -8.63527441541582, 6542677.720298907,
                ]
          for (const [i, v] of affine.entries()) expect(d.grid.pixelToWorld[i]).toBeCloseTo(v, 7)
          expect(doc.metadata.controlPoints).toHaveLength(layout === 'conic' ? 4 : 3)
          if (layout === 'conic') expect(doc.metadata.maxResidualMetres).toBeGreaterThan(100)
          else expect(doc.metadata.maxResidualMetres).toBeLessThan(1e-6)
        }
        const a = await read(doc)
        expect(sha(a)).toBe('60f41f17f4e0b7ade98fcc20ca9af136686cdddf5d082d3f20275f6b4cc22e55')
        expect(sha(renderBsbRgba(doc, a))).toBe(
          '15b5ad501e3bdc736c823b4d4964ecfbc250cc32d267b1c467944ecc4187cd18',
        )
        expect(await read(doc, 295, 126, 5, 3)).toEqual(
          Uint8Array.of(0, 1, 1, 2, 0, 2, 1, 1, 2, 0, 0, 1, 1, 2, 0),
        )
        expect(await read(doc, 299, 129, 1, 1)).toEqual(Uint8Array.of(0))
        expect(() => renderBsbRgba(doc, Uint8Array.of(3))).toThrow(/Missing BSB color/)
      })
    }
  it('reads only the requested indexed row after opening and respects aborts', async () => {
    const data = chartBytes('conic')
    const spans: number[][] = []
    const doc = await bsbReader.open({
      primary: {
        id: 'chart',
        source: {
          size: data.length,
          async read(p, n) {
            spans.push([p, n])
            return data.subarray(p, p + n)
          },
        },
      },
    })
    spans.length = 0
    await read(doc, 280, 129, 1, 1)
    await expect(read(doc, 0, 0, 1, 1, AbortSignal.abort())).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(spans).toEqual([[data.length - 131 * 4 - 8, 8]])
  })
  it('rejects invalid indices, run lengths, row numbers, padding and broken offsets', async () => {
    for (const [delta, value] of [
      [0, 2],
      [1, 0x80],
      [1, 0xc2],
      [2, 40],
      [2, 38],
      [6, 0x10],
    ] as const) {
      const b = chartBytes('conic')
      b[b.indexOf(26) + 3 + delta] = value
      await expect(read(await open(b), 0, 0, 1, 1)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
    const broken = chartBytes('pixel')
    new DataView(broken.buffer).setUint32(broken.length - 130 * 4, 0)
    const overflow = chartBytes('pixel', false)
    overflow.fill(128, overflow.indexOf(26) + 3, overflow.indexOf(26) + 10)
    for (const b of [
      broken,
      overflow,
      chartBytes('conic', false).slice(0, -1),
      replace(chartBytes('pixel'), 'RGB/2', 'RGB/3'),
      replace(chartBytes('conic'), 'IFM/3', 'IFM/7'),
      replace(chartBytes('transverse'), '1,130,58', '1,001,58'),
    ]) {
      await expect(open(b)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
  })
  it('does not assign a grid for unsupported versions or projections', async () => {
    for (const b of [
      replace(chartBytes('conic'), 'VER/3.0', 'VER/1.1'),
      replace(chartBytes('conic'), 'PC=LE', 'PC=ZZ'),
      replace(chartBytes('transverse'), 'GD=WGS84', 'GD=NAD27'),
      replace(chartBytes('transverse'), 'P2=1', 'P2=2'),
      replace(chartBytes('transverse'), '18.01', '28.01'),
    ]) {
      await expect(open(b)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    }
  })
})

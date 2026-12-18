import { describe, expect, it } from 'vitest'
import { type TiledRaster, tiledRasterDocument } from '../src/geo/readers/tiled-raster.ts'
import type { ScientificDataset } from '../src/scientific/dataset.ts'
import { MemorySource } from '../src/source.ts'

const reader = {
  id: 'test/tiled',
  version: '1.0.0',
  format: 'Synthetic tiles',
  extensions: [],
  mediaTypes: [],
  capabilities: {},
}
const context = { primary: { id: 'tiles', source: new MemorySource(new Uint8Array(1)) } }
const types = {
  uint8: { bytes: 1, set: (v: DataView, o: number, n: number) => v.setUint8(o, n) },
  uint16: { bytes: 2, set: (v: DataView, o: number, n: number) => v.setUint16(o, n) },
  int32: { bytes: 4, set: (v: DataView, o: number, n: number) => v.setInt32(o, n) },
  float32: { bytes: 4, set: (v: DataView, o: number, n: number) => v.setFloat32(o, n) },
  float64: { bytes: 8, set: (v: DataView, o: number, n: number) => v.setFloat64(o, n) },
} as const
const get = {
  uint8: (v: DataView, o: number) => v.getUint8(o),
  uint16: (v: DataView, o: number) => v.getUint16(o),
  int32: (v: DataView, o: number) => v.getInt32(o),
  float32: (v: DataView, o: number) => v.getFloat32(o),
  float64: (v: DataView, o: number) => v.getFloat64(o),
} as const
type SampleType = keyof typeof types
const sampleTypes = ['uint8', 'uint16', 'int32', 'float32', 'float64'] as const

// Distinct bytes in every position, exact in each sample type.
const sample = (type: SampleType, x: number, y: number, band: number) => {
  const n = 64 * band + 8 * y + x + 1
  if (type === 'uint8') return n
  if (type === 'uint16') return n * 257
  if (type === 'int32') return -n * 8388617
  return n * -1.5 - 0.25
}

// A 5 by 3 image in 4 by 2 tiles has partial tiles on the right and bottom edges.
function grid(type: SampleType, transform: boolean): TiledRaster {
  const { bytes, set } = types[type]
  return {
    width: 5,
    height: 3,
    tileWidth: 4,
    tileHeight: 2,
    type,
    bands: ['red', 'green', 'blue'],
    transform: transform ? [1, 0, 0, 0, -1, 3] : undefined,
    noData: undefined,
    compression: 'none',
    metadata: {},
    async readTile(index, width, height) {
      const left = (index % 2) * 4,
        top = Math.floor(index / 2) * 2
      const data = new Uint8Array(width * height * 3 * bytes)
      const view = new DataView(data.buffer)
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++)
          for (let b = 0; b < 3; b++)
            set(view, ((y * width + x) * 3 + b) * bytes, sample(type, left + x, top + y, b))
      return data
    },
  }
}

async function read(
  ds: ScientificDataset,
  type: SampleType,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  const channels = ds.descriptor.components.length
  const out: number[] = new Array(w * h * channels).fill(Number.NaN)
  for await (const t of ds.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: [],
    x,
    y,
    width: w,
    height: h,
  })) {
    const view = new DataView(t.data.buffer, t.data.byteOffset, t.data.byteLength)
    for (let row = 0; row < t.height; row++)
      for (let i = 0; i < t.width * channels; i++)
        out[((t.y - y + row) * w + t.x - x) * channels + i] = get[type](
          view,
          row * t.stride + i * types[type].bytes,
        )
  }
  return out
}

const expected = (type: SampleType, bands: number[], x: number, y: number, w: number, h: number) =>
  Array.from({ length: h }, (_, row) =>
    Array.from({ length: w }, (_, col) => bands.map((b) => sample(type, x + col, y + row, b))),
  ).flat(2)

describe('tiled raster band extraction', () => {
  for (const type of sampleTypes) {
    it(`selects whole ${type} samples for each band, including edge tiles`, async () => {
      const doc = await tiledRasterDocument(context, reader, 'synthetic', grid(type, false))
      if (!doc.pixelSpace) throw Error('Expected pixel-space arrays')
      for (const [band, name] of ['red', 'green', 'blue'].entries()) {
        const ds = await doc.pixelSpace.openDataset(name)
        expect(await read(ds, type, 0, 0, 5, 3)).toEqual(expected(type, [band], 0, 0, 5, 3))
        expect(await read(ds, type, 3, 1, 2, 2)).toEqual(expected(type, [band], 3, 1, 2, 2))
      }
      const mapped = await tiledRasterDocument(context, reader, 'synthetic', grid(type, true))
      const all = (await mapped.openDataset('grid')).scientificDataset
      expect(await read(all, type, 1, 1, 4, 2)).toEqual(expected(type, [0, 1, 2], 1, 1, 4, 2))
    })
  }
})

import type { GeoRasterDataset } from '../../src/geo/contracts.ts'

// GDAL independently reads these fixtures. See docs/geo-tiled-rasters.md.
export function northwoodHeader(kind: 'HGPC8' | 'HGPC1', width: number, height: number) {
  const bytes = new Uint8Array(1024)
  bytes.set(new TextEncoder().encode(kind))
  const v = new DataView(bytes.buffer)
  v.setFloat32(5, 2, true)
  v.setUint16(9, width, true)
  v.setUint16(11, height, true)
  v.setFloat64(13, -12, true)
  v.setFloat64(21, -12 + (width - 1) * 0.25, true)
  v.setFloat64(29, 43.5 - (height - 1) * 0.25, true)
  v.setFloat64(37, 43.5, true)
  return bytes
}
export const indices = [1, 3, 2, 0, 1, 0, 3, 1, 2, 0, 3, 2, 2, 0, 3]

export const codes = [
  0, 1, 2, 15, 16, 32767, 32768, 32769, 65534, 65535, 501, 0, 32768, 15000, 62001,
]
export function grdHeader(width: number, height: number, projection = '') {
  const bytes = northwoodHeader('HGPC1', width, height)
  const v = new DataView(bytes.buffer)
  bytes.set(new TextEncoder().encode(projection), 256)
  for (const offset of [45, 53]) {
    v.setFloat32(offset, -300, true)
    v.setFloat32(offset + 4, 200, true)
  }
  v.setUint32(512, 65, true)
  v.setUint16(516, 5, true)
  const stops = [
    [-300, 0, 0, 255],
    [-140, 0, 255, 255],
    [90, 255, 255, 0],
    [180, 255, 124, 0],
    [200, 255, 0, 0],
  ] as const
  for (const [i, [value, r, g, b]] of stops.entries()) {
    v.setFloat32(518 + 7 * i, value, true)
    bytes.set([r, g, b], 522 + 7 * i)
  }
  return bytes
}
export function grdBytes(projection = '') {
  const bytes = new Uint8Array(1024 + codes.length * 2 + 4)
  bytes.set(grdHeader(5, 3, projection))
  const v = new DataView(bytes.buffer)
  for (const [i, code] of codes.entries()) v.setUint16(1024 + 2 * i, code, true)
  return bytes
}
export async function northwoodWindow(
  ds: GeoRasterDataset,
  sourceBands: readonly number[],
  region: { x: number; y: number; width: number; height: number },
  signal?: AbortSignal,
) {
  const d = ds.descriptor
  const view = ds.createView({
    levelId: d.primaryLevelId,
    spatialDimensions: ['x', 'y'],
    nonSpatial: [],
    sourceBands,
  })
  const values: number[] = []
  const stride = sourceBands.length * region.width
  for await (const t of view.readPixelRegion({ region, ...(signal ? { signal } : {}) })) {
    try {
      if (
        t.x !== region.x ||
        t.y !== region.y + values.length / stride ||
        t.width !== region.width ||
        t.componentCount !== sourceBands.length ||
        (d.sampleType === 'float32' && !(t.data instanceof Float32Array)) ||
        (d.sampleType === 'uint16' && !(t.data instanceof Uint16Array)) ||
        (d.sampleType === 'uint8' && !(t.data instanceof Uint8Array))
      )
        throw Error('Invalid Northwood window')
      for (let y = 0; y < t.height; y++)
        for (let x = 0; x < stride; x++) values.push(Number(t.data[y * t.rowStrideElements + x]))
    } finally {
      t.release()
    }
  }
  if (values.length !== stride * region.height) throw Error('Incomplete Northwood window')
  return values
}
export function grcBytes() {
  const bytes = northwoodHeader('HGPC8', 5, 3)
  bytes[1023] = 2
  const text = new TextEncoder()
  return Uint8Array.of(
    ...bytes,
    ...indices,
    3,
    0,
    1,
    0,
    0,
    16,
    32,
    240,
    0,
    4,
    0,
    ...text.encode('Hill'),
    2,
    0,
    0,
    17,
    210,
    41,
    0,
    6,
    0,
    ...text.encode('Valley'),
    3,
    0,
    0,
    199,
    0,
    13,
    0,
    6,
    0,
    ...text.encode('Forest'),
    0,
    0,
    0,
    0,
  )
}

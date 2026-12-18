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

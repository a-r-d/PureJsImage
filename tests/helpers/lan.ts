// Synthetic HEAD74 rasters checked with Rasterio 1.5.2 and GDAL 3.12.2.
export function lanHeader(
  width: number,
  height: number,
  bands: number,
  packed: boolean,
  little = true,
  registered = true,
) {
  const bytes = new Uint8Array(128)
  bytes.set(new TextEncoder().encode('HEAD74'))
  const header = new DataView(bytes.buffer)
  header.setInt16(6, packed ? 1 : 0, little)
  header.setInt16(8, bands, little)
  header.setInt32(16, width, little)
  header.setInt32(20, height, little)
  if (registered) {
    header.setFloat32(108, 0.125, little)
    header.setFloat32(112, 12.25, little)
    header.setFloat32(116, 48.5, little)
    header.setFloat32(120, 0.5, little)
    header.setFloat32(124, 0.25, little)
  }
  return bytes
}

export function lanBytes(packed: boolean, little: boolean, bands: number, registered = true) {
  const width = packed ? 6 : 5
  const bytes = new Uint8Array(128 + bands * 4 * (packed ? 3 : 5))
  bytes.set(lanHeader(width, 4, bands, packed, little, registered))
  let offset = 128
  for (let row = 0; row < 4; row++) {
    for (let band = 0; band < bands; band++) {
      const start = band * 37 + row * 23
      for (let x = 0; x < width; ) {
        const value = start + 5 * x
        bytes[offset++] = packed ? ((value & 15) << 4) | ((value + 5) & 15) : value
        x += packed ? 2 : 1
      }
    }
  }
  return bytes
}

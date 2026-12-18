// Rasterio/GDAL reads this example in either byte order.
export const directions = [1, 2, 3, 4, 5, 6, 7, 8, 9, 255, 9, 8, 7, 6, 5]
export function pcrasterBytes(little: boolean) {
  const bytes = new Uint8Array(256 + directions.length)
  bytes.set(new TextEncoder().encode('RUU CROSS SYSTEM MAP FORMAT'))
  const h = new DataView(bytes.buffer)
  h.setUint16(32, 2, little)
  h.setUint16(38, 1, little)
  h.setUint16(44, 1, little)
  h.setUint32(46, 1, little)
  h.setUint16(64, 240, little)
  bytes.fill(255, 68, 84)
  bytes[68] = 1
  bytes[76] = 9
  h.setFloat64(84, 500, little)
  h.setFloat64(92, 610, little)
  h.setUint32(100, 3, little)
  h.setUint32(104, 5, little)
  h.setFloat64(108, 2.5, little)
  h.setFloat64(116, 2.5, little)
  bytes.set(directions, 256)
  return bytes
}

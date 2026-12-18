// The matching Rasterio checks exercise both 32-bit byte orders and an
// unregistered array. See docs/geo-terrain-grids.md.
export const centerLabel =
  'NCOLS 5\nNROWS 3\nBYTEORDER I\nLAYOUT BIL\nNBANDS 1\nNBITS 32\nPIXELTYPE FLOAT\nULXMAP 10\nULYMAP 20\nXDIM 2.5\nYDIM 4\nNODATA -9999'
export const cornerLabel =
  'ncols 5\nnrows 3\nbyteorder msbfirst\ncellsize 2.5\nxllcorner 10\nyllcorner -20\nNODATA_value -9999'
export const indexLabel =
  'ncols 5\nnrows 3\nBYTEORDER M\nLAYOUT BIL\nNBITS 32\nPIXELTYPE FLOAT\nNODATA -9999'
export const ehdrSamples = [
  0.25, -1.5, 2, 3, -0, -9999, 6.5, 7, 8.5, 9.125, 10, 11, -2.3, 13.75, 14,
]
export function bilBytes(little: boolean) {
  const bytes = new Uint8Array(60)
  const view = new DataView(bytes.buffer)
  for (const [i, v] of ehdrSamples.entries()) view.setFloat32(i * 4, v, little)
  return bytes
}

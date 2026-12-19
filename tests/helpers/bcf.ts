/** Remove complete XML elements without changing the SFS chunk offsets. */
export function uncalibratedBcf(
  original: Uint8Array,
  fields: readonly ('CalibAbs' | 'CalibLin')[] = ['CalibAbs', 'CalibLin'],
): Uint8Array<ArrayBuffer> {
  const data = new Uint8Array(original)
  const text = new TextDecoder('latin1').decode(data)
  for (const field of fields) {
    const start = text.indexOf(`<${field}>`)
    const endTag = `</${field}>`
    const end = text.indexOf(endTag, start)
    if (start < 0 || end < 0) throw new Error(`BCF fixture lacks ${field}`)
    data.fill(32, start, end + endTag.length)
  }
  return data
}

/** Trim the last 41-byte spectrum from the 3 × 2 single-chunk fixture.
 * Preserve the separately recorded image, spectrum and calibration. */
export function sparseBcf(original: Uint8Array) {
  const data = new Uint8Array(original)
  const view = new DataView(data.buffer)
  const size = 312 + 4 * 4096 + 2 * 512 + 4
  const map = 312 + 8 * 4096
  const lastRow = map + 542
  const lastPixel = map + 614
  if (
    view.getBigUint64(size, true) !== 655n ||
    view.getUint32(lastRow, true) !== 3 ||
    view.getUint32(lastPixel, true) !== 2
  )
    throw new Error('BCF test fixture changed')
  view.setUint32(lastRow, 2, true)
  view.setBigUint64(size, BigInt(lastPixel - map), true)
  data.fill(0, lastPixel, map + 655)
  return data
}

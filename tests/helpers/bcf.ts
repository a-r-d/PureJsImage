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

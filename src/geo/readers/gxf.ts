import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { ascii, decimal, gridReader, gridSize, gridText, numericGrid } from './terrain-grid.ts'

// GXF revision 3.0, pages 8–9. Encoded integers have a fixed number of
// big-endian base-90 digits. Dummy and repeat tokens use reserved bytes.
function unpack(
  body: string,
  output: Float32Array,
  width: number,
  digits: number,
  scale: number,
  offset: number,
) {
  const dummy = -1,
    run = -2
  let pos = 0,
    index = 0
  function skipSpace() {
    while (pos < body.length) {
      const c = body.charCodeAt(pos)
      if (c !== 32 && c !== 9 && c !== 10 && c !== 13) break
      pos++
    }
  }
  function token() {
    skipSpace()
    if (pos + digits > body.length) throw invalidInput('Truncated GXF code')
    const first = body.charCodeAt(pos)
    if (first === 33 || first === 34) {
      for (let i = 0; i < digits; i++)
        if (body.charCodeAt(pos++) !== first) throw invalidInput('Invalid GXF control code')
      return first === 33 ? dummy : run
    }
    let value = 0
    for (let i = 0; i < digits; i++) {
      const digit = body.charCodeAt(pos++) - 37
      if (digit < 0 || digit >= 90) throw invalidInput('Invalid GXF digit')
      value = value * 90 + digit
    }
    return value
  }
  while (index < output.length) {
    let code = token(),
      count = 1
    if (code === run) {
      count = token()
      code = token()
      if (count < 1 || count > width - (index % width) || code === run)
        throw invalidInput('GXF run exceeds a grid row or contains an invalid code')
    }
    const value = code === dummy ? -1e12 : code * scale + offset
    if (!Number.isFinite(Math.fround(value))) throw invalidInput('GXF value outside float32 range')
    if (count === 1) output[index] = value
    else output.fill(value, index, index + count)
    index += count
  }
  skipSpace()
  if (pos !== body.length) throw invalidInput('Extra GXF codes')
}

export const gxfReader = gridReader(
  'gxf',
  'Grid eXchange Format',
  ['gxf'],
  512,
  (b, name) => name.endsWith('.gxf') && /^#POIN(?:TS)?\s*$/mu.test(ascii(b)),
  async (context) => {
    const file = await gridText(context)
    const marker = /^#GRID[ \t]*\r?\n/mu.exec(file.slice(0, 65536))
    if (!marker) throw unsupportedOperation('Missing GXF grid')
    const fields = new Map<string, string>()
    for (const match of file
      .slice(0, marker.index)
      .matchAll(/^#([A-Z_]+)[ \t]*\r?\n([^#\r\n]*)/gmu)) {
      const key = match[1] === 'POIN' ? 'POINTS' : match[1]
      if (!key || !match[2] || fields.has(key)) throw invalidInput('Ambiguous GXF fields')
      fields.set(key, match[2].trim())
    }
    const number = (name: string, fallback?: string) => decimal(fields.get(name) ?? fallback)
    const width = number('POINTS'),
      height = number('ROWS')
    const dx = number('PTSEPARATION', '1'),
      dy = number('RWSEPARATION', '1')
    const x = number('XORIGIN', '0'),
      y = number('YORIGIN', '0')
    const digits = number('GTYPE', '0')
    if (
      !(dy > 0) ||
      !Number.isInteger(digits) ||
      digits < 0 ||
      digits > 5 ||
      number('ROTATION', '0') !== 0 ||
      number('SENSE', '1') !== 1 ||
      fields.has('DUMMY')
    )
      throw unsupportedOperation('Expected GXF default scan order, rotation and dummy code')
    const payload = new Float32Array(gridSize(width, height))
    const body = file.slice(marker.index + marker[0].length)
    if (digits) {
      const values = (fields.get('TRANSFORM') ?? '1 0').split(/\s*,\s*|\s+/u)
      if (values.length !== 2) throw invalidInput('Invalid GXF transform')
      unpack(body, payload, width, digits, decimal(values[0]), decimal(values[1]))
    } else {
      if (fields.has('TRANSFORM'))
        throw unsupportedOperation('Transformed plain GXF is unsupported')
      numericGrid(body, payload)
    }
    return {
      width,
      height,
      type: 'float32',
      payload,
      bottomUp: true,
      encoding: digits ? 'GXF base-90' : 'GXF text',
      transform: [dx, 0, x - dx / 2, 0, -dy, y + (height - 0.5) * dy],
    }
  },
)

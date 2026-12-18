import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { ascii, decimal, gridReader, gridSize, gridText, numericGrid } from './terrain-grid.ts'
export const isgReader = gridReader(
  'isg',
  'International Service for the Geoid',
  ['isg'],
  512,
  (b, name) => name.endsWith('.isg') && /^begin_of_head\b/mu.test(ascii(b)),
  async (context) => {
    const file = await gridText(context)
    const header = /^begin_of_head[^\n]*\n([\s\S]*?)^end_of_head[^\n]*\n/mu.exec(
      file.slice(0, 65536),
    )
    if (!header?.[1]) throw invalidInput('Missing ISG grid header')
    const fields = new Map<string, string>()
    for (const line of header[1].split(/\r?\n/u)) {
      const pair = /^([^=:]+)[=:](.*)$/u.exec(line)
      if (!pair?.[1] || !pair[2]) continue
      const key = pair[1].trim()
      if (fields.has(key)) throw invalidInput('Duplicate ISG header field')
      fields.set(key, pair[2].trim())
    }
    if (
      fields.get('ISG format') !== '1.0' ||
      fields.get('units') !== 'meters' ||
      fields.get('model type') !== 'gravimetric'
    )
      throw unsupportedOperation('Expected a gravimetric ISG 1.0 grid in metres')
    const value = (key: string) => decimal(fields.get(key))
    const width = value('ncols'),
      height = value('nrows'),
      dx = value('delta lon'),
      dy = value('delta lat')
    const west = value('lon min'),
      east = value('lon max'),
      north = value('lat max'),
      south = value('lat min')
    const noData = value('nodata')
    if (
      !(dy > 0) ||
      south < -90 ||
      north > 90 ||
      Math.abs(east - west - width * dx) > 1e-8 ||
      Math.abs(north - south - height * dy) > 1e-8 ||
      Math.fround(noData) !== noData
    )
      throw unsupportedOperation('Expected rectangular ISG cells and a float32 missing value')
    const payload = numericGrid(
      file.slice(header.index + header[0].length),
      new Float32Array(gridSize(width, height)),
    )
    // A reference ellipsoid alone does not establish the horizontal datum.
    return {
      width,
      height,
      payload,
      type: 'float32',
      encoding: 'ISG 1.0',
      unit: 'm',
      noData,
      transform: [dx, 0, west, 0, -dy, north],
    }
  },
)

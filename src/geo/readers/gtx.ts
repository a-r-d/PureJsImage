import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { readExactly } from '../../source.ts'
import { gridReader, gridSize, gridView } from './terrain-grid.ts'

export const gtxReader = gridReader(
  'gtx',
  'NOAA GTX vertical offsets',
  ['gtx'],
  40,
  (b, name) =>
    name.endsWith('.gtx') &&
    b.length === 40 &&
    gridView(b).getInt32(32) > 0 &&
    gridView(b).getInt32(36) > 0,
  async (context) => {
    const { source } = context.primary
    const v = gridView(await readExactly(source, 0, 40, context))
    const south = v.getFloat64(0),
      west = v.getFloat64(8),
      dy = v.getFloat64(16),
      dx = v.getFloat64(24)
    const height = v.getInt32(32),
      width = v.getInt32(36)
    const count = gridSize(width, height, 2147483647)
    if (source.size !== 40 + 4 * count)
      throw unsupportedOperation('Expected one complete float32 GTX grid')
    const north = south + dy * (height - 1)
    if (
      ![south, west, dy, dx].every(Number.isFinite) ||
      dx <= 0 ||
      dy <= 0 ||
      south < -90 ||
      north > 90 + 1e-10 ||
      Math.abs(west) > 360 ||
      (width - 1) * dx > 360 + 1e-10
    )
      throw invalidInput('Invalid GTX bounds or spacing')
    return {
      width,
      height,
      type: 'float32',
      payload: { source, start: 40 },
      bigEndian: true,
      bottomUp: true,
      datum: 'geographic',
      registration: 'pixel-is-point',
      transform: [dx, 0, west, 0, -dy, north],
      noData: -88.8888,
      bandNames: ['Vertical offset'],
      encoding: 'GTX',
    }
  },
)

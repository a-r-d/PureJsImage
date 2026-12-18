import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { ascii, decimal, gridReader, gridSize, gridText, numericGrid } from './terrain-grid.ts'
export const grassAsciiReader = gridReader(
  'grass-ascii',
  'GRASS ASCII Grid',
  ['txt', 'asc'],
  64,
  (b) => /^north:\s*[-+.\d]\S*\s+south:/iu.test(ascii(b)),
  async (context) => {
    const file = await gridText(context)
    const header =
      /^north:[ \t]*(\S+)\s+south:[ \t]*(\S+)\s+east:[ \t]*(\S+)\s+west:[ \t]*(\S+)\s+rows:[ \t]*(\d+)\s+cols:[ \t]*(\d+)\s+/iu.exec(
        file.slice(0, 4096),
      )
    if (!header)
      throw unsupportedOperation('Expected a GRASS integer grid with six bounds and dimensions')
    const north = decimal(header[1]),
      south = decimal(header[2]),
      east = decimal(header[3]),
      west = decimal(header[4])
    const height = decimal(header[5]),
      width = decimal(header[6])
    if (south >= north || west >= east) throw invalidInput('Invalid GRASS bounds')
    // No null declaration. Negative terrain values are valid data.
    const payload = numericGrid(
      file.slice(header[0].length),
      new Int32Array(gridSize(width, height)),
    )
    return {
      width,
      height,
      payload,
      type: 'int32',
      encoding: 'GRASS ASCII',
      transform: [(east - west) / width, 0, west, 0, (south - north) / height, north],
    }
  },
)

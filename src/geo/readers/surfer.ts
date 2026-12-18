import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { readExactly } from '../../source.ts'
import {
  ascii,
  decimal,
  type Grid,
  gridReader,
  gridSize,
  gridText,
  gridView,
  numericGrid,
} from './terrain-grid.ts'

const blank = 1.70141e38
export const surferReader = gridReader(
  'surfer',
  'Golden Software Surfer',
  ['grd'],
  4,
  (b) => /^DS(?:AA|BB|RB)/u.test(ascii(b)),
  async (context) => {
    const { source } = context.primary
    const tag = ascii(await readExactly(source, 0, 4, context))
    let width: number, height: number, x: number, y: number, dx: number, dy: number
    let payload: Grid['payload'],
      type: Grid['type'] = 'float64',
      noData = blank
    if (tag === 'DSAA') {
      const file = await gridText(context)
      const header =
        /^DSAA\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+/u.exec(
          file.slice(0, 2048),
        )
      if (!header) throw invalidInput('Missing Surfer ASCII bounds')
      width = decimal(header[1])
      height = decimal(header[2])
      x = decimal(header[3])
      y = decimal(header[5])
      dx = (decimal(header[4]) - x) / (width - 1)
      dy = (decimal(header[6]) - y) / (height - 1)
      if (decimal(header[7]) > decimal(header[8])) throw invalidInput('Invalid Surfer value bounds')
      payload = numericGrid(file.slice(header[0].length), new Float64Array(gridSize(width, height)))
    } else if (tag === 'DSBB') {
      const v = gridView(await readExactly(source, 0, 56, context))
      width = v.getUint16(4, true)
      height = v.getUint16(6, true)
      x = v.getFloat64(8, true)
      y = v.getFloat64(24, true)
      dx = (v.getFloat64(16, true) - x) / (width - 1)
      dy = (v.getFloat64(32, true) - y) / (height - 1)
      type = 'float32'
      noData = Math.fround(blank)
      payload = { source, start: 56 }
    } else if (tag === 'DSRB') {
      const bytes = await readExactly(source, 0, 100, context)
      const v = gridView(bytes)
      if (
        v.getUint32(4, true) !== 4 ||
        v.getUint32(8, true) !== 1 ||
        ascii(bytes.subarray(12, 16)) !== 'GRID' ||
        v.getUint32(16, true) !== 72 ||
        v.getFloat64(76, true) !== 0 ||
        ascii(bytes.subarray(92, 96)) !== 'DATA' ||
        v.getUint32(96, true) !== source.size - 100
      )
        throw unsupportedOperation('Expected an unrotated Surfer 7 grid and one DATA section')
      height = v.getUint32(20, true)
      width = v.getUint32(24, true)
      x = v.getFloat64(28, true)
      y = v.getFloat64(36, true)
      dx = v.getFloat64(44, true)
      dy = v.getFloat64(52, true)
      noData = v.getFloat64(84, true)
      payload = { source, start: 100 }
    } else throw unsupportedOperation('Expected a Surfer grid')
    if (width < 2 || height < 2 || !(dy > 0) || !Number.isFinite(noData))
      throw invalidInput('Invalid Surfer spacing or blank value')
    if (
      'source' in payload &&
      payload.start + gridSize(width, height, 2147483647) * (type === 'float32' ? 4 : 8) !==
        source.size
    )
      throw invalidInput('Incorrect Surfer payload length')
    // The grid bounds refer to the centres of the southwest and northeast cells.
    return {
      width,
      height,
      payload,
      type,
      noData,
      bottomUp: true,
      encoding: tag,
      transform: [dx, 0, x - dx / 2, 0, -dy, y + dy * (height - 0.5)],
    }
  },
)

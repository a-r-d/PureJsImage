import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { readExactly } from '../../source.ts'
import { ascii, gridReader, gridSize, gridView } from './terrain-grid.ts'

const labels = [
  'NUM_OREC',
  'NUM_SREC',
  'NUM_FILE',
  'GS_TYPE',
  'VERSION',
  'SYSTEM_F',
  'SYSTEM_T',
  'MAJOR_F',
  'MINOR_F',
  'MAJOR_T',
  'MINOR_T',
  'SUB_NAME',
  'PARENT',
  'CREATED',
  'UPDATED',
  'S_LAT',
  'N_LAT',
  'E_LONG',
  'W_LONG',
  'LAT_INC',
  'LONG_INC',
  'GS_COUNT',
]
function nodes(span: number, step: number) {
  const intervals = span / step
  if (
    !Number.isFinite(intervals) ||
    !(step > 0) ||
    intervals < 0 ||
    Math.abs(intervals - Math.round(intervals)) > 1e-7
  )
    throw invalidInput('Invalid NTv2 grid interval')
  return Math.round(intervals) + 1
}

export const ntv2Reader = gridReader(
  'ntv2',
  'NTv2 datum shifts',
  ['gsb'],
  8,
  (b) => ascii(b) === 'NUM_OREC',
  async (context) => {
    const { source } = context.primary
    const bytes = await readExactly(source, 0, 352, context)
    const v = gridView(bytes)
    const field = (offset: number) =>
      ascii(bytes.subarray(offset, offset + 8)).replace(/[\0 ]+$/u, '')
    for (const [i, label] of labels.entries())
      if (field(i * 16) !== label) throw invalidInput('Invalid NTv2 header record')
    const little = v.getInt32(8, true) === 11
    if (
      v.getInt32(8, little) !== 11 ||
      v.getInt32(24, little) !== 11 ||
      v.getInt32(40, little) !== 1 ||
      field(56) !== 'SECONDS' ||
      field(200) !== 'NONE'
    )
      throw unsupportedOperation('Expected a single NTv2 subgrid in arcseconds')
    const get = (i: number) => v.getFloat64(i * 16 + 8, little)
    const south = get(15),
      north = get(16),
      east = get(17),
      west = get(18),
      dy = get(19),
      dx = get(20)
    // NTv2 longitudes increase westward. Each row starts with its eastmost node.
    const width = nodes(west - east, dx),
      height = nodes(north - south, dy)
    const count = gridSize(width, height, 2147483647)
    if (
      south < -324000 ||
      north > 324000 ||
      Math.abs(west) > 1296000 ||
      west - east > 1296000 ||
      count !== v.getInt32(344, little) ||
      source.size !== 352 + 16 * count + 16
    )
      throw invalidInput('NTv2 grid bounds, length or count mismatch')
    const end = await readExactly(source, source.size - 16, 8, context)
    if (ascii(end).trimEnd() !== 'END') throw invalidInput('Missing NTv2 end record')
    return {
      width,
      height,
      type: 'float32',
      payload: { source, start: 352 },
      bottomUp: true,
      rightToLeft: true,
      bigEndian: !little,
      registration: 'pixel-is-point',
      datum: 'geographic',
      transform: [dx / 3600, 0, -west / 3600, 0, -dy / 3600, north / 3600],
      bandNames: ['Latitude offset', 'Longitude offset', 'Latitude error', 'Longitude error'],
      unit: 'arcsec',
      encoding: 'NTv2',
      evidence: {
        sourceSystem: field(88),
        targetSystem: field(104),
        subgrid: field(184),
        longitudeOffsetPositive: 'west',
      },
    }
  },
)

import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { readExactly } from '../../source.ts'
import { gridReader, gridSize, gridView } from './terrain-grid.ts'

// NRCan BYN Table 1. The header is little-endian. ByteOrder describes the data.
export const bynReader = gridReader(
  'byn',
  'Canadian geoid grid',
  ['byn'],
  80,
  (b, name) =>
    name.endsWith('.byn') && b.length === 80 && [2, 4].includes(gridView(b).getInt16(32, true)),
  async (context) => {
    const { source } = context.primary
    const v = gridView(await readExactly(source, 0, 80, context))
    const south = v.getInt32(0, true),
      north = v.getInt32(4, true),
      west = v.getInt32(8, true),
      east = v.getInt32(12, true)
    const dy = v.getInt16(16, true),
      dx = v.getInt16(18, true)
    const factor = v.getFloat64(24, true),
      size = v.getInt16(32, true),
      order = v.getInt16(48, true)
    const type = v.getInt16(22, true)
    if (
      v.getInt16(20, true) !== 0 ||
      (type !== 0 && type !== 1) ||
      v.getInt16(40, true) !== 0 ||
      v.getInt16(42, true) !== 0 ||
      v.getInt16(50, true) !== 0 ||
      v.getInt16(76, true) !== 0
    )
      throw unsupportedOperation('Expected regional point BYN heights with whole arcsecond spacing')
    if (
      (size !== 2 && size !== 4) ||
      (order !== 0 && order !== 1) ||
      !Number.isFinite(factor) ||
      factor <= 0 ||
      !Number.isFinite(1 / factor) ||
      dx <= 0 ||
      dy <= 0 ||
      south < -324000 ||
      north > 324000 ||
      Math.abs(west) > 1296000 ||
      east - west > 1296000
    )
      throw invalidInput('Invalid BYN storage or coordinates')
    const width = 1 + (east - west) / dx,
      height = 1 + (north - south) / dy
    if (source.size !== 80 + gridSize(width, height, 2147483647) * size)
      throw invalidInput('BYN payload length mismatch')
    const noData = size === 2 ? 32767 : 9999 * factor
    if (!Number.isSafeInteger(noData) || noData > 2147483647)
      throw invalidInput('BYN marker outside integer range')
    return {
      width,
      height,
      type: size === 2 ? 'int16' : 'int32',
      bigEndian: order === 0,
      payload: { source, start: 80 },
      datum: 'geographic',
      registration: 'pixel-is-point',
      transform: [dx / 3600, 0, west / 3600, 0, -dy / 3600, north / 3600],
      scale: 1 / factor,
      offset: 0,
      noData,
      ...(type === 1 ? { unit: 'm', bandNames: ['Geoid height'] } : {}),
      encoding: 'BYN',
      evidence: {
        type,
        verticalDatum: v.getInt16(34, true),
        staticSystem: v.getInt16(36, true),
        referenceFrame: v.getInt16(44, true),
        factor,
      },
    }
  },
)

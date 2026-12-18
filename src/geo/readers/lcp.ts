import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { readExactly } from '../../source.ts'
import type { GeoBandDescriptor } from '../contracts.ts'
import { gridReader, gridSize, gridView } from './terrain-grid.ts'

const headerBytes = 7316
const flag = (v: number) => v === 20 || v === 21

// Theme slots in the header are fixed even when the pixel omits a group.
// Retain the stored values and expose the unit multiplier on the band.
const themes = [
  { name: 'Elevation', code: 0, unit: 'm' },
  { name: 'Slope', code: 0, unit: 'degree' },
  { name: 'Aspect', code: 2, unit: 'degree' },
  { name: 'Fuel models', code: 0 },
  { name: 'Canopy cover', code: 1, unit: '%' },
  { name: 'Canopy height', code: 3, unit: 'm', scale: 0.1 },
  { name: 'Canopy base height', code: 3, unit: 'm', scale: 0.1 },
  { name: 'Canopy bulk density', code: 3, unit: 'kg/m³', scale: 0.01 },
  { name: 'Duff', code: 1, unit: 'Mg/ha', scale: 0.1 },
  { name: 'Coarse woody debris', code: 1 },
]
function activeBands(header: DataView, crown: boolean, ground: boolean) {
  const bands: Omit<GeoBandDescriptor, 'sourceComponentIndex' | 'dataType' | 'noData'>[] = []
  for (const [index, theme] of themes.entries()) {
    if (index >= 5 && index < 8 && !crown) continue
    if (index >= 8 && !ground) continue
    if (header.getInt16(4224 + 2 * index, true) !== theme.code)
      throw unsupportedOperation(`Unsupported LCP unit or option for ${theme.name}`)
    bands.push({
      name: theme.name,
      categorical: index === 3 || index === 9,
      colorInterpretation: index === 0 ? 'elevation' : 'undefined',
      ...(theme.unit ? { unit: theme.unit } : {}),
      ...(theme.scale === undefined ? {} : { scale: theme.scale }),
    })
  }
  return bands
}

export const lcpReader = gridReader(
  'lcp',
  'FARSITE LCP',
  ['lcp'],
  12,
  (prefix, name) => {
    if (!name.endsWith('.lcp') || prefix.length !== 12) return false
    const v = gridView(prefix)
    return flag(v.getInt32(0, true)) && flag(v.getInt32(4, true))
  },
  async (context) => {
    const { source } = context.primary
    if (source.size < headerBytes) throw invalidInput('Incomplete LCP header')
    const v = gridView(await readExactly(source, 0, headerBytes, context))
    const crown = v.getInt32(0, true),
      ground = v.getInt32(4, true)
    if (!flag(crown) || !flag(ground)) throw unsupportedOperation('Expected FARSITE v4 fuel flags')
    if (v.getInt32(4204, true) !== 0)
      throw unsupportedOperation('Expected LCP grid coordinates in metres')
    const latitude = v.getInt32(8, true)
    if (Math.abs(latitude) > 90) throw invalidInput('Invalid LCP latitude')
    const width = v.getInt32(4164, true),
      height = v.getInt32(4168, true)
    const count = gridSize(width, height, 2147483647)
    const bands = activeBands(v, crown === 21, ground === 21)
    if (source.size !== headerBytes + 2 * count * bands.length)
      throw invalidInput('LCP grid length disagrees with active themes')
    const east = v.getFloat64(4172, true),
      west = v.getFloat64(4180, true),
      north = v.getFloat64(4188, true),
      south = v.getFloat64(4196, true)
    const dx = v.getFloat64(4208, true),
      dy = v.getFloat64(4216, true)
    if (
      ![east, west, north, south, dx, dy, width * dx, height * dy].every(Number.isFinite) ||
      !(east > west && north > south && dx > 0 && dy > 0) ||
      Math.abs(east - west - width * dx) > dx * 1e-6 ||
      Math.abs(north - south - height * dy) > dy * 1e-6
    )
      throw invalidInput('Invalid LCP grid bounds or cell dimensions')
    return {
      width,
      height,
      type: 'int16',
      bands,
      transform: [dx, 0, west, 0, -dy, north],
      payload: { source, start: headerBytes },
      encoding: 'FARSITE v4',
      evidence: {
        latitude,
        linearUnit: 'm',
        interleave: 'bip',
        crownFuels: crown,
        groundFuels: ground,
      },
    }
  },
)

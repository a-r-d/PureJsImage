import { invalidInput, unsupportedOperation } from '../../errors.ts'
import type { ScientificOpenContext } from '../../scientific/reader.ts'
import { readExactly } from '../../source.ts'
import type { GeoAffineTransform } from '../contracts.ts'
import { ascii, gridSize, gridView } from './terrain-grid.ts'

export async function northwoodHeader(
  context: ScientificOpenContext,
  signature: 'HGPC1' | 'HGPC8',
) {
  const { source } = context.primary
  if (source.size < 1024) throw invalidInput('Incomplete Northwood header')
  const header = await readExactly(source, 0, 1024, context)
  const v = gridView(header)
  if (ascii(header.subarray(0, 5)) !== signature)
    throw invalidInput(`Expected Northwood ${signature}`)
  if (v.getFloat32(5, true) !== 2) throw unsupportedOperation('Expected a Northwood version 2 grid')
  const width = v.getUint16(9, true),
    height = v.getUint16(11, true)
  const count = gridSize(width, height, 2147483647)
  if (width === 1 || height === 1)
    throw unsupportedOperation('Northwood cell spacing needs two centers per axis')
  // The four bounds locate the outermost cell centers, not the edges.
  const west = v.getFloat64(13, true),
    east = v.getFloat64(21, true)
  const south = v.getFloat64(29, true),
    north = v.getFloat64(37, true)
  const step = (east - west) / (width - 1)
  if (!(Number.isFinite(step) && step > 0 && Number.isFinite(north - south) && north > south))
    throw invalidInput('Invalid Northwood center bounds')
  if (Math.abs(north - south - step * (height - 1)) > step * 1e-6)
    throw unsupportedOperation('Expected square Northwood cells')
  const transform: GeoAffineTransform = [step, 0, west - step / 2, 0, -step, north + step / 2]
  const projection = ascii(header.subarray(256, 512)).split('\0', 1)[0]?.trim() ?? ''
  return { width, height, count, transform, projection, header }
}

import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { readExactly } from '../../source.ts'
import { ascii, gridReader, gridSize, gridView } from './terrain-grid.ts'

const magic = 'TERRAGENTERRAIN '
export const terragenReader = gridReader(
  'terragen',
  'Terragen terrain',
  ['ter'],
  16,
  (b) => ascii(b.subarray(0, 16)) === magic,
  async (context) => {
    const { source } = context.primary
    const b = await readExactly(source, 0, 48, context)
    const v = gridView(b)
    if (
      ascii(b.subarray(0, 20)) !== `${magic}SIZE` ||
      ascii(b.subarray(24, 28)) !== 'SCAL' ||
      ascii(b.subarray(40, 44)) !== 'ALTW'
    )
      throw unsupportedOperation('Expected square Terragen SIZE, SCAL and ALTW chunks')
    const side = v.getUint16(20, true) + 1
    const dx = v.getFloat32(28, true),
      dy = v.getFloat32(32, true),
      dz = v.getFloat32(36, true)
    if (
      48 + 2 * gridSize(side, side, 2147483647) !== source.size ||
      !(dy > 0) ||
      !Number.isFinite(dz) ||
      dz <= 0
    )
      throw invalidInput('Invalid Terragen dimensions or scale')
    const scale = (v.getInt16(44, true) * dz) / 65536
    const offset = v.getInt16(46, true) * dz
    if (!scale) throw invalidInput('Zero Terragen height increment')
    return {
      width: side,
      height: side,
      type: 'int16',
      payload: { source, start: 48 },
      bottomUp: true,
      elevation: true,
      encoding: 'Terragen ALTW',
      unit: 'm',
      scale,
      offset,
      registration: 'pixel-is-point',
      transform: [dx, 0, dx / 2, 0, dy, dy / 2],
    }
  },
)

import { unsupportedOperation } from '../../errors.ts'
import { arrayReader, instrument, sampleCount } from './instrument-array.ts'
import { viewOf } from './microscopy-shared.ts'
import { heightField } from './surface-array.ts'
export const mdtReaderDescriptor = instrument('mdt', 'NT-MDT scanned height', ['mdt'])
export const mdtReader = arrayReader(
  mdtReaderDescriptor,
  (b) => b[0] === 1 && b[1] === 176 && b[2] === 147 && b[3] === 255,
  (bytes) => {
    const v = viewOf(bytes)
    if (
      bytes.length < 140 ||
      v.getUint16(37, true) !== 0 ||
      v.getUint16(53, true) !== 77 ||
      v.getInt16(63, true) !== -2 ||
      v.getInt16(73, true) !== -2 ||
      v.getInt16(83, true) !== -1 ||
      v.getUint16(138, true) !== 0
    )
      throw unsupportedOperation(
        'Expected a scanned MDT height frame with µm lateral and nm vertical axes',
      )
    const w = v.getUint16(134, true),
      h = v.getUint16(136, true)
    const count = sampleCount(w, h)
    const end = 33 + v.getUint32(33, true)
    if (140 + count * 2 > end || end > bytes.length)
      throw unsupportedOperation('Incomplete MDT scanned data')
    const origin = v.getFloat32(75, true),
      step = v.getFloat32(79, true)
    const data = new Float64Array(count)
    for (let i = 0; i < count; i++) data[i] = origin + step * v.getInt16(140 + 2 * i, true)
    return heightField(
      w,
      h,
      v.getFloat32(59, true),
      v.getFloat32(69, true),
      'µm',
      data,
      'float64',
      0.001,
      'bottom-up',
    )
  },
)

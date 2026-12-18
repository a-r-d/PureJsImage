import { unsupportedOperation } from '../../errors.ts'
import { arrayReader, instrument } from './instrument-array.ts'
import { viewOf } from './microscopy-shared.ts'
import { heightField } from './surface-array.ts'
export const pluReaderDescriptor = instrument('plu', 'Sensofar PLU', ['plu'])
export const pluReader = arrayReader(
  pluReaderDescriptor,
  (b) =>
    b.length >= 508 &&
    /^[A-Z][a-z]{2} [A-Z][a-z]{2} [ \d]\d \d\d:\d\d:\d\d/u.test(
      new TextDecoder().decode(b.subarray(0, 24)),
    ),
  (bytes) => {
    const v = viewOf(bytes)
    const width = v.getUint32(392, true),
      height = v.getUint32(388, true)
    if (
      v.getUint32(428, true) !== 3 ||
      v.getUint32(500, true) !== height ||
      v.getUint32(504, true) !== width
    )
      throw unsupportedOperation('Expected a PLU topography plane')
    return {
      ...heightField(
        width,
        height,
        v.getFloat32(408, true),
        v.getFloat32(404, true),
        'µm',
        bytes.subarray(508),
        'float32',
        1,
      ),
      noDataValue: 1000001,
    }
  },
  true,
)

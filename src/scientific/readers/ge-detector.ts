import { unsupportedOperation } from '../../errors.ts'
import { arrayReader, instrument, sampleCount } from './instrument-array.ts'
import { indexAxis, viewOf } from './microscopy-shared.ts'
export const geDetectorReaderDescriptor = instrument('ge-detector', 'GE ADEPT detector', ['ge'])
export const geDetectorReader = arrayReader(
  geDetectorReaderDescriptor,
  (b) => b.length >= 30 && new TextDecoder().decode(b.subarray(0, 6)) === 'ADEPT\0',
  (bytes) => {
    const v = viewOf(bytes)
    const offset = v.getUint32(12, true) + v.getUint32(18, true)
    const width = v.getUint16(24, true),
      height = v.getUint16(26, true)
    if (
      offset < 30 ||
      v.getUint16(22, true) !== 1 ||
      v.getUint16(28, true) !== 16 ||
      offset + sampleCount(width, height) * 2 !== bytes.length
    )
      throw unsupportedOperation('Expected one unsigned 16-bit ADEPT frame')
    return {
      data: bytes.subarray(offset),
      type: 'uint16',
      littleEndian: true,
      axes: [indexAxis('x', width, 'space'), indexAxis('y', height, 'space')],
    }
  },
)

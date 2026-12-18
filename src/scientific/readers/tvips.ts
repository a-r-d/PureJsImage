import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { arrayReader, instrument, sampleCount } from './instrument-array.ts'
import { indexAxis, viewOf } from './microscopy-shared.ts'
export const tvipsReaderDescriptor = instrument('tvips', 'TVIPS recording', ['tvips'])
export const tvipsReader = arrayReader(
  tvipsReaderDescriptor,
  (b) =>
    b.length >= 52 && viewOf(b).getUint32(0, true) === 256 && viewOf(b).getUint32(4, true) === 2,
  (bytes) => {
    const header = viewOf(bytes)
    const w = header.getUint32(8, true),
      h = header.getUint32(12, true),
      bits = header.getUint32(16, true),
      prefix = header.getUint32(48, true)
    if (bits !== 16 || prefix < 12 || prefix % 2)
      throw unsupportedOperation('Expected TVIPS v2 16-bit frames')
    const stride = prefix + 2 * sampleCount(w, h)
    const frames = (bytes.length - 256) / stride
    sampleCount(w, h, frames)
    if (bytes.length < 256 + stride) throw invalidInput('Missing TVIPS frames')
    return {
      axes: [
        indexAxis('dx', w, 'reciprocal-space'),
        indexAxis('dy', h, 'reciprocal-space'),
        indexAxis('time', frames, 'time'),
      ],
      strides: [1, w, stride / 2],
      data: bytes.subarray(256 + prefix),
      type: 'uint16',
      littleEndian: true,
    }
  },
  true,
)

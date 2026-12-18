import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { arrayReader, instrument, sampleCount } from './instrument-array.ts'
import { indexAxis } from './microscopy-shared.ts'
export const fit2dReaderDescriptor = instrument('fit2d', 'FIT2D array', ['f2d'])
export const fit2dReader = arrayReader(
  fit2dReaderDescriptor,
  (b) => new TextDecoder().decode(b.subarray(0, 12)) === '\\$FFF_START:',
  (bytes) => {
    const decoder = new TextDecoder('latin1')
    let little: boolean | undefined
    for (let offset = 0; offset + 512 <= bytes.length; ) {
      const line = decoder.decode(bytes.subarray(offset, offset + 512))
      const header = /^\\([^:]+):([0-9a-fA-F]{8})(.*)/u.exec(line)
      if (!header) throw invalidInput('Invalid FIT2D record')
      const blocks = parseInt(header[2] ?? '', 16)
      const value = header[3] ?? ''
      offset += 512
      if (offset + 512 * blocks > bytes.length) throw invalidInput('Truncated FIT2D data')
      if (header[1] === '$BIG_ENDIAN') {
        if (value.startsWith('s00000005FALSE')) little = true
        else if (value.startsWith('s00000004TRUE')) little = false
      }
      if (header[1] === 'data_array') {
        const shape = /^ar0000002000000002([\da-f]{8})([\da-f]{8})/iu.exec(value)
        if (!shape || little === undefined)
          throw unsupportedOperation('Expected a FIT2D float32 plane with declared byte order')
        const w = parseInt(shape[1] ?? '', 16),
          h = parseInt(shape[2] ?? '', 16)
        const size = sampleCount(w, h) * 4
        if (Math.ceil(size / 512) !== blocks) throw invalidInput('Invalid FIT2D data block count')
        return {
          type: 'float32',
          data: bytes.subarray(offset, offset + size),
          littleEndian: little,
          axes: [indexAxis('x', w, 'space'), indexAxis('y', h, 'space')],
        }
      }
      offset += blocks * 512
    }
    throw unsupportedOperation('No FIT2D data array')
  },
)

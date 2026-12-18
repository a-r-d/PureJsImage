import { decodeBzip2Into } from '../../compression/bzip2.ts'
import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { arrayReader, instrument, sampleCount } from './instrument-array.ts'
import { indexAxis, viewOf } from './microscopy-shared.ts'
export const elidReaderDescriptor = instrument('elid', 'Phenom ELID EDS', ['elid'])
export const elidReader = arrayReader(
  elidReaderDescriptor,
  (b) => b[0] === 66 && b[1] === 90 && b[2] === 104,
  (bytes, signal) => {
    const output = new Uint8Array(16 * 1024 * 1024)
    const stream = output.subarray(0, decodeBzip2Into(bytes, output, signal))
    const v = viewOf(stream)
    let offset = 0
    function take(n: number) {
      const start = offset
      offset += n
      if (offset > stream.length) throw invalidInput('Truncated ELID record')
      return start
    }
    const word = () => v.getUint32(take(4), true)
    if (word() !== 0x32444945 || word() > 4 || !word())
      throw unsupportedOperation('Expected EID2 version 0 to 4 with images')
    // Each image starts with its length-prefixed preview and name. The
    // first analysis must be a type 2 spectrum with its own thumbnail.
    take(word())
    take(word())
    if (!word() || v.getUint8(take(1)) !== 2)
      throw unsupportedOperation('Expected a primary ELID spectrum')
    take(word())
    const origin = v.getFloat64(take(8), true) / 1000
    const step = v.getFloat64(take(8), true) / 1000
    const length = sampleCount(word())
    if (step <= 0 || length > stream.length - offset)
      throw invalidInput('Invalid ELID spectrum header')
    const data = new BigInt64Array(length)
    for (let i = 0; i < length; i++) {
      let value = 0
      for (let multiplier = 1; ; multiplier *= 128) {
        const b = v.getUint8(take(1))
        value += (b & 127) * multiplier
        if (value > 0xffffffff || multiplier > 0x10000000) throw invalidInput('ELID count overflow')
        if (b < 128) break
      }
      data[i] = BigInt(value)
    }
    return {
      id: 'spectrum-1',
      axes: [
        {
          ...indexAxis('energy', length, 'spectral'),
          unit: 'keV',
          coordinates: { type: 'linear', origin, step },
        },
      ],
      type: 'int64',
      data,
    }
  },
  true,
)

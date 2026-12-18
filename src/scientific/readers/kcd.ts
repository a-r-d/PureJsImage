import { unsupportedOperation } from '../../errors.ts'
import { arrayReader, instrument, sampleCount } from './instrument-array.ts'
import { indexAxis, viewOf } from './microscopy-shared.ts'
export const kcdReaderDescriptor = instrument('kcd', 'KappaCCD KCD', ['kcd'])
export const kcdReader = arrayReader(
  kcdReaderDescriptor,
  (b) => /^No\d+\s/u.test(new TextDecoder().decode(b)),
  (bytes) => {
    const header = new TextDecoder('latin1').decode(bytes.subarray(0, 4100))
    const width = Number(/^X dimension = (\d+)/mu.exec(header)?.[1])
    const height = Number(/^Y dimension = (\d+)/mu.exec(header)?.[1])
    const n = Number(/^Number of readouts = (\d+)/mu.exec(header)?.[1])
    const pixels = sampleCount(width, height)
    if (
      !/^Data type = u16\s*$/mu.test(header) ||
      4100 + sampleCount(pixels, n) * 2 !== bytes.length ||
      n > 32768
    )
      throw unsupportedOperation('Expected complete KCD uint16 readouts')
    const v = viewOf(bytes)
    const data = new Int32Array(pixels)
    for (let plane = 0; plane < n; plane++)
      for (let i = 0; i < pixels; i++)
        data[i] = (data[i] ?? 0) + v.getUint16(4100 + 2 * (plane * pixels + i), true)
    return {
      axes: [indexAxis('x', width, 'space'), indexAxis('y', height, 'space')],
      type: 'int32',
      data,
      id: 'sum',
    }
  },
)

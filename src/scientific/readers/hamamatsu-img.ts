import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { arrayReader, instrument, sampleCount } from './instrument-array.ts'
import { indexAxis, viewOf } from './microscopy-shared.ts'

export const hamamatsuImgReaderDescriptor = instrument(
  'hamamatsu-img',
  'Hamamatsu streak camera IMG',
  ['img'],
)
export const hamamatsuImgReader = arrayReader(
  hamamatsuImgReaderDescriptor,
  (b) =>
    b[0] === 73 && b[1] === 77 && b.length >= 64 && [2, 3].includes(viewOf(b).getUint16(12, true)),
  (bytes) => {
    const view = viewOf(bytes)
    const start = 64 + view.getUint16(2, true)
    const w = view.getUint16(4, true),
      h = view.getUint16(6, true)
    const size = sampleCount(w, h)
    const stride = view.getUint16(12, true) === 2 ? 2 : 4
    const end = start + size * stride
    if (end > bytes.length) throw invalidInput('Truncated Hamamatsu frame')
    const header = new TextDecoder('latin1').decode(bytes.subarray(64, start))
    function axis(name: string, length: number, horizontal: boolean) {
      const file = new RegExp(`${name}ScalingFile="([^"]+)"`, 'u').exec(header)?.[1]
      if (file === (horizontal ? 'Other' : 'Focus mode'))
        return indexAxis(
          horizontal ? 'uncalibrated-x-axis' : 'vertical-ccd-position',
          length,
          'space',
        )
      const table = /^#(\d+),(\d+)$/u.exec(file ?? '')
      const unit = new RegExp(`${name}Unit="([^"]+)"`, 'u').exec(header)?.[1]
      if (
        !unit ||
        !table ||
        (horizontal ? unit !== 'nm' : !['s', 'ms', 'us', 'ns', 'ps', 'fs'].includes(unit))
      )
        throw unsupportedOperation('Unsupported Hamamatsu axis calibration')
      const offset = Number(table[1])
      if (Number(table[2]) !== length || offset < end || offset + length * 4 > bytes.length)
        throw invalidInput('Invalid Hamamatsu calibration table')
      const values = Array.from({ length }, (_, i) => view.getFloat32(offset + 4 * i, true))
      return {
        ...indexAxis(horizontal ? 'wavelength' : 'time', length, horizontal ? 'spectral' : 'time'),
        unit,
        coordinates: { type: 'lookup' as const, values },
      }
    }
    const x = axis('ScalingX', w, true)
    const y = axis('ScalingY', h, false)
    const reverse =
      x.coordinates.type === 'lookup' &&
      (x.coordinates.values[0] ?? 0) > (x.coordinates.values[w - 1] ?? 0)
    const horizontal =
      reverse && x.coordinates.type === 'lookup'
        ? {
            ...x,
            coordinates: { type: 'lookup' as const, values: [...x.coordinates.values].reverse() },
          }
        : x
    const data = new BigInt64Array(size)
    for (let i = 0; i < size; i++) {
      const at = start + stride * (reverse ? i + w - 1 - 2 * (i % w) : i)
      data[i] = BigInt(stride === 2 ? view.getUint16(at, true) : view.getUint32(at, true))
    }
    return { axes: [horizontal, y], data, type: 'int64' }
  },
)

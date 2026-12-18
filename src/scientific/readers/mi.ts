import { unsupportedOperation } from '../../errors.ts'
import { arrayReader, instrument } from './instrument-array.ts'
import { heightField } from './surface-array.ts'
export const miReaderDescriptor = instrument('mi', 'Molecular Imaging MI', ['mi'])
export const miReader = arrayReader(
  miReaderDescriptor,
  (b) => /^fileType +Image/u.test(new TextDecoder().decode(b)),
  (bytes) => {
    const header = new TextDecoder('latin1').decode(bytes.subarray(0, 65536))
    const end = /^data +BINARY_32\r?\n/mu.exec(header)
    if (!end) throw unsupportedOperation('Expected MI BINARY_32')
    const primary = header.slice(0, end.index).split(/^bufferLabel +/mu, 3)
    const topography = primary[1]
    if (
      !topography?.startsWith('Topography') ||
      !/^bufferUnit +um\s*$/mu.test(topography) ||
      !/^scanUp +TRUE\s*$/mu.test(primary[0] ?? '')
    )
      throw unsupportedOperation('Expected a scan-up MI topography buffer')
    const number = (key: string, s = primary[0]) =>
      Number(new RegExp(`^${key} +([^\\s]+)`, 'mu').exec(s ?? '')?.[1])
    const w = number('xPixels'),
      h = number('yPixels')
    return heightField(
      w,
      h,
      (number('xLength') * 1e6) / w,
      (number('yLength') * 1e6) / h,
      'µm',
      bytes.subarray(end.index + end[0].length),
      'int32',
      number('bufferRange', topography) / 2147483648,
      'bottom-up',
    )
  },
)

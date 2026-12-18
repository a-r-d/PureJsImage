import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { arrayReader, instrument, sampleCount } from './instrument-array.ts'
import { numeric } from './instrument-xml.ts'
import { viewOf } from './microscopy-shared.ts'
import { heightField } from './surface-array.ts'
export const sdfReaderDescriptor = instrument('sdf', 'ISO 25178 SDF', ['sdf'])
export const sdfReader = arrayReader(
  sdfReaderDescriptor,
  (b) => /^[ab]ISO-1\.0/u.test(new TextDecoder().decode(b)),
  (bytes) => {
    const v = viewOf(bytes)
    if (bytes[0] === 98) {
      if (bytes.length < 81 || bytes[78] !== 0 || bytes[79] !== 7 || bytes[80] !== 0)
        throw unsupportedOperation('Expected uncompressed SDF double precision')
      const w = v.getUint16(42, true),
        h = v.getUint16(44, true)
      if (81 + sampleCount(w, h) * 8 !== bytes.length)
        throw invalidInput('Invalid binary SDF field size')
      return heightField(
        w,
        h,
        v.getFloat64(46, true) * 1e6,
        v.getFloat64(54, true) * 1e6,
        'µm',
        bytes.subarray(81),
        'float64',
        v.getFloat64(62, true) * 1e6,
      )
    }
    const [head, body] = new TextDecoder().decode(bytes).split(/^\*\s*$/mu, 2)
    if (!head || !body || head.length > 65536) throw invalidInput('Missing SDF array')
    const fields = new Map(
      head.split(/\r?\n/u).map((line) => {
        const [key, value] = line.split('=')
        return [key?.trim(), value?.trim()]
      }),
    )
    const number = (key: string) => numeric(fields.get(key))
    if (number('Compression') !== 0 || number('CheckType') !== 0 || number('DataType') !== 7)
      throw unsupportedOperation('Expected plain SDF double precision')
    const w = number('NumPoints'),
      h = number('NumProfiles')
    const data = new Float64Array(sampleCount(w, h))
    let i = 0
    for (const match of body.matchAll(/\S+/gu)) {
      if (i >= data.length) throw invalidInput('Surplus SDF values')
      data[i++] = numeric(match[0])
    }
    if (i !== data.length) throw invalidInput('Truncated SDF field')
    return heightField(
      w,
      h,
      number('Xscale') * 1e6,
      number('Yscale') * 1e6,
      'µm',
      data,
      'float64',
      number('Zscale') * 1e6,
    )
  },
)

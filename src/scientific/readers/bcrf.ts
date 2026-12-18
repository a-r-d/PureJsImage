import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { arrayReader, instrument } from './instrument-array.ts'
import { heightField } from './surface-array.ts'
export const bcrfReaderDescriptor = instrument('bcrf', 'BCR float heights', ['bcrf'])
export const bcrfReader = arrayReader(
  bcrfReaderDescriptor,
  (b) => new TextDecoder('utf-16le').decode(b).startsWith('fileformat = bcrf_unicode'),
  (bytes) => {
    const fields = new Map<string, string>()
    const header = new TextDecoder('utf-16le').decode(bytes.subarray(0, 4096))
    for (const line of header.split('\n')) {
      const [k, v] = line.split('=')
      if (k && v) fields.set(k.trim(), v.trim())
    }
    const number = (name: string) => Number(fields.get(name))
    if (
      number('headersize') !== 2048 ||
      number('intelmode') !== 1 ||
      fields.get('xunit') !== 'nm' ||
      fields.get('yunit') !== 'nm' ||
      fields.get('zunit') !== 'um' ||
      number('bit2nm') !== 1
    )
      throw unsupportedOperation('Expected Unicode BCRF with nm lateral and µm vertical units')
    const w = number('xpixels'),
      h = number('ypixels')
    if (bytes.length !== 4096 + w * h * 4) throw invalidInput('Invalid BCRF field length')
    return heightField(
      w,
      h,
      number('xlength') / w,
      number('ylength') / h,
      'nm',
      bytes.subarray(4096),
      'float32',
      1000,
    )
  },
)

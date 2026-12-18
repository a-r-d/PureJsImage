import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { arrayReader, instrument, sampleCount } from './instrument-array.ts'
import { viewOf } from './microscopy-shared.ts'
import { heightField } from './surface-array.ts'
export const opdReaderDescriptor = instrument('opd', 'Wyko OPD', ['opd'])
export const opdReader = arrayReader(
  opdReaderDescriptor,
  (b) => new TextDecoder().decode(b.subarray(2, 12)) === 'Directory\0',
  (bytes) => {
    const v = viewOf(bytes)
    if (v.byteLength < 26) throw invalidInput('Truncated OPD directory')
    const size = v.getUint32(20, true)
    if (size % 24 || size > 1024 * 1024 || size + 2 > bytes.length)
      throw invalidInput('Invalid OPD directory size')
    let pos = 2 + size
    const entries = new Map<string, DataView>()
    const decoder = new TextDecoder('latin1')
    for (let i = 26; i < 2 + size; i += 24) {
      const name = decoder.decode(bytes.subarray(i, i + 16)).split('\0')[0]
      if (!name) break
      const n = v.getUint32(i + 18, true)
      if (pos + n > bytes.length) throw invalidInput('Truncated OPD entry')
      entries.set(name, viewOf(bytes.subarray(pos, pos + n)))
      pos += n
    }
    const number = (name: string) => {
      const field = entries.get(name)
      if (field?.byteLength !== 4) throw unsupportedOperation(`Missing OPD ${name}`)
      return field.getFloat32(0, true)
    }
    const raw = entries.get('Raw')
    if (!raw || raw.byteLength < 6 || entries.has('Mult'))
      throw unsupportedOperation('Expected unmultiplied OPD Raw height data')
    const w = raw.getUint16(0, true),
      h = raw.getUint16(2, true)
    if (raw.getUint16(4, true) !== 4 || raw.byteLength !== 6 + 4 * sampleCount(w, h))
      throw unsupportedOperation('Expected float32 OPD Raw data')
    const step = number('Pixel_size')
    return heightField(
      w,
      h,
      step,
      step * number('Aspect'),
      'mm',
      new Uint8Array(raw.buffer, raw.byteOffset + 6, raw.byteLength - 6),
      'float32',
      number('Wavelength') * 1e-6,
      'columns-down',
    )
  },
)

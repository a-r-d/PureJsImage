import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { arrayReader, instrument, sampleCount } from './instrument-array.ts'
import { viewOf } from './microscopy-shared.ts'
import { heightField } from './surface-array.ts'
export const frtReaderDescriptor = instrument('frt', 'FRT MicroProf', ['frt'])
export const frtReader = arrayReader(
  frtReaderDescriptor,
  (b) => new TextDecoder().decode(b.subarray(0, 16)) === 'FRTM_GLIDERV1.00',
  (bytes) => {
    const view = viewOf(bytes)
    const blocks = new Map<number, Uint8Array>()
    for (let i = 18; i < bytes.length; ) {
      if (i + 6 > bytes.length) throw invalidInput('Truncated FRT block')
      const tag = view.getUint16(i, true),
        length = view.getUint32(i + 2, true)
      i += 6
      if (i + length > bytes.length) throw invalidInput('Truncated FRT payload')
      if ([11, 102, 103, 108].includes(tag) && !blocks.has(tag))
        blocks.set(tag, bytes.subarray(i, i + length))
      i += length
    }
    const block = (tag: number, n: number) => {
      const b = blocks.get(tag)
      if (!b || b.length < n) throw unsupportedOperation(`Missing FRT block ${tag}`)
      return b
    }
    const shape = viewOf(block(102, 12)),
      dimensions = viewOf(block(103, 16)),
      sensor = viewOf(block(108, 12))
    const w = shape.getUint32(0, true),
      h = shape.getUint32(4, true)
    const payload = block(11, 2 * sampleCount(w, h))
    if (
      shape.getUint32(8, true) !== 16 ||
      sensor.getUint32(0, true) !== 5 ||
      payload.length !== 2 * w * h
    )
      throw unsupportedOperation('Expected a 16-bit FRT height profile')
    return heightField(
      w,
      h,
      dimensions.getFloat64(0, true) / w,
      dimensions.getFloat64(8, true) / h,
      'm',
      payload,
      'uint16',
      sensor.getFloat64(4, true),
      'bottom-up',
    )
  },
)

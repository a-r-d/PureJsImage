import { invalidInput } from '../../errors.ts'
import { arrayReader, instrument, sampleCount } from './instrument-array.ts'
import { indexAxis, viewOf } from './microscopy-shared.ts'
export const fit2dMaskReaderDescriptor = instrument('fit2d-mask', 'FIT2D mask', ['msk'])
export const fit2dMaskReader = arrayReader(
  fit2dMaskReaderDescriptor,
  (b) => new TextDecoder().decode(b.subarray(0, 16)) === 'M\0\0\0A\0\0\0S\0\0\0K\0\0\0',
  (bytes) => {
    if (bytes.length < 1024) throw invalidInput('Missing FIT2D mask header')
    const w = viewOf(bytes).getUint32(16, true),
      h = viewOf(bytes).getUint32(20, true)
    const stride = Math.ceil(w / 32) * 4
    if (1024 + h * stride !== bytes.length) throw invalidInput('Incorrect FIT2D mask length')
    const data = new Uint8Array(sampleCount(w, h))
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++)
        data[y * w + x] = ((bytes[1024 + y * stride + (x >> 3)] ?? 0) >> (x & 7)) & 1
    return {
      type: 'uint8',
      data,
      axes: [indexAxis('x', w, 'space'), indexAxis('y', h, 'space')],
      id: 'mask',
    }
  },
)

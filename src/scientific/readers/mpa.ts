import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { arrayReader, instrument, sampleCount } from './instrument-array.ts'
import { indexAxis } from './microscopy-shared.ts'
export const mpaReaderDescriptor = instrument('mpa', 'MPA coincidence map', ['mpa'])
export const mpaReader = arrayReader(
  mpaReaderDescriptor,
  (b) => /^ctm=\d+[\r\n]/u.test(new TextDecoder().decode(b)),
  (bytes) => {
    const text = new TextDecoder('latin1').decode(bytes)
    const header = text.slice(0, 65536)
    const mark = /^\[CDAT0,(\d+) *\]\r?\n/mu.exec(header)
    const area = header.split('[MAP0]')[1]
    if (!mark || !area || !/^mpafmt=asc\s*$/mu.test(header))
      throw unsupportedOperation('Expected an ASCII MPA coincidence map')
    const w = Number(/^xdim=(\d+)/mu.exec(area)?.[1])
    const h = Number(mark[1]) / w
    if (Number(/^range=(\d+)/mu.exec(area)?.[1]) !== w * h)
      throw invalidInput('Inconsistent MPA dimensions')
    const data = new Float64Array(sampleCount(w, h))
    let i = 0
    for (const token of text.slice(mark.index + mark[0].length).matchAll(/\S+/gu)) {
      if (i >= data.length || !/^\d{1,15}$/u.test(token[0])) throw invalidInput('Invalid MPA count')
      data[i++] = Number(token[0])
    }
    if (i !== data.length) throw invalidInput('Truncated MPA map')
    return { axes: [indexAxis('x', w), indexAxis('y', h)], type: 'float64', data }
  },
  true,
)

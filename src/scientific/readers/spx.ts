import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { xmlChild } from '../../xml.ts'
import { arrayReader, instrument, sampleCount } from './instrument-array.ts'
import { elements, hasRoot, instrumentXml, numeric } from './instrument-xml.ts'
import { indexAxis } from './microscopy-shared.ts'

export const spxReaderDescriptor = instrument('spx', 'Bruker SPX', ['spx'])
export const spxReader = arrayReader(spxReaderDescriptor, hasRoot('TRTSpectrum'), (bytes) => {
  const root = instrumentXml(bytes, 'TRTSpectrum', 'windows-1252')
  const entry = root.children.find((x) => x.attributes.Type === 'TRTSpectrum')
  const raw = entry && xmlChild(entry, 'Channels')
  if (!entry || !raw) throw unsupportedOperation('Missing primary Bruker spectrum')
  const field = (key: string) => {
    for (const n of elements(entry, key)) return n.text
    return undefined
  }
  const length = sampleCount(numeric(field('ChannelCount')))
  const origin = numeric(field('CalibAbs'))
  const step = numeric(field('CalibLin'))
  const cells = raw.text.trim().split(',', length + 1)
  if (cells.length !== length || step <= 0) throw invalidInput('Invalid SPX channels')
  const data = new BigUint64Array(length)
  for (const [i, text] of cells.entries()) {
    if (!/^\d{1,20}$/u.test(text) || BigInt(text) > 0xffffffffffffffffn)
      throw unsupportedOperation('Expected unsigned SPX counts')
    data[i] = BigInt(text)
  }
  return {
    data,
    type: 'uint64',
    id: 'spectrum',
    axes: [
      {
        ...indexAxis('energy', length, 'spectral'),
        unit: 'keV',
        coordinates: { type: 'linear', origin, step },
      },
    ],
  }
})

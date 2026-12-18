import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { type XmlElement, xmlChild } from '../../xml.ts'
import type { ScientificAxisDescriptor } from '../dataset.ts'
import { arrayReader, instrument, sampleCount } from './instrument-array.ts'
import { elements, hasRoot, instrumentXml, numbers, numeric } from './instrument-xml.ts'

export const jobinYvonReaderDescriptor = instrument('jobin-yvon', 'HORIBA Jobin Yvon LabSpec XML', [
  'xml',
])
const field = (node: XmlElement, id: string) =>
  node.children.find((child) => child.attributes.ID === id)
const spectralIds = new Map([
  ['nm', 'wavelength'],
  ['1/cm abs', 'wavenumber'],
  ['1/cm', 'raman-shift'],
  ['eV', 'energy'],
])
export const jobinYvonReader = arrayReader(
  jobinYvonReaderDescriptor,
  hasRoot('LSX_Data'),
  (bytes) => {
    const root = instrumentXml(bytes, 'LSX_Data')
    const tree = xmlChild(root, 'LSX_Tree')
    const matrix = xmlChild(root, 'LSX_Matrix')
    if (!tree || !matrix || matrix.attributes.Format !== '6')
      throw unsupportedOperation('Expected an LSX numeric matrix')
    const axes: ScientificAxisDescriptor[] = []
    let reverse = false
    let unit: string | undefined
    for (const node of elements(tree, 'LSX')) {
      const kind = field(node, '0x6D707974')?.text.trim()
      const units = field(node, '0x7C696E75')?.text.trim()
      if (kind === 'Intens') unit = units
      const coords = field(node, '0x7D6CD4DB')
      if (!coords || !kind) continue
      const spectral = kind === 'Spectr'
      const length = sampleCount(numeric(coords.attributes.Size))
      if (!spectral && length === 1) continue
      const id = spectral ? spectralIds.get(units ?? '') : kind.toLowerCase()
      if (
        !id ||
        (!spectral && !/^[xy]a?$/u.test(id)) ||
        spectral !== (axes.length === 0) ||
        axes.length > 2
      )
        throw unsupportedOperation('Unsupported LabSpec axis layout')
      const values = numbers(coords.text, /\s+/u, length)
      if (spectral && (values[0] ?? 0) > (values[length - 1] ?? 0)) {
        values.reverse()
        reverse = true
      }
      if (spectral && values.some((v, i) => i > 0 && v <= (values[i - 1] ?? v)))
        throw unsupportedOperation('Expected monotonic spectral coordinates')
      axes.push({
        id,
        kind: spectral ? 'spectral' : 'space',
        length,
        ...(units ? { unit: units } : {}),
        coordinates: { type: 'lookup', values },
      })
    }
    const width = axes[0]?.length
    const size = sampleCount(...axes.map((a) => a.length))
    if (
      !width ||
      numeric(matrix.attributes.Size) !== size ||
      matrix.children.length * width !== size
    )
      throw invalidInput('Invalid LabSpec matrix shape')
    const data = new Float64Array(size)
    for (const [i, row] of matrix.children.entries()) {
      if (
        row.name !== 'LSX_Row' ||
        numeric(row.attributes.Index) !== i ||
        numeric(row.attributes.Size) !== width
      )
        throw invalidInput('Invalid LabSpec row')
      const samples = numbers(row.text, /\s+/u, width)
      data.set(reverse ? samples.reverse() : samples, i * width)
    }
    return {
      axes,
      data,
      type: 'float64',
      components: [{ kind: 'intensity', id: 'intensity', ...(unit ? { unit } : {}) }],
    }
  },
)

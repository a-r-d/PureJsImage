import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { type ImageSource, readExactly } from '../../source.ts'
import type { GeoCategory } from '../contracts.ts'
import { northwoodHeader } from './northwood.ts'
import { ascii, gridReader, gridView } from './terrain-grid.ts'

function classes(bytes: Uint8Array) {
  const v = gridView(bytes)
  const count = v.getUint16(0, true)
  if (count < 1 || count > 255)
    throw unsupportedOperation('Expected 1 to 255 Northwood byte classes')
  const categories: GeoCategory[] = [{ value: 0, label: 'No Data', color: '#ffffff00' }]
  let pos = 2
  for (let value = 1; value <= count; value++) {
    if (pos + 9 > bytes.length) throw invalidInput('Truncated Northwood class record')
    if (v.getUint16(pos, true) !== value || bytes[pos + 2] !== 0 || bytes[pos + 6] !== 0)
      throw unsupportedOperation('Expected sequential Northwood RGB classes')
    const rgb = v.getUint32(pos + 3, false) >>> 8
    const color = `#${rgb.toString(16).padStart(6, '0')}ff`
    const length = v.getUint16(pos + 7, true)
    pos += 9
    if (pos + length > bytes.length) throw invalidInput('Truncated Northwood class label')
    if (length > 255) throw unsupportedOperation('Northwood class labels are limited to 255 bytes')
    const label = ascii(bytes.subarray(pos, pos + length))
    if (!/^[ -~]+$/u.test(label) || !label.trim())
      throw unsupportedOperation('Expected printable ASCII class labels')
    categories.push({ value, label, color })
    pos += length
  }
  if (pos + 4 !== bytes.length || v.getUint32(pos, true) !== 0)
    throw invalidInput('Expected Northwood class table terminator')
  return categories
}

function checkedIndices(source: ImageSource, limit: number): ImageSource {
  return {
    size: source.size,
    async read(offset, length, options) {
      const data = await source.read(offset, length, options)
      for (let i = 0; i < data.length; i++)
        if ((data[i] ?? 0) >= limit) throw invalidInput('Unknown Northwood class code')
      return data
    },
  }
}

export const nwtGrcReader = gridReader(
  'nwt-grc',
  'Northwood GRC',
  ['grc'],
  5,
  (prefix) => ascii(prefix) === 'HGPC8',
  async (context) => {
    const { width, height, count, transform, projection, header } = await northwoodHeader(
      context,
      'HGPC8',
    )
    if (header[1023] !== 2 || header[512] !== 0)
      throw unsupportedOperation('Expected a Northwood GRC byte grid')
    const { source } = context.primary
    const start = 1024 + count
    const length = source.size - start
    if (length < 6) throw invalidInput('Missing Northwood class table')
    if (length > 6 + 255 * (9 + 255)) throw unsupportedOperation('Oversized Northwood class table')
    const categories = classes(await readExactly(source, start, length, context))
    return {
      width,
      height,
      type: 'uint8',
      transform,
      noData: 0,
      bands: [{ name: 'Class', colorInterpretation: 'palette', categorical: true, categories }],
      payload: { source: checkedIndices(source, categories.length), start: 1024 },
      encoding: 'HGPC8',
      evidence: { projection, classCount: categories.length - 1 },
    }
  },
)

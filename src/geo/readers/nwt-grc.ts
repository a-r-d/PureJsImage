import { invalidInput, unsupportedOperation } from '../../errors.ts'
import type { ScientificOpenContext } from '../../scientific/reader.ts'
import { type ImageSource, readExactly } from '../../source.ts'
import type { GeoAffineTransform, GeoCategory } from '../contracts.ts'
import { ascii, gridReader, gridSize, gridView } from './terrain-grid.ts'

async function northwoodHeader(context: ScientificOpenContext, signature: string) {
  const { source } = context.primary
  if (source.size < 1024) throw invalidInput('Incomplete Northwood header')
  const header = await readExactly(source, 0, 1024, context)
  const v = gridView(header)
  if (ascii(header.subarray(0, 5)) !== signature)
    throw invalidInput(`Expected Northwood ${signature}`)
  if (v.getFloat32(5, true) !== 2) throw unsupportedOperation('Expected a Northwood version 2 grid')
  const width = v.getUint16(9, true),
    height = v.getUint16(11, true)
  const count = gridSize(width, height, 2147483647)
  if (width === 1 || height === 1)
    throw unsupportedOperation('Northwood cell spacing needs two centers per axis')
  // The four bounds locate the outermost cell centers, not the edges.
  const west = v.getFloat64(13, true),
    east = v.getFloat64(21, true)
  const south = v.getFloat64(29, true),
    north = v.getFloat64(37, true)
  const step = (east - west) / (width - 1)
  if (!(Number.isFinite(step) && step > 0 && Number.isFinite(north - south) && north > south))
    throw invalidInput('Invalid Northwood center bounds')
  if (Math.abs(north - south - step * (height - 1)) > step * 1e-6)
    throw unsupportedOperation('Expected square Northwood cells')
  const transform: GeoAffineTransform = [step, 0, west - step / 2, 0, -step, north + step / 2]
  const projection = ascii(header.subarray(256, 512)).split('\0', 1)[0]?.trim() ?? ''
  return { width, height, count, transform, projection, header }
}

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

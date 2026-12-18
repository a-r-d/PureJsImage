import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { arrayReader, instrument, sampleCount } from './instrument-array.ts'
import { checkExtent, indexAxis, viewOf } from './microscopy-shared.ts'
import { heightField } from './surface-array.ts'

export const opdxReaderDescriptor = instrument('opdx', 'Bruker OPDx', ['opdx'])
const text = new TextDecoder()
const signature = 'VCA DATA\x01\0\0U'
interface Item {
  type: number
  payload: Uint8Array
  format: string
}

// A directory is a sequence of counted names, types and length-delimited
// records. Skip complete sibling payloads (including intensity matrices).
function directory(data: Uint8Array, stopAtRaw = false): Map<string, Item> {
  const view = viewOf(data)
  let pos = 0
  function take(length: number) {
    checkExtent(pos, length, data.byteLength)
    pos += length
    return data.subarray(pos - length, pos)
  }
  function integer(width: number) {
    const start = pos
    take(width)
    if (width === 1) return view.getUint8(start)
    if (width === 2) return view.getUint16(start, true)
    if (width === 4) return view.getUint32(start, true)
    throw unsupportedOperation('Unsupported OPDx length field')
  }
  function name() {
    const n = integer(4)
    if (n > 256) throw invalidInput('OPDx name exceeds 256 bytes')
    return text.decode(take(n))
  }
  const entries = new Map<string, Item>()
  while (pos < data.length && entries.size < 256) {
    const key = name()
    const type = integer(1)
    if (!key && type === 127 && integer(2) === 65535 && pos === data.length) return entries
    if (!key || entries.has(key)) throw invalidInput('Invalid OPDx directory key')
    let format = ''
    if (type === 0 || type === 14 || type === 64 || type === 124) format = name()
    if (type === 0) {
      name()
      name()
    }
    if (![0, 7, 11, 12, 14, 18, 19, 24, 64, 70, 71, 124, 125].includes(type))
      throw unsupportedOperation(`Unknown OPDx record type ${type} for ${key}`)
    const length = type === 7 || type === 12 ? 4 : type === 11 ? 8 : integer(integer(1))
    const payload = take(length)
    entries.set(key, { type, format, payload })
    if (stopAtRaw && (key === '1D_Data' || key === '2D_Data') && type === 125) {
      const raw = directory(payload).get('Raw')
      if (raw) return new Map([['Raw', raw]])
    }
  }
  throw invalidInput('Missing OPDx end marker')
}

export const opdxReader = arrayReader(
  opdxReaderDescriptor,
  (b) => text.decode(b.subarray(0, 12)) === signature,
  (bytes) => {
    const raw = directory(bytes.subarray(12), true).get('Raw')
    if (!raw || (raw.type !== 70 && raw.type !== 71))
      throw unsupportedOperation('Expected an OPDx Raw profile or map')
    const fields = directory(raw.payload)
    function field(key: string, type: number, format?: string) {
      const item = fields.get(key)
      if (!item || item.type !== type || (format !== undefined && item.format !== format))
        throw unsupportedOperation(`Missing or unsupported OPDx ${key}`)
      return item.payload
    }
    function quantity(key: string) {
      const data = field(key, 19),
        v = viewOf(data)
      checkExtent(0, 12, data.length)
      const n = v.getUint32(8, true)
      checkExtent(12, n, data.length)
      const unit = text.decode(data.subarray(12, 12 + n))
      const value = v.getFloat64(0, true)
      if (!Number.isFinite(value) || value <= 0) throw invalidInput('Invalid OPDx quantity')
      if (unit === 'Micrometer') return value
      if (unit === 'Nanometer') return value * 0.001
      throw unsupportedOperation('Unsupported OPDx length unit')
    }
    if (text.decode(field('DataKind', 18)) !== 'Height')
      throw unsupportedOperation('Expected OPDx height data')
    const scale = quantity('DataScale')
    if (raw.type === 71) {
      const width = viewOf(field('Dimension2Points', 7)).getUint32(0, true)
      const height = viewOf(field('Dimension1Points', 7)).getUint32(0, true)
      const data = field('Matrix', 0, 'VisionDataMatrix<float>')
      const v = viewOf(data)
      if (
        data.length !== 8 + 4 * sampleCount(width, height) ||
        v.getUint32(0, true) !== height ||
        v.getUint32(4, true) !== width
      )
        throw invalidInput('Invalid OPDx matrix dimensions')
      return heightField(
        width,
        height,
        quantity('Dimension2Extent') / width,
        quantity('Dimension1Extent') / height,
        'µm',
        data.subarray(8),
        'float32',
        scale,
      )
    }
    const length = sampleCount(Number(viewOf(field('NumPoints', 11)).getBigUint64(0, true)))
    const values = field('Array', 64, 'double * __ptr64')
    if (
      values.length !== 5 + length * 8 ||
      values[0] !== 13 ||
      viewOf(values).getUint32(1, true) !== 8
    )
      throw invalidInput('Invalid OPDx profile dimensions')
    return {
      axes: [indexAxis('x', length, 'space')],
      components: [{ id: 'height', kind: 'scalar', unit: 'µm' }],
      data: values.subarray(5),
      type: 'float64',
      littleEndian: true,
      scale,
    }
  },
)

import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import type { FitsHeaderValue } from './fits.ts'
import {
  elementBytes,
  type FitsTableCell,
  type FitsTableColumn,
  type FitsTableRow,
  type FitsTableValue,
  readColumnLayout,
} from './fits-tables.ts'
import type { FitsHeaderOptions } from './fits-writer.ts'

export interface FitsColumnWriteOptions {
  /** TFORM, e.g. I8 for ASCII or 3E, K, 1PJ(128), 1QD for binary. */
  readonly format: string
  readonly name?: string
  readonly unit?: string
  /** TNULL, in stored units. */
  readonly nullValue?: string | bigint | number
  /** TSCAL and TZERO describe stored samples. No inverse scaling is performed. */
  readonly scale?: number | bigint
  readonly zero?: number | bigint
  /** TDIM for fixed-size arrays, first dimension varying fastest. */
  readonly dimensions?: readonly number[]
}

export interface FitsTableWriteOptions extends FitsHeaderOptions {
  readonly kind: 'ascii' | 'binary'
  readonly columns: readonly FitsColumnWriteOptions[]
  /** Stored values, positional cells in column order. Inputs must fit their declared TFORM. */
  readonly rows: readonly FitsTableRow[]
}

const checkBytes = (size: number, maximum: number): number => {
  if (!Number.isSafeInteger(size) || size > maximum)
    throw limitExceeded('FITS table exceeds maxOutputBytes')
  return size
}

const integer = (value: unknown, code: FitsTableColumn['code']): bigint => {
  if (typeof value !== 'bigint' && (typeof value !== 'number' || !Number.isSafeInteger(value)))
    throw invalidInput('FITS integer columns require safe integers or bigint')
  const n = BigInt(value)
  const bits = code === 'B' ? 8n : code === 'I' ? 16n : code === 'J' ? 32n : 64n
  const lower = code === 'B' ? 0n : -(1n << (bits - 1n))
  if (n < lower || n >= lower + (1n << bits))
    throw invalidInput('FITS integer exceeds column range')
  return n
}

const layout = (columns: readonly FitsColumnWriteOptions[], binary: boolean) => {
  if (!Array.isArray(columns) || columns.length === 0 || columns.length > 999)
    throw invalidInput('FITS requires 1 to 999 columns')
  const cards = new Map<string, FitsHeaderValue>()
  const fields: FitsTableColumn[] = []
  let width = 0
  for (let i = 0; i < columns.length; i++) {
    const spec: FitsColumnWriteOptions | undefined = columns[i]
    if (!spec || typeof spec.format !== 'string' || spec.format.length > 68)
      throw invalidInput('FITS requires a TFORM for each column')
    const n = i + 1
    if (!binary) cards.set(`TBCOL${n}`, width + 1)
    if (spec.name !== undefined) cards.set(`TTYPE${n}`, spec.name)
    cards.set(`TFORM${n}`, spec.format)
    if (spec.unit !== undefined) cards.set(`TUNIT${n}`, spec.unit)
    if (spec.nullValue !== undefined) {
      if (
        !binary &&
        typeof spec.nullValue === 'string' &&
        spec.nullValue.trimEnd() !== spec.nullValue
      )
        throw invalidInput('FITS ASCII null strings cannot end in a space')
      cards.set(`TNULL${n}`, spec.nullValue)
    }
    if (spec.scale !== undefined && spec.scale !== 1 && spec.scale !== 1n) {
      if (spec.scale === 0 || spec.scale === 0n) throw invalidInput('FITS TSCAL may not be zero')
      cards.set(`TSCAL${n}`, spec.scale)
    }
    if (spec.zero !== undefined && spec.zero !== 0 && spec.zero !== 0n)
      cards.set(`TZERO${n}`, spec.zero)
    if (spec.dimensions !== undefined) {
      if (
        !binary ||
        !Array.isArray(spec.dimensions) ||
        spec.dimensions.length > 33 ||
        !spec.dimensions.every((d) => Number.isSafeInteger(d) && d > 0)
      )
        throw invalidInput('FITS TDIM requires fixed binary dimensions')
      cards.set(`TDIM${n}`, `(${spec.dimensions.join(',')})`)
    }
    const field = readColumnLayout(cards, i, binary, width)
    if (!field.repeat || !field.byteLength)
      throw unsupportedOperation('Zero-width FITS fields cannot be written')
    if (
      field.dimensions &&
      (field.descriptor || field.dimensions.reduce((a, b) => a * b, 1) !== field.repeat)
    )
      throw invalidInput('FITS TDIM must exactly match a fixed column')
    if (!binary && field.code === 'A' && field.nullValue !== undefined)
      throw unsupportedOperation('FITS ASCII string nulls are not portable across readers')
    if (binary && field.nullValue !== undefined) integer(field.nullValue, field.code)
    if ((field.decimals ?? 0) > 100)
      throw unsupportedOperation('FITS ASCII precision is limited to 100 decimals')
    if (!binary && field.code !== 'A' && field.byteLength > 4096)
      throw limitExceeded('FITS ASCII numeric fields are limited to 4096 bytes')
    width = checkBytes(width + field.byteLength, Number.MAX_SAFE_INTEGER)
    fields.push(field)
  }
  return { cards, width, fields }
}

const textField = (target: Uint8Array, start: number, width: number, text: string): void => {
  if (typeof text !== 'string' || text.length > width || /[^ -~]/u.test(text))
    throw invalidInput('FITS table requires printable ASCII within the column width')
  for (let i = 0; i < text.length; i++) target[start + i] = text.charCodeAt(i)
  target.fill(32, start + text.length, start + width)
}

const asciiField = (
  data: Uint8Array,
  offset: number,
  field: FitsTableColumn,
  cell: FitsTableCell,
): void => {
  const { byteLength, code, nullValue, decimals = 0 } = field
  let text: string
  if (cell === null) {
    if (typeof nullValue !== 'string') throw invalidInput('FITS ASCII null needs TNULL')
    text = nullValue
  } else if (code === 'A') {
    if (typeof cell !== 'string') throw invalidInput('FITS ASCII character field requires a string')
    text = cell
  } else {
    if (code === 'I') {
      if (typeof cell !== 'bigint' && (typeof cell !== 'number' || !Number.isSafeInteger(cell)))
        throw invalidInput('FITS ASCII integer requires bigint or safe integer')
      if (typeof cell === 'bigint' && (cell >= 10n ** 4096n || cell <= -(10n ** 4096n)))
        throw limitExceeded('FITS ASCII integer exceeds 4096 digits')
      text = String(cell)
    } else {
      if (typeof cell !== 'number' || !Number.isFinite(cell))
        throw invalidInput('FITS ASCII real requires a finite number')
      if (code === 'F') {
        if (Math.abs(cell) >= 1e21)
          throw unsupportedOperation('Use ASCII D or E for magnitudes >= 1e21')
        text = cell.toFixed(decimals)
      } else {
        const [mantissa, exponent] = cell.toExponential(decimals).split('e')
        text = `${mantissa}${code}${Number(exponent) < 0 ? '-' : '+'}${String(Math.abs(Number(exponent))).padStart(2, '0')}`
      }
      if (Object.is(cell, -0)) text = `-${text}`
      if (!Number.isFinite(Number(text.replace('D', 'E'))))
        throw invalidInput('FITS rounded ASCII real is out of range')
    }
    text = text.padStart(byteLength)
  }
  if (cell !== null && text.trimEnd() === nullValue)
    throw invalidInput('FITS field collides with its null sentinel')
  textField(data, offset, byteLength, text)
}

const arrayCell = (value: FitsTableCell): value is readonly FitsTableValue[] => Array.isArray(value)

const variableCount = (field: FitsTableColumn, cell: FitsTableCell): number => {
  const count =
    (field.code === 'A' && typeof cell === 'string') || (field.code !== 'A' && arrayCell(cell))
      ? cell.length
      : undefined
  if (count === undefined) throw invalidInput('FITS variable fields require a string or an array')
  if (field.maxElements !== undefined && count > field.maxElements)
    throw invalidInput('FITS array exceeds the TFORM maximum')
  return count
}

const real = (view: DataView, offset: number, value: number, narrow: boolean): void => {
  if (typeof value !== 'number') throw invalidInput('FITS real fields require numbers')
  if (!narrow) view.setFloat64(offset, value)
  else {
    if (Number.isFinite(value) && !Number.isFinite(Math.fround(value)))
      throw invalidInput('FITS value overflows single precision')
    view.setFloat32(offset, value)
  }
}

const element = (
  view: DataView,
  offset: number,
  field: FitsTableColumn,
  index: number,
  value: FitsTableValue,
): void => {
  const { code, nullValue } = field
  if (code === 'L' || code === 'X') {
    if (code === 'L' && value === null) return
    if (typeof value !== 'boolean')
      throw invalidInput('FITS logical or bit fields require booleans')
    if (code === 'L') view.setUint8(offset + index, value ? 84 : 70)
    else if (value) {
      const pos = offset + Math.floor(index / 8)
      view.setUint8(pos, view.getUint8(pos) | (0x80 >>> (index % 8)))
    }
  } else if (code === 'E' || code === 'D') {
    if (value !== null && typeof value !== 'number')
      throw invalidInput('FITS real fields require numbers')
    real(view, offset + index * (code === 'E' ? 4 : 8), value ?? NaN, code === 'E')
  } else if (code === 'C' || code === 'M') {
    if (typeof value !== 'object')
      throw invalidInput('FITS complex field requires real and imaginary values')
    const width = code === 'C' ? 4 : 8
    const pos = offset + index * 2 * width
    real(view, pos, value === null ? NaN : value.real, width === 4)
    real(view, pos + width, value === null ? NaN : value.imaginary, width === 4)
  } else {
    const n = integer(value === null ? nullValue : value, code)
    if (value !== null && nullValue !== undefined && n === BigInt(nullValue))
      throw invalidInput('FITS field collides with its null sentinel')
    if (code === 'B') view.setUint8(offset + index, Number(n))
    else if (code === 'I') view.setInt16(offset + 2 * index, Number(n))
    else if (code === 'J') view.setInt32(offset + 4 * index, Number(n))
    else view.setBigInt64(offset + 8 * index, n)
  }
}

const binaryField = (
  data: Uint8Array,
  view: DataView,
  offset: number,
  field: FitsTableColumn,
  count: number,
  cell: FitsTableCell,
): void => {
  if (field.code === 'A' && (!field.dimensions || field.dimensions.length === 1)) {
    if (cell === null && !field.descriptor) return
    if (typeof cell !== 'string') throw invalidInput('FITS A field requires a string')
    textField(data, offset, count, cell)
  } else if (!field.descriptor && !field.dimensions && count === 1 && !arrayCell(cell)) {
    element(view, offset, field, 0, cell)
  } else {
    const width = field.code === 'A' ? (field.dimensions?.[0] ?? 1) : 1
    if (!arrayCell(cell) || cell.length * width !== count)
      throw invalidInput('FITS array length does not match its column')
    for (let i = 0; i < cell.length; i++) {
      const value = cell[i]
      if (value === undefined) throw invalidInput('Missing FITS element')
      if (field.code !== 'A') element(view, offset, field, i, value)
      else if (value !== null) {
        if (typeof value !== 'string') throw invalidInput('FITS string array requires strings')
        textField(data, offset + i * width, width, value)
      }
    }
  }
}

const pointer = (
  view: DataView,
  offset: number,
  descriptor: 'P' | 'Q',
  count: number,
  start: number,
): void => {
  if (descriptor === 'P') {
    if (count > 0x7fff_ffff || start > 0x7fff_ffff)
      throw limitExceeded('Use Q for larger FITS arrays or heap offsets')
    view.setInt32(offset, count)
    view.setInt32(offset + 4, start)
  } else {
    view.setBigInt64(offset, BigInt(count))
    view.setBigInt64(offset + 8, BigInt(start))
  }
}

export const planFitsTable = (
  table: FitsTableWriteOptions,
  maximum: number,
  signal?: AbortSignal,
) => {
  if (table.kind !== 'ascii' && table.kind !== 'binary')
    throw invalidInput('Invalid FITS table kind')
  const binary = table.kind === 'binary'
  const { columns, rows } = table
  if (!Array.isArray(rows)) throw invalidInput('FITS table rows must be an array')
  const { width, fields, cards } = layout(columns, binary)
  const fixed = checkBytes(width * rows.length, maximum)
  const peaks = new Uint32Array(fields.length)
  let length = fixed
  for (const row of rows) {
    throwIfAborted(signal)
    if (!Array.isArray(row) || row.length !== fields.length)
      throw invalidInput('Invalid FITS row width')
    for (const field of fields) {
      if (!field.descriptor) continue
      const count = variableCount(field, row[field.index])
      length = checkBytes(length + elementBytes(field.code, count), maximum)
      peaks[field.index] = Math.max(peaks[field.index] ?? 0, count)
    }
  }
  for (const field of fields) {
    if (field.descriptor && field.maxElements === undefined) {
      cards.set(
        `TFORM${field.index + 1}`,
        `1${field.descriptor}${field.code}(${peaks[field.index]})`,
      )
    }
  }
  let data: Uint8Array
  try {
    data = new Uint8Array(length)
  } catch {
    throw limitExceeded('FITS table exceeds the byte array limit')
  }
  const view = new DataView(data.buffer)
  let heap = fixed
  let start = 0
  for (const row of rows) {
    throwIfAborted(signal)
    for (const field of fields) {
      const cell: FitsTableCell | undefined = row[field.index]
      if (cell === undefined) throw invalidInput('FITS table cell is missing')
      const offset = start + field.byteOffset
      if (!binary) asciiField(data, offset, field, cell)
      else if (!field.descriptor) binaryField(data, view, offset, field, field.repeat, cell)
      else {
        const count = variableCount(field, cell)
        const pos = heap
        heap = checkBytes(heap + elementBytes(field.code, count), length)
        pointer(view, offset, field.descriptor, count, count ? pos - fixed : 0)
        binaryField(data, view, pos, field, count, cell)
      }
    }
    start += width
  }
  if (heap !== length || start !== fixed)
    throw invalidInput('FITS table size changed during encoding')
  return {
    cards: new Map<string, FitsHeaderValue>([
      ['BITPIX', 8],
      ['NAXIS', 2],
      ['NAXIS1', width],
      ['NAXIS2', rows.length],
      ['PCOUNT', length - fixed],
      ['GCOUNT', 1],
      ['TFIELDS', fields.length],
      ...cards,
    ]),
    data,
  }
}

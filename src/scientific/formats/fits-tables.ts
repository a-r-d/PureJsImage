import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import type { ImageLimits } from '../../limits.ts'
import { type ImageSource, readExactly } from '../../source.ts'
import type { FitsHdu, FitsHeaderValue } from './fits.ts'

export interface FitsComplex {
  readonly real: number
  readonly imaginary: number
}

/** Undefined elements are null. Binary K integers retain all 64 bits as bigint. */
export type FitsTableValue = number | bigint | boolean | string | FitsComplex | null
/** Arrays follow FITS storage order, with the first TDIM axis varying fastest. */
export type FitsTableCell = FitsTableValue | readonly FitsTableValue[]
/** Positional cells retain unnamed columns and duplicate column names. */
export type FitsTableRow = readonly FitsTableCell[]

export interface FitsTableReadOptions extends AbortOptions {
  /** Zero-based first row, defaulting to zero. */
  readonly start?: number
  /** Number of rows to materialize in this window. */
  readonly count: number
  /** Output order by zero-based index or unambiguous case-insensitive name. Defaults to all columns. */
  readonly columns?: readonly (string | number)[]
}

export interface FitsTable {
  readonly kind: 'ascii' | 'binary'
  readonly hdu: FitsHdu
  readonly rowCount: number
  readonly rowBytes: number
  readonly columns: readonly FitsTableColumn[]
  readRows(options: FitsTableReadOptions): Promise<readonly FitsTableRow[]>
  readColumn(
    column: string | number,
    options: Omit<FitsTableReadOptions, 'columns'>,
  ): Promise<readonly FitsTableCell[]>
}

const binaryBits = { L: 8, X: 1, B: 8, I: 16, J: 32, K: 64, A: 8, E: 32, D: 64, C: 64, M: 128 }
type BinaryCode = keyof typeof binaryBits
const isBinaryCode = (code: string): code is BinaryCode => Object.hasOwn(binaryBits, code)

interface FieldLayout {
  readonly code: BinaryCode | 'F'
  readonly byteLength: number
  readonly repeat: number
  readonly decimals?: number
  readonly descriptor?: 'P' | 'Q'
  readonly maxElements?: number
}

export interface FitsTableColumn extends FieldLayout {
  /** Zero-based position in the table. */
  readonly index: number
  readonly name?: string
  readonly unit?: string
  /** Original TFORM string. */
  readonly format: string
  /** Byte offset within each row, starting at zero. */
  readonly byteOffset: number
  readonly scale: number | bigint
  readonly zero: number | bigint
  readonly nullValue?: number | bigint | string
  readonly dimensions?: readonly number[]
}

export const elementBytes = (code: BinaryCode | 'F', count: number): number => {
  if (code === 'F') throw invalidInput('FITS F format requires an ASCII table')
  return Math.ceil((binaryBits[code] * count) / 8)
}

const checkedSize = (value: number): number => {
  if (!Number.isSafeInteger(value)) throw limitExceeded('FITS table size exceeds safe integers')
  if (value < 0) throw invalidInput('FITS table size must be non-negative')
  return value
}

const binaryLayout = (format: string): FieldLayout => {
  const match = /^(\d*)([PQ]?)([A-Z])(?:\((\d*)\))?$/u.exec(format)
  const code = match?.[3]
  if (!match || !code || !isBinaryCode(code)) {
    throw unsupportedOperation(`Unsupported FITS binary TFORM ${format}`)
  }
  const repeat = checkedSize(Number(match[1] || '1'))
  const descriptor = match[2]
  if (descriptor === 'P' || descriptor === 'Q') {
    if (repeat > 1) throw invalidInput('FITS P/Q descriptor repeat must be zero or one')
    return {
      code,
      repeat,
      descriptor,
      byteLength: repeat * (descriptor === 'P' ? 8 : 16),
      ...(match[4] ? { maxElements: checkedSize(Number(match[4])) } : {}),
    }
  }
  if (match[4] !== undefined) throw invalidInput('FITS array maximum requires a P/Q descriptor')
  return { code, repeat, byteLength: checkedSize(elementBytes(code, repeat)) }
}

/** Compressed image tiles also use the FITS binary table layout. */
export const readFitsBinaryWidth = (tform: string): number => binaryLayout(tform).byteLength

export const readFitsHeapDescriptor = (
  view: DataView,
  offset: number,
  descriptor: 'P' | 'Q',
): { count: number; offset: number } => {
  const wide = descriptor === 'Q'
  if (!Number.isSafeInteger(offset) || offset < 0 || offset + (wide ? 16 : 8) > view.byteLength) {
    throw invalidInput('FITS heap descriptor exceeds the table row')
  }
  const count = checkedSize(wide ? Number(view.getBigInt64(offset)) : view.getInt32(offset))
  // With no elements the offset is undefined (FITS 4.0 section 7.3.5).
  if (count === 0) return { count, offset: 0 }
  return {
    count,
    offset: checkedSize(wide ? Number(view.getBigInt64(offset + 8)) : view.getInt32(offset + 4)),
  }
}

const asciiLayout = (format: string): FieldLayout => {
  const match = /^([AIFED])(\d+)(?:\.(\d+))?$/u.exec(format)
  const code = match?.[1]
  if (!match || (code !== 'A' && code !== 'I' && code !== 'F' && code !== 'E' && code !== 'D')) {
    throw unsupportedOperation(`Unsupported FITS ASCII TFORM ${format}`)
  }
  const byteLength = checkedSize(Number(match[2]))
  if (!byteLength || (code === 'A' || code === 'I') !== (match[3] === undefined)) {
    throw invalidInput(`Invalid FITS ASCII TFORM ${format}`)
  }
  return {
    code,
    byteLength,
    repeat: 1,
    ...(match[3] === undefined ? {} : { decimals: checkedSize(Number(match[3])) }),
  }
}

type Header = ReadonlyMap<string, FitsHeaderValue>

const integer = (header: Header, keyword: string): number => {
  const value = header.get(keyword)
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw invalidInput(`FITS ${keyword} requires a safe integer`)
  }
  return value
}

const stringCard = (header: Header, keyword: string): string | undefined => {
  const value = header.get(keyword)
  if (value !== undefined && typeof value !== 'string') {
    throw invalidInput(`FITS ${keyword} requires a string`)
  }
  return value
}

const readDimensions = (value: string): readonly number[] => {
  if (!/^\(\s*\d+(?:\s*,\s*\d+)*\s*\)$/u.test(value)) {
    throw invalidInput('Invalid FITS table TDIM')
  }
  const dimensions = value.slice(1, -1).split(',').map(Number)
  if (dimensions.some((length) => !Number.isSafeInteger(length) || length < 1)) {
    throw invalidInput('FITS TDIM requires positive integers')
  }
  return Object.freeze(dimensions)
}

const elementCount = (dimensions: readonly number[]): number =>
  checkedSize(dimensions.reduce((count, length) => count * length, 1))

export const readColumnLayout = (
  header: Header,
  index: number,
  binary: boolean,
  nextOffset: number,
): FitsTableColumn => {
  const n = index + 1
  const format = stringCard(header, `TFORM${n}`)
  if (!format) throw invalidInput(`FITS table requires TFORM${n}`)
  const layout = binary ? binaryLayout(format) : asciiLayout(format)
  const byteOffset = binary ? nextOffset : integer(header, `TBCOL${n}`) - 1
  const name = stringCard(header, `TTYPE${n}`)
  const unit = stringCard(header, `TUNIT${n}`)
  const scale = header.get(`TSCAL${n}`) ?? 1
  const zero = header.get(`TZERO${n}`) ?? 0
  const nullValue = header.get(`TNULL${n}`)
  const tdim = binary ? stringCard(header, `TDIM${n}`) : undefined
  const dimensions = tdim === undefined ? undefined : readDimensions(tdim)
  if (dimensions && layout.descriptor === undefined && elementCount(dimensions) > layout.repeat) {
    throw invalidInput(`FITS TDIM${n} exceeds the field length`)
  }
  if (
    (typeof scale !== 'number' && typeof scale !== 'bigint') ||
    (typeof zero !== 'number' && typeof zero !== 'bigint')
  ) {
    throw invalidInput(`Invalid FITS table scaling for column ${n}`)
  }
  const code = layout.code
  if (
    (code === 'A' || code === 'X' || code === 'L') &&
    (header.has(`TSCAL${n}`) || header.has(`TZERO${n}`))
  ) {
    throw invalidInput(`FITS table column ${n} does not support scaling`)
  }
  if (nullValue !== undefined) {
    if (binary) {
      if (
        !['B', 'I', 'J', 'K'].includes(code) ||
        (typeof nullValue !== 'bigint' &&
          (typeof nullValue !== 'number' || !Number.isSafeInteger(nullValue)))
      ) {
        throw invalidInput(`FITS binary TNULL${n} requires an integer column and value`)
      }
    } else if (typeof nullValue !== 'string' || nullValue.length > layout.byteLength) {
      throw invalidInput(`Invalid FITS ASCII TNULL${n}`)
    }
  }
  return Object.freeze({
    index,
    format,
    ...layout,
    byteOffset,
    scale,
    zero,
    ...(name === undefined ? {} : { name }),
    ...(unit === undefined ? {} : { unit }),
    ...(nullValue === undefined ? {} : { nullValue }),
    ...(dimensions === undefined ? {} : { dimensions }),
  })
}

const physicalInteger = (raw: number | bigint, column: FitsTableColumn): FitsTableValue => {
  const { scale, zero, nullValue } = column
  if (
    (typeof nullValue === 'number' || typeof nullValue === 'bigint') &&
    BigInt(raw) === BigInt(nullValue)
  )
    return null
  if (scale === 1 && zero === 0) return raw
  if (
    (typeof scale === 'bigint' || Number.isSafeInteger(scale)) &&
    (typeof zero === 'bigint' || Number.isSafeInteger(zero))
  ) {
    const value = BigInt(raw) * BigInt(scale) + BigInt(zero)
    return typeof raw === 'bigint' || !Number.isSafeInteger(Number(value)) ? value : Number(value)
  }
  if (!Number.isSafeInteger(Number(raw))) {
    throw unsupportedOperation(
      'FITS fractional scaling of integers outside the safe number range is unsupported',
    )
  }
  return Number(raw) * Number(scale) + Number(zero)
}

const physicalReal = (raw: number, column: FitsTableColumn): number | null => {
  if (Number.isNaN(raw)) return null
  if (column.scale === 1 && column.zero === 0) return raw
  return raw * Number(column.scale) + Number(column.zero)
}

const decoder = new TextDecoder()

const readText = (
  view: DataView,
  offset: number,
  width: number,
  binary: boolean,
): string | null => {
  let end = offset + width
  for (let i = offset; i < end; i++) {
    const byte = view.getUint8(i)
    if (binary && byte === 0) {
      if (i === offset) return null
      end = i
      break
    }
    if (byte < 32 || byte > 126) throw invalidInput('FITS table field contains non-ASCII text')
  }
  return decoder
    .decode(new Uint8Array(view.buffer, view.byteOffset + offset, end - offset))
    .trimEnd()
}

const asciiValue = (view: DataView, offset: number, column: FitsTableColumn): FitsTableValue => {
  const text = readText(view, offset, column.byteLength, false)
  if (text === null || text === column.nullValue) return null
  if (column.code === 'A') return text
  const field = text.trimStart() || '0'
  // Bound conversion of hostile, exceptionally long decimal integers.
  if (field.length > 4096) throw limitExceeded('FITS ASCII numeric value exceeds 4096 characters')
  if (column.code === 'I') {
    if (!/^[+-]?\d+$/u.test(field)) throw invalidInput('Invalid FITS ASCII integer')
    const raw = Number(field)
    return physicalInteger(Number.isSafeInteger(raw) ? raw : BigInt(field), column)
  }
  // FITS 4.0 section 7.2.5 allows implicit decimal points and bare signed exponents.
  const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(?:[DE]([+-]?\d+)|([+-]\d+))?$/u.exec(field)
  const digits = match?.[1]
  if (!digits) throw invalidInput('Invalid FITS ASCII real number')
  const power =
    Number(match[2] ?? match[3] ?? 0) - (digits.includes('.') ? 0 : (column.decimals ?? 0))
  const raw = Number(`${digits}e${power}`)
  if (
    !Number.isSafeInteger(power) ||
    !Number.isFinite(raw) ||
    (raw === 0 && /[1-9]/u.test(digits))
  ) {
    throw unsupportedOperation('FITS ASCII real value exceeds the supported numeric range')
  }
  return physicalReal(raw, column)
}

const binaryElement = (
  view: DataView,
  offset: number,
  index: number,
  column: FitsTableColumn,
): FitsTableValue => {
  const code = column.code
  if (code === 'X') return (view.getUint8(offset + (index >>> 3)) & (0x80 >>> (index & 7))) !== 0
  if (code === 'L') {
    const value = view.getUint8(offset + index)
    if (value === 0) return null
    if (value === 0x54) return true
    if (value === 0x46) return false
    throw invalidInput('Invalid FITS binary logical value')
  }
  if (code === 'B') return physicalInteger(view.getUint8(offset + index), column)
  if (code === 'I') return physicalInteger(view.getInt16(offset + index * 2), column)
  if (code === 'J') return physicalInteger(view.getInt32(offset + index * 4), column)
  if (code === 'K') return physicalInteger(view.getBigInt64(offset + index * 8), column)
  if (code === 'E') return physicalReal(view.getFloat32(offset + index * 4), column)
  if (code === 'D') return physicalReal(view.getFloat64(offset + index * 8), column)
  if (code !== 'C' && code !== 'M') throw invalidInput('Invalid FITS binary element type')
  const position = offset + index * (code === 'C' ? 8 : 16)
  const raw = code === 'C' ? view.getFloat32(position) : view.getFloat64(position)
  const imaginary = code === 'C' ? view.getFloat32(position + 4) : view.getFloat64(position + 8)
  const real = physicalReal(raw, column)
  if (real === null || Number.isNaN(imaginary)) return null
  return { real, imaginary: imaginary * Number(column.scale) }
}

const binaryCell = (
  view: DataView,
  offset: number,
  column: FitsTableColumn,
  count: number,
): FitsTableCell => {
  const { dimensions } = column
  // TDIM may designate fewer values than the storage width. Trailing fill is undefined.
  const length = dimensions && count > 0 ? elementCount(dimensions) : count
  if (length > count) throw invalidInput('FITS TDIM exceeds the stored array length')
  if (column.code === 'A' && (!dimensions || dimensions.length === 1)) {
    return readText(view, offset, length, true)
  }
  if (count === 1 && !column.descriptor && !dimensions)
    return binaryElement(view, offset, 0, column)
  const values: FitsTableValue[] = []
  if (column.code === 'A') {
    const width = dimensions?.[0] ?? length
    for (let i = 0; i < length; i += width) values.push(readText(view, offset + i, width, true))
  } else {
    for (let i = 0; i < length; i++) values.push(binaryElement(view, offset, i, column))
  }
  return values
}

const selectColumn = (
  columns: readonly FitsTableColumn[],
  selector: string | number,
): FitsTableColumn => {
  if (typeof selector === 'string') {
    const name = selector.toUpperCase()
    const matches = columns.filter((column) => column.name?.toUpperCase() === name)
    if (matches.length > 1) throw invalidInput(`Ambiguous FITS column ${selector}, use an index`)
    if (matches[0]) return matches[0]
  } else if (Number.isSafeInteger(selector)) {
    const column = columns[selector]
    if (column) return column
  }
  throw invalidInput(`Unknown FITS column ${selector}`)
}

// Account for boxed values, strings and arrays as well as the encoded byte ranges.
// This bounds window materialization even for packed bits and repeated heap pointers.
const valueBudget = (column: FitsTableColumn, count: number): number => {
  if (column.code === 'A') {
    const width = column.dimensions?.[0] ?? 0
    return 2 * count + (width > 0 ? 32 * Math.ceil(count / width) : 0)
  }
  return count * (column.code === 'C' || column.code === 'M' ? 64 : 32)
}

const dataView = (bytes: Uint8Array): DataView =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

const tableLayout = (hdu: FitsHdu) => {
  const binary = hdu.extensionType === 'BINTABLE'
  if (!binary && hdu.extensionType !== 'TABLE')
    throw unsupportedOperation('FITS HDU is not a table')
  const header = new Map<string, FitsHeaderValue>()
  for (const card of hdu.cards) {
    if (card.kind === 'value' && card.value !== undefined) header.set(card.keyword, card.value)
  }
  if (header.get('ZIMAGE') === true || header.get('ZTABLE') === true) {
    throw unsupportedOperation('Compressed FITS extensions cannot be opened as tables')
  }
  const [rowBytes, rowCount] = hdu.dimensions
  if (
    hdu.bitpix !== 8 ||
    hdu.dimensions.length !== 2 ||
    rowBytes === undefined ||
    rowCount === undefined ||
    header.get('GCOUNT') !== 1 ||
    (!binary && header.get('PCOUNT') !== 0)
  ) {
    throw invalidInput('Invalid FITS table dimensions or group counts')
  }
  const fields = integer(header, 'TFIELDS')
  if (hdu.cards[7]?.keyword !== 'TFIELDS' || fields < 0 || fields > 999) {
    throw invalidInput('FITS table requires TFIELDS from 0 through 999 immediately after GCOUNT')
  }
  for (const keyword of header.keys()) {
    const match = /^(?:TFORM|TBCOL)(\d+)$/u.exec(keyword)
    if (match && (Number(match[1]) < 1 || Number(match[1]) > fields)) {
      throw invalidInput(`FITS ${keyword} is outside TFIELDS`)
    }
  }
  const tableBytes = rowBytes * rowCount
  const heapStart = header.has('THEAP') ? integer(header, 'THEAP') : tableBytes
  const heapBytes = hdu.dataByteLength - heapStart
  if (
    heapStart < tableBytes ||
    heapBytes < 0 ||
    (header.has('THEAP') && header.get('PCOUNT') === 0)
  ) {
    throw invalidInput('FITS THEAP is outside the supplemental data area')
  }
  const columns: FitsTableColumn[] = []
  let nextOffset = 0
  for (let i = 0; i < fields; i++) {
    const column = readColumnLayout(header, i, binary, nextOffset)
    if (column.byteOffset < 0 || column.byteLength > rowBytes - column.byteOffset) {
      throw invalidInput(`FITS table column ${i + 1} exceeds the row`)
    }
    nextOffset = column.byteOffset + column.byteLength
    columns.push(column)
  }
  if (binary && nextOffset !== rowBytes)
    throw invalidInput('FITS binary row width disagrees with NAXIS1')
  return { binary, rowBytes, rowCount, heapStart, heapBytes, columns: Object.freeze(columns) }
}

export const openFitsTable = (
  source: ImageSource,
  hdu: FitsHdu,
  limits: Readonly<ImageLimits>,
): FitsTable => {
  const { binary, rowBytes, rowCount, heapStart, heapBytes, columns } = tableLayout(hdu)
  const readRows: FitsTable['readRows'] = async (options) => {
    const { start = 0, count, signal } = options
    throwIfAborted(signal)
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(count) ||
      start < 0 ||
      count < 0 ||
      count > rowCount - start
    ) {
      throw invalidInput('FITS table window is outside the rows')
    }
    if (options.columns !== undefined && !Array.isArray(options.columns)) {
      throw invalidInput('FITS column selection requires an array')
    }
    const selected =
      options.columns === undefined
        ? columns
        : Array.from(options.columns, (selector) => selectColumn(columns, selector))
    if (count === 0) return []
    let selectedBytes = 0
    let rowBudget = 64
    for (const column of selected) {
      selectedBytes += column.byteLength
      rowBudget += 64 + column.byteLength
      if (!column.descriptor)
        rowBudget += valueBudget(column, binary ? column.repeat : column.byteLength)
    }
    let remaining = limits.maxDecodedBytes - rowBudget * count
    if (count > 0xffff_ffff || remaining < 0) {
      throw limitExceeded('FITS table window exceeds maxDecodedBytes')
    }

    const rows: FitsTableRow[] = []
    const readOptions = signal === undefined ? {} : { signal }
    // For many short records (e.g. a light curve), read contiguous rows in one
    // bounded range. Sparse or very wide rows still fetch only the selected fields.
    const hasHeap = selected.some((column) => column.descriptor !== undefined)
    const dense =
      selectedBytes >= rowBytes / 2 || (rowBytes <= 128 && selectedBytes >= rowBytes / 8)
    const blockBytes = Math.min(65536, limits.maxDecodedBytes)
    const blockRows =
      rowBytes > 0 && ((binary && selected === columns) || (count >= 8 && dense))
        ? Math.floor(blockBytes / rowBytes)
        : 0
    let blockStart = start
    let blockEnd = start
    let block: DataView | undefined
    for (let index = start; index < start + count; index++) {
      const row: FitsTableCell[] = []
      const base = hdu.dataByteOffset + index * rowBytes
      if (blockRows > 0 && index === blockEnd) {
        blockStart = index
        blockEnd = Math.min(index + blockRows, start + count)
        const data = await readExactly(source, base, (blockEnd - index) * rowBytes, readOptions)
        // ImageSource may reuse its buffer on the next (heap) read.
        block = dataView(hasHeap ? new Uint8Array(data) : data)
      }
      for (const column of selected) {
        if (column.byteLength === 0) {
          row.push([])
          continue
        }
        const view =
          block ??
          dataView(
            await readExactly(source, base + column.byteOffset, column.byteLength, readOptions),
          )
        const offset = block ? (index - blockStart) * rowBytes + column.byteOffset : 0
        if (!binary) {
          row.push(asciiValue(view, offset, column))
        } else if (!column.descriptor) {
          row.push(binaryCell(view, offset, column, column.repeat))
        } else {
          const pointer = readFitsHeapDescriptor(view, offset, column.descriptor)
          const bytes = elementBytes(column.code, pointer.count)
          if (
            (column.maxElements !== undefined && pointer.count > column.maxElements) ||
            bytes > heapBytes - pointer.offset
          ) {
            throw invalidInput('FITS array descriptor exceeds its maximum or heap bounds')
          }
          remaining -= bytes + valueBudget(column, pointer.count)
          if (pointer.count > 0xffff_ffff || remaining < 0) {
            throw limitExceeded('FITS table arrays exceed maxDecodedBytes')
          }
          const payload =
            bytes === 0
              ? view
              : dataView(
                  await readExactly(
                    source,
                    hdu.dataByteOffset + heapStart + pointer.offset,
                    bytes,
                    readOptions,
                  ),
                )
          row.push(binaryCell(payload, 0, column, pointer.count))
        }
      }
      throwIfAborted(signal)
      rows.push(row)
    }
    return rows
  }
  return Object.freeze({
    kind: binary ? 'binary' : 'ascii',
    hdu,
    rowCount,
    rowBytes,
    columns,
    readRows,
    async readColumn(column: string | number, options: Omit<FitsTableReadOptions, 'columns'>) {
      const rows = await readRows({ ...options, columns: [column] })
      return rows.map((row) => row[0] ?? null)
    },
  })
}

import {
  ImageError,
  invalidInput,
  limitExceeded,
  truncatedInput,
  unsupportedOperation,
} from '../errors.ts'

const faxLookupBits = 13
const faxLookupSize = 1 << faxLookupBits

interface FaxCode {
  readonly run: number
  readonly bits: string
}

interface FaxCodeLookup {
  readonly runs: Int16Array
  readonly lengths: Uint8Array
}

const whiteTerminatingCodes = [
  '00110101',
  '000111',
  '0111',
  '1000',
  '1011',
  '1100',
  '1110',
  '1111',
  '10011',
  '10100',
  '00111',
  '01000',
  '001000',
  '000011',
  '110100',
  '110101',
  '101010',
  '101011',
  '0100111',
  '0001100',
  '0001000',
  '0010111',
  '0000011',
  '0000100',
  '0101000',
  '0101011',
  '0010011',
  '0100100',
  '0011000',
  '00000010',
  '00000011',
  '00011010',
  '00011011',
  '00010010',
  '00010011',
  '00010100',
  '00010101',
  '00010110',
  '00010111',
  '00101000',
  '00101001',
  '00101010',
  '00101011',
  '00101100',
  '00101101',
  '00000100',
  '00000101',
  '00001010',
  '00001011',
  '01010010',
  '01010011',
  '01010100',
  '01010101',
  '00100100',
  '00100101',
  '01011000',
  '01011001',
  '01011010',
  '01011011',
  '01001010',
  '01001011',
  '00110010',
  '00110011',
  '00110100',
] as const

const blackTerminatingCodes = [
  '0000110111',
  '010',
  '11',
  '10',
  '011',
  '0011',
  '0010',
  '00011',
  '000101',
  '000100',
  '0000100',
  '0000101',
  '0000111',
  '00000100',
  '00000111',
  '000011000',
  '0000010111',
  '0000011000',
  '0000001000',
  '00001100111',
  '00001101000',
  '00001101100',
  '00000110111',
  '00000101000',
  '00000010111',
  '00000011000',
  '000011001010',
  '000011001011',
  '000011001100',
  '000011001101',
  '000001101000',
  '000001101001',
  '000001101010',
  '000001101011',
  '000011010010',
  '000011010011',
  '000011010100',
  '000011010101',
  '000011010110',
  '000011010111',
  '000001101100',
  '000001101101',
  '000011011010',
  '000011011011',
  '000001010100',
  '000001010101',
  '000001010110',
  '000001010111',
  '000001100100',
  '000001100101',
  '000001010010',
  '000001010011',
  '000000100100',
  '000000110111',
  '000000111000',
  '000000100111',
  '000000101000',
  '000001011000',
  '000001011001',
  '000000101011',
  '000000101100',
  '000001011010',
  '000001100110',
  '000001100111',
] as const

const whiteMakeupCodes: readonly FaxCode[] = [
  { run: 64, bits: '11011' },
  { run: 128, bits: '10010' },
  { run: 192, bits: '010111' },
  { run: 256, bits: '0110111' },
  { run: 320, bits: '00110110' },
  { run: 384, bits: '00110111' },
  { run: 448, bits: '01100100' },
  { run: 512, bits: '01100101' },
  { run: 576, bits: '01101000' },
  { run: 640, bits: '01100111' },
  { run: 704, bits: '011001100' },
  { run: 768, bits: '011001101' },
  { run: 832, bits: '011010010' },
  { run: 896, bits: '011010011' },
  { run: 960, bits: '011010100' },
  { run: 1024, bits: '011010101' },
  { run: 1088, bits: '011010110' },
  { run: 1152, bits: '011010111' },
  { run: 1216, bits: '011011000' },
  { run: 1280, bits: '011011001' },
  { run: 1344, bits: '011011010' },
  { run: 1408, bits: '011011011' },
  { run: 1472, bits: '010011000' },
  { run: 1536, bits: '010011001' },
  { run: 1600, bits: '010011010' },
  { run: 1664, bits: '011000' },
  { run: 1728, bits: '010011011' },
]

const blackMakeupCodes: readonly FaxCode[] = [
  { run: 64, bits: '0000001111' },
  { run: 128, bits: '000011001000' },
  { run: 192, bits: '000011001001' },
  { run: 256, bits: '000001011011' },
  { run: 320, bits: '000000110011' },
  { run: 384, bits: '000000110100' },
  { run: 448, bits: '000000110101' },
  { run: 512, bits: '0000001101100' },
  { run: 576, bits: '0000001101101' },
  { run: 640, bits: '0000001001010' },
  { run: 704, bits: '0000001001011' },
  { run: 768, bits: '0000001001100' },
  { run: 832, bits: '0000001001101' },
  { run: 896, bits: '0000001110010' },
  { run: 960, bits: '0000001110011' },
  { run: 1024, bits: '0000001110100' },
  { run: 1088, bits: '0000001110101' },
  { run: 1152, bits: '0000001110110' },
  { run: 1216, bits: '0000001110111' },
  { run: 1280, bits: '0000001010010' },
  { run: 1344, bits: '0000001010011' },
  { run: 1408, bits: '0000001010100' },
  { run: 1472, bits: '0000001010101' },
  { run: 1536, bits: '0000001011010' },
  { run: 1600, bits: '0000001011011' },
  { run: 1664, bits: '0000001100100' },
  { run: 1728, bits: '0000001100101' },
]

const additionalMakeupCodes: readonly FaxCode[] = [
  { run: 1792, bits: '00000001000' },
  { run: 1856, bits: '00000001100' },
  { run: 1920, bits: '00000001101' },
  { run: 1984, bits: '000000010010' },
  { run: 2048, bits: '000000010011' },
  { run: 2112, bits: '000000010100' },
  { run: 2176, bits: '000000010101' },
  { run: 2240, bits: '000000010110' },
  { run: 2304, bits: '000000010111' },
  { run: 2368, bits: '000000011100' },
  { run: 2432, bits: '000000011101' },
  { run: 2496, bits: '000000011110' },
  { run: 2560, bits: '000000011111' },
]

const buildFaxCodeLookup = (
  terminatingCodes: readonly string[],
  makeupCodes: readonly FaxCode[],
): FaxCodeLookup => {
  const runs = new Int16Array(faxLookupSize)
  const lengths = new Uint8Array(faxLookupSize)
  const add = (run: number, bits: string): void => {
    const length = bits.length
    const prefix = Number.parseInt(bits, 2) << (faxLookupBits - length)
    const variants = 1 << (faxLookupBits - length)
    for (let suffix = 0; suffix < variants; suffix += 1) {
      const index = prefix | suffix
      if ((lengths[index] ?? 0) !== 0) throw new Error('Conflicting CCITT Huffman codes')
      runs[index] = run
      lengths[index] = length
    }
  }
  for (let run = 0; run < terminatingCodes.length; run += 1) {
    const bits = terminatingCodes[run]
    if (bits === undefined) throw new Error('Missing CCITT terminating code')
    add(run, bits)
  }
  for (const code of makeupCodes) add(code.run, code.bits)
  for (const code of additionalMakeupCodes) add(code.run, code.bits)
  return { runs, lengths }
}

const whiteFaxCodes = buildFaxCodeLookup(whiteTerminatingCodes, whiteMakeupCodes)
const blackFaxCodes = buildFaxCodeLookup(blackTerminatingCodes, blackMakeupCodes)

class FaxBitReader {
  readonly #data: Uint8Array
  readonly #fillOrder: number
  #bitOffset = 0

  readonly coding: string

  constructor(data: Uint8Array, fillOrder: number, coding: string) {
    this.coding = coding
    this.#data = data
    this.#fillOrder = fillOrder
  }

  get remaining(): number {
    return this.#data.byteLength * 8 - this.#bitOffset
  }

  readBit(): number | undefined {
    if (this.#bitOffset >= this.#data.byteLength * 8) return undefined
    const byte = this.#data[this.#bitOffset >>> 3] ?? 0
    const bitWithinByte = this.#bitOffset & 7
    this.#bitOffset += 1
    return (byte >>> (this.#fillOrder === 1 ? 7 - bitWithinByte : bitWithinByte)) & 1
  }

  peek(width: number): number {
    let value = 0
    for (let bit = 0; bit < width; bit += 1) {
      const absolute = this.#bitOffset + bit
      value <<= 1
      if (absolute >= this.#data.byteLength * 8) continue
      const byte = this.#data[absolute >>> 3] ?? 0
      const bitWithinByte = absolute & 7
      value |= (byte >>> (this.#fillOrder === 1 ? 7 - bitWithinByte : bitWithinByte)) & 1
    }
    return value
  }

  skip(width: number): boolean {
    if (width > this.remaining) return false
    this.#bitOffset += width
    return true
  }

  alignByte(): void {
    const padding = -this.#bitOffset & 7
    if (padding <= this.remaining) this.#bitOffset += padding
  }
}

const faxBit = (reader: FaxBitReader, label: string): number => {
  const bit = reader.readBit()
  if (bit === undefined) throw truncatedInput(`${reader.coding} ${label} is truncated`)
  return bit
}

const decodeFaxMode = (reader: FaxBitReader): number => {
  let leadingZeros = 0
  while (faxBit(reader, 'mode code') === 0) {
    leadingZeros += 1
    if (leadingZeros > 6) throw invalidInput(`${reader.coding} mode code is invalid`)
  }
  if (leadingZeros === 0) return 0
  if (leadingZeros === 1) return faxBit(reader, 'vertical mode') === 1 ? 1 : -1
  if (leadingZeros === 2) return 4
  if (leadingZeros === 3) return 5
  if (leadingZeros === 4) return faxBit(reader, 'vertical mode') === 1 ? 2 : -2
  if (leadingZeros === 5) return faxBit(reader, 'vertical mode') === 1 ? 3 : -3
  throw unsupportedOperation(`${reader.coding} uncompressed mode is unsupported`)
}

const decodeFaxRun = (reader: FaxBitReader, lookup: FaxCodeLookup, maximumRun: number): number => {
  let total = 0
  while (true) {
    if (reader.remaining === 0) throw truncatedInput(`${reader.coding} run is truncated`)
    const index = reader.peek(faxLookupBits)
    const length = lookup.lengths[index] ?? 0
    if (length === 0) {
      if (reader.remaining < faxLookupBits) {
        throw truncatedInput(`${reader.coding} run is truncated`)
      }
      throw invalidInput(`${reader.coding} run code is invalid`)
    }
    if (!reader.skip(length)) throw truncatedInput(`${reader.coding} run is truncated`)
    const run = lookup.runs[index] ?? 0
    total += run
    if (total > maximumRun) throw invalidInput(`${reader.coding} run exceeds the row`)
    if (run < 64) return total
  }
}

const fillFaxBlack = (output: Uint8Array, rowOffset: number, start: number, end: number): void => {
  let x = start
  while (x < end && (x & 7) !== 0) {
    const offset = rowOffset + (x >>> 3)
    output[offset] = (output[offset] ?? 0) | (0x80 >>> (x & 7))
    x += 1
  }
  const fullByteEnd = end & ~7
  if (x < fullByteEnd) {
    output.fill(0xff, rowOffset + (x >>> 3), rowOffset + (fullByteEnd >>> 3))
    x = fullByteEnd
  }
  while (x < end) {
    const offset = rowOffset + (x >>> 3)
    output[offset] = (output[offset] ?? 0) | (0x80 >>> (x & 7))
    x += 1
  }
}

const finishFaxChanges = (changes: Int32Array, count: number, width: number): number => {
  let outputCount = count
  while (
    outputCount < 2 ||
    changes[outputCount - 1] !== width ||
    changes[outputCount - 2] !== width
  ) {
    if (outputCount >= changes.length) {
      throw invalidInput('CCITT fax row has too many changing elements')
    }
    changes[outputCount] = width
    outputCount += 1
  }
  return outputCount
}

const decodeFax1dRow = (
  reader: FaxBitReader,
  width: number,
  output: Uint8Array,
  rowOffset: number,
  changes: Int32Array,
): number => {
  let x = 0
  let color = 0
  let changeCount = 0
  let runs = 0
  while (x < width) {
    runs += 1
    if (runs > width * 2 + 4) throw invalidInput('CCITT fax row does not make progress')
    const run = decodeFaxRun(reader, color === 0 ? whiteFaxCodes : blackFaxCodes, width - x)
    const end = x + run
    if (color === 1) fillFaxBlack(output, rowOffset, x, end)
    if (changeCount >= changes.length) {
      throw invalidInput('CCITT fax row has too many changing elements')
    }
    changes[changeCount] = end
    changeCount += 1
    x = end
    color ^= 1
  }
  return finishFaxChanges(changes, changeCount, width)
}

const decodeFax2dRow = (
  reader: FaxBitReader,
  width: number,
  output: Uint8Array,
  rowOffset: number,
  referenceChanges: Int32Array,
  referenceCount: number,
  codingChanges: Int32Array,
): number => {
  let a0 = 0
  let codingColor = 0
  let codingCount = 0
  let atLineStart = true
  let modes = 0

  while (a0 < width) {
    modes += 1
    if (modes > width * 2 + 4) throw invalidInput('CCITT fax row does not make progress')
    const mode = decodeFaxMode(reader)
    if (mode === 4) {
      const firstRun = decodeFaxRun(
        reader,
        codingColor === 0 ? whiteFaxCodes : blackFaxCodes,
        width - a0,
      )
      const a1 = a0 + firstRun
      const secondRun = decodeFaxRun(
        reader,
        codingColor === 0 ? blackFaxCodes : whiteFaxCodes,
        width - a1,
      )
      const a2 = a1 + secondRun
      if (a2 <= a0) throw invalidInput('CCITT fax horizontal mode is empty')
      if (codingColor === 0) fillFaxBlack(output, rowOffset, a1, a2)
      else fillFaxBlack(output, rowOffset, a0, a1)
      if (codingCount + 2 > codingChanges.length) {
        throw invalidInput('CCITT fax row has too many changing elements')
      }
      codingChanges[codingCount] = a1
      codingChanges[codingCount + 1] = a2
      codingCount += 2
      a0 = a2
      atLineStart = false
      continue
    }

    let referenceIndex = codingColor === 0 ? 0 : 1
    while (referenceIndex < referenceCount) {
      const change = referenceChanges[referenceIndex] ?? width
      if (change > a0 || (atLineStart && change === a0)) break
      referenceIndex += 2
    }
    const b1 = referenceChanges[referenceIndex] ?? width
    const b2 = referenceChanges[referenceIndex + 1] ?? width
    if (mode === 5) {
      if (b2 <= a0 || b2 > width) throw invalidInput('CCITT fax pass mode is invalid')
      if (codingColor === 1) fillFaxBlack(output, rowOffset, a0, b2)
      a0 = b2
      atLineStart = false
      continue
    }

    const a1 = b1 + mode
    if (a1 < a0 || a1 > width) {
      throw invalidInput('CCITT fax vertical mode exceeds the row')
    }
    if (codingColor === 1) fillFaxBlack(output, rowOffset, a0, a1)
    if (codingCount >= codingChanges.length) {
      throw invalidInput('CCITT fax row has too many changing elements')
    }
    codingChanges[codingCount] = a1
    codingCount += 1
    a0 = a1
    codingColor ^= 1
    atLineStart = false
  }
  return finishFaxChanges(codingChanges, codingCount, width)
}

export const decodeCcittGroup4 = (
  encoded: Uint8Array,
  width: number,
  rows: number,
  rowBytes: number,
  fillOrder: number,
): Uint8Array => {
  const output = new Uint8Array(rowBytes * rows)
  const reader = new FaxBitReader(encoded, fillOrder, 'TIFF CCITT Group 4')
  let referenceChanges = new Int32Array(width + 2)
  let codingChanges = new Int32Array(width + 2)
  referenceChanges[0] = width
  referenceChanges[1] = width
  let referenceCount = 2

  for (let row = 0; row < rows; row += 1) {
    const codingCount = decodeFax2dRow(
      reader,
      width,
      output,
      row * rowBytes,
      referenceChanges,
      referenceCount,
      codingChanges,
    )
    const previousReference = referenceChanges
    referenceChanges = codingChanges
    referenceCount = codingCount
    codingChanges = previousReference
  }

  return output
}

const readFaxEol = (reader: FaxBitReader): void => {
  let zeros = 0
  while (true) {
    const bit = faxBit(reader, 'end-of-line code')
    if (bit === 0) {
      zeros += 1
      continue
    }
    if (zeros < 11) throw invalidInput('TIFF CCITT Group 3 end-of-line code is invalid')
    return
  }
}

export const decodeCcittModifiedHuffman = (
  encoded: Uint8Array,
  width: number,
  rows: number,
  rowBytes: number,
  fillOrder: number,
): Uint8Array => {
  const output = new Uint8Array(rowBytes * rows)
  const reader = new FaxBitReader(encoded, fillOrder, 'TIFF CCITT Modified Huffman')
  const changes = new Int32Array(width + 2)
  for (let row = 0; row < rows; row += 1) {
    decodeFax1dRow(reader, width, output, row * rowBytes, changes)
    reader.alignByte()
  }
  return output
}

// The NITF 2DH profile uses an unpadded EOL followed by a K=4 mode bit.
// Keep the TIFF reader's other Group 3 framing options separate.
function taggedEol(reader: FaxBitReader, oneDimensional: boolean) {
  if (reader.remaining < 13) throw truncatedInput('Truncated Group 3 tagged EOL')
  if (reader.peek(13) !== (oneDimensional ? 3 : 2))
    throw invalidInput('Invalid Group 3 2DH row marker or mode')
  reader.skip(13)
}

const decodeCcittGroup3Rows = (
  encoded: Uint8Array,
  width: number,
  rows: number,
  rowBytes: number,
  fillOrder: number,
  twoDimensional: boolean,
  framing: 'eol' | 'no-eol' | '2dh',
): Uint8Array => {
  const strict2dh = framing === '2dh'
  const output = new Uint8Array(rowBytes * rows)
  const reader = new FaxBitReader(
    encoded,
    fillOrder,
    strict2dh ? 'NITF C1 2DH' : 'TIFF CCITT Group 3',
  )
  let referenceChanges = new Int32Array(width + 2)
  let codingChanges = new Int32Array(width + 2)
  referenceChanges[0] = width
  referenceChanges[1] = width
  let referenceCount = 2
  for (let row = 0; row < rows; row += 1) {
    let oneDimensional: boolean
    if (strict2dh) {
      oneDimensional = row % 4 === 0
      taggedEol(reader, oneDimensional)
    } else {
      if (framing === 'eol') readFaxEol(reader)
      oneDimensional = !twoDimensional || faxBit(reader, 'line mode') === 1
    }
    if (row === 0 && !oneDimensional) {
      throw invalidInput('TIFF CCITT Group 3 strip must begin with a one-dimensional row')
    }
    const codingCount = oneDimensional
      ? decodeFax1dRow(reader, width, output, row * rowBytes, codingChanges)
      : decodeFax2dRow(
          reader,
          width,
          output,
          row * rowBytes,
          referenceChanges,
          referenceCount,
          codingChanges,
        )
    const previousReference = referenceChanges
    referenceChanges = codingChanges
    referenceCount = codingCount
    codingChanges = previousReference
  }
  if (strict2dh) {
    // The checked stream ends with a tagged EOL and six tagged RTC
    // markers, then zero fill to the next byte. Never accept a partial block.
    for (let i = 0; i < 7; i++) taggedEol(reader, true)
    if (reader.remaining >= 8 || reader.peek(reader.remaining) !== 0)
      throw invalidInput('Invalid Group 3 2DH trailing bits')
  }
  return output
}

/** Internal single-block NITF path. Return packed MSB-first rows. */
export function decodeCcitt2dhBlock(encoded: Uint8Array, width: number, height: number) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1)
    throw invalidInput('Invalid 2DH block dimensions')
  if (width > 1024 || height > 1024 || encoded.length > 8_388_608)
    throw limitExceeded('Excessive 2DH block')
  return decodeCcittGroup3Rows(encoded, width, height, Math.ceil(width / 8), 1, true, '2dh')
}

export const decodeCcittGroup3 = (
  encoded: Uint8Array,
  width: number,
  rows: number,
  rowBytes: number,
  fillOrder: number,
  twoDimensional: boolean,
): Uint8Array => {
  try {
    return decodeCcittGroup3Rows(encoded, width, rows, rowBytes, fillOrder, twoDimensional, 'eol')
  } catch (error) {
    if (
      twoDimensional ||
      !(error instanceof ImageError) ||
      (error.code !== 'INVALID_INPUT' && error.code !== 'TRUNCATED_INPUT')
    ) {
      throw error
    }
    return decodeCcittGroup3Rows(encoded, width, rows, rowBytes, fillOrder, false, 'no-eol')
  }
}

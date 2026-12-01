import { invalidInput } from '../errors.ts'

const CDF_PROBABILITY_TOP = 1 << 15
const CDF_PROBABILITY_SHIFT = 6
const MIN_PROBABILITY = 4

const floorLog2 = (value: number): number => Math.floor(Math.log2(value))

export class Av1SymbolDecoder {
  readonly #data: Uint8Array
  readonly #updateCdfs: boolean
  #position = 0
  #buffer = 0
  #bufferBits = 0
  #nextByte = 0
  #range = CDF_PROBABILITY_TOP
  #value: number
  #maximumBits: number

  constructor(data: Uint8Array, updateCdfs: boolean) {
    if (data.byteLength === 0) throw invalidInput('AV1 tile is empty')
    this.#data = data
    this.#updateCdfs = updateCdfs
    const initialBits = Math.min(data.byteLength * 8, 15)
    const buffer = this.#readRaw(initialBits)
    this.#value = (CDF_PROBABILITY_TOP - 1) ^ (buffer * 2 ** (15 - initialBits))
    this.#maximumBits = data.byteLength * 8 - 15
  }

  get bitPosition(): number {
    return this.#position
  }

  readBoolean(): number {
    // Equiprobable bit: same split as readSymbol([16384, 32768, 0]) without allocating
    // a throwaway CDF or adapting it.
    const split =
      (((this.#range >> 8) * (16_384 >> CDF_PROBABILITY_SHIFT)) >> (7 - CDF_PROBABILITY_SHIFT)) +
      MIN_PROBABILITY
    const symbol = this.#value < split ? 1 : 0
    if (symbol === 0) {
      this.#range -= split
      this.#value -= split
    } else this.#range = split
    this.#normalize()
    return symbol
  }

  readLiteral(bits: number): number {
    if (!Number.isInteger(bits) || bits < 0 || bits > 32) {
      throw invalidInput(`Invalid AV1 arithmetic literal width: ${bits}`)
    }
    let value = 0
    for (let index = 0; index < bits; index += 1) value = value * 2 + this.readBoolean()
    return value
  }
  readNonSymmetric(symbols: number): number {
    if (!Number.isInteger(symbols) || symbols < 1 || symbols > 256) {
      throw invalidInput(`Invalid AV1 non-symmetric symbol count: ${symbols}`)
    }
    if (symbols === 1) return 0
    const bits = floorLog2(symbols) + 1
    const cutoff = 2 ** bits - symbols
    const value = this.readLiteral(bits - 1)
    return value < cutoff ? value : value * 2 - cutoff + this.readBoolean()
  }

  readSymbol(cdf: Uint16Array): number {
    const symbols = cdf.length - 1
    if (symbols < 2 || cdf[symbols - 1] !== CDF_PROBABILITY_TOP) {
      throw invalidInput('AV1 symbol CDF is invalid')
    }
    let current = this.#range
    let previous = current
    let symbol = -1
    do {
      symbol += 1
      if (symbol >= symbols) throw invalidInput('AV1 symbol exceeds its CDF')
      previous = current
      const probability = CDF_PROBABILITY_TOP - (cdf[symbol] ?? 0)
      current =
        (((this.#range >> 8) * (probability >> CDF_PROBABILITY_SHIFT)) >>
          (7 - CDF_PROBABILITY_SHIFT)) +
        MIN_PROBABILITY * (symbols - symbol - 1)
    } while (this.#value < current)

    this.#range = previous - current
    this.#value -= current
    this.#normalize()

    if (this.#updateCdfs) {
      const count = cdf[symbols] ?? 0
      const rate = 3 + (count > 15 ? 1 : 0) + (count > 31 ? 1 : 0) + (symbols < 4 ? 1 : 2)
      // Entries before the decoded symbol approach zero. The remaining
      // thresholds approach the top, except for the fixed final threshold.
      for (let index = 0; index < symbol; index += 1) {
        const probability = cdf[index] ?? 0
        cdf[index] = probability - (probability >> rate)
      }
      for (let index = symbol; index < symbols - 1; index += 1) {
        const probability = cdf[index] ?? 0
        cdf[index] = probability + ((CDF_PROBABILITY_TOP - probability) >> rate)
      }
      if (count < 32) cdf[symbols] = count + 1
    }
    return symbol
  }

  finish(): void {
    if (this.#maximumBits < -14) throw invalidInput('AV1 symbol decoder over-read its tile')
    const trailingBitPosition = this.#position - Math.min(15, this.#maximumBits + 15)
    const paddingEndPosition = this.#position + Math.max(0, this.#maximumBits)
    if (this.#rawBit(trailingBitPosition) !== 1) {
      throw invalidInput(
        `AV1 tile trailing one bit is missing at bit ${trailingBitPosition} after decoding ${this.#position} of ${this.#data.byteLength * 8} bits`,
      )
    }
    for (let position = trailingBitPosition + 1; position < paddingEndPosition; position += 1) {
      if (this.#rawBit(position) !== 0) {
        throw invalidInput(
          `AV1 tile trailing padding is nonzero at bit ${position} after decoding ${this.#position} of ${this.#data.byteLength * 8} bits`,
        )
      }
    }
  }

  #normalize(): void {
    if (this.#range >= CDF_PROBABILITY_TOP) return
    // The nonzero range is below 32768. Shift its highest set bit to bit 15.
    const bits = Math.clz32(this.#range) - 16
    this.#range <<= bits
    const newBits = Math.min(bits, Math.max(0, this.#maximumBits))
    const newData = this.#readRaw(newBits) << (bits - newBits)
    this.#value = newData ^ (((this.#value + 1) << bits) - 1)
    this.#maximumBits -= bits
  }

  #readRaw(bits: number): number {
    if (this.#bufferBits < bits) {
      // The largest request is the initial 15 bits. Refill two bytes at a time
      // and keep the remaining low bits for the following symbols.
      const next = ((this.#data[this.#nextByte] ?? 0) << 8) | (this.#data[this.#nextByte + 1] ?? 0)
      this.#buffer = (this.#buffer << 16) | next
      this.#nextByte += 2
      this.#bufferBits += 16
    }
    this.#position += bits
    this.#bufferBits -= bits
    return (this.#buffer >>> this.#bufferBits) & ((1 << bits) - 1)
  }

  #rawBit(position: number): number {
    if (position < 0) return 0
    const byte = this.#data[position >>> 3]
    if (byte === undefined) throw invalidInput('AV1 symbol data is truncated')
    return (byte >>> (7 - (position & 7))) & 1
  }
}

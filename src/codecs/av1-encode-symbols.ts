import { invalidInput } from '../errors.ts'

/** Tile range writer for lossy intra coding. Flush complete bytes as soon as
 * they are available. The remaining low endpoint always fits in 24 bits. */
export class Av1TileSymbols {
  #bytes = new Uint8Array(4096)
  #length = 0
  #low = 0
  #range = 32768
  #count = -9

  writeSymbol(cdf: Uint16Array, symbol: number): void {
    const alphabet = cdf.length - 1
    const scale = this.#range >>> 8
    const previous =
      symbol === 0
        ? this.#range
        : ((scale * ((32768 - (cdf[symbol - 1] ?? 0)) >>> 6)) >>> 1) + 4 * (alphabet - symbol)
    const current =
      ((scale * ((32768 - (cdf[symbol] ?? 0)) >>> 6)) >>> 1) + 4 * (alphabet - 1 - symbol)
    if (symbol < 0 || symbol >= alphabet || previous <= current)
      throw invalidInput('Invalid AV1 symbol interval')
    this.#low += this.#range - previous
    this.#normalize(previous - current)
    const count = cdf[alphabet] ?? 0
    const rate = 3 + Number(count > 15) + Number(count > 31) + (alphabet > 3 ? 2 : 1)
    for (let i = 0; i < alphabet - 1; i++) {
      const p = cdf[i] ?? 0
      cdf[i] = i < symbol ? p - (p >>> rate) : p + ((32768 - p) >>> rate)
    }
    if (count < 32) cdf[alphabet] = count + 1
  }

  writeBoolean(value: number): void {
    const split = ((this.#range >>> 8) << 7) + 4
    if (value) {
      this.#low += this.#range - split
      this.#normalize(split)
    } else this.#normalize(this.#range - split)
  }

  #normalize(range: number): void {
    const bits = Math.clz32(range) - 16
    let pending = this.#count + bits
    if (pending >= 0) {
      // At most two bytes become ready from one normalized interval.
      const ready = (pending >>> 3) + 1
      const shift = this.#count + 24 - ready * 8
      const output = this.#low >>> shift
      this.#low &= (1 << shift) - 1
      if (output >>> (ready * 8) !== 0) this.#carry()
      if (ready === 2) this.#append((output >>> 8) & 255)
      this.#append(output & 255)
      pending -= ready * 8
    }
    this.#low <<= bits
    this.#range = range << bits
    this.#count = pending
  }

  #carry(): void {
    let i = this.#length - 1
    while (i >= 0 && this.#bytes[i] === 255) this.#bytes[i--] = 0
    if (i < 0) throw invalidInput('AV1 range carry underflow')
    this.#bytes[i] = (this.#bytes[i] ?? 0) + 1
  }

  #append(byte: number): void {
    if (this.#length === this.#bytes.length) {
      const next = new Uint8Array(this.#length * 2)
      next.set(this.#bytes)
      this.#bytes = next
    }
    this.#bytes[this.#length++] = byte
  }

  finish(): Uint8Array {
    let end = ((this.#low + 0x3fff) & ~0x3fff) | 0x4000
    for (let count = this.#count; count + 10 > 0; count -= 8) {
      const shift = count + 16
      const value = end >>> shift
      if (value & 256) this.#carry()
      this.#append(value & 255)
      end &= (1 << shift) - 1
    }
    return this.#bytes.slice(0, this.#length)
  }
}

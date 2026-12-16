import { invalidInput } from '../errors.ts'
import type { SamplePlane } from './av1-encode-lossless.ts'
import type { Av1TileSymbols } from './av1-encode-symbols.ts'

const binary = (p: number) => Uint16Array.of(p, 32768, 0)

// Integer-pel vectors omit the fractional symbols. A search radius of
// eight pixels bounds each difference to class 3 (up to sixteen pixels).
class Component {
  readonly #sign = binary(16384)
  readonly #category = Uint16Array.of(
    28672,
    30976,
    31858,
    32320,
    32551,
    32656,
    32740,
    32757,
    32762,
    32767,
    32768,
    0,
  )
  readonly #class0 = binary(27648)
  readonly #bits = [17408, 17920, 18944].map(binary)
  write(symbols: Av1TileSymbols, difference: number) {
    const whole = Math.abs(difference) - 1
    const category = whole ? 31 - Math.clz32(whole) : 0
    symbols.writeSymbol(this.#sign, Number(difference < 0))
    symbols.writeSymbol(this.#category, category)
    if (!category) symbols.writeSymbol(this.#class0, whole)
    for (let i = 0; i < category; i++) {
      const cdf = this.#bits[i]
      if (!cdf) throw invalidInput('AV1 motion difference exceeds search range')
      symbols.writeSymbol(cdf, (whole >> i) & 1)
    }
  }
}

const vector = (x: number, y: number) => 0x10000 | ((y & 255) << 8) | (x & 255)
const unpackX = (packed: number) => (packed << 24) >> 24
const unpackY = (packed: number) => (packed << 16) >> 24
const isNew = 0x20000
const valueMask = isNew - 1

// Stop a candidate as soon as its partial sum cannot beat the current
// winner. Most rejected candidates differ on the very first row.
const error8x8 = (
  current: SamplePlane,
  previous: SamplePlane,
  at: number,
  ref: number,
  stride: number,
  cost: number,
  best: number,
) => {
  for (let y = 0; y < 8; y++, at += stride, ref += stride) {
    for (let x = 0; x < 8; x++) cost += Math.abs((current[at + x] ?? 0) - (previous[ref + x] ?? 0))
    if (cost >= best) break
  }
  return cost
}

// AV1 7.10 for uniform 8x8 blocks, a single LAST reference and no temporal
// projection. Every candidate has weight 4. Near matches have a 640 bonus.
export class Av1BlockMotion {
  readonly #columns: number
  readonly #cells: Int32Array
  readonly #near = new Int32Array(3)
  readonly #votes = new Uint8Array(3)
  #count = 0
  #multiple = false
  readonly #newMv = [24035, 16630, 15339, 8386, 12222, 4676].map(binary)
  readonly #zeroMv = binary(2175)
  readonly #refMv = [23974, 24188, 17848, 28622, 24312, 19923].map(binary)
  readonly #drlNear = binary(13104)
  readonly #drlFar = binary(24560)
  readonly #joint = Uint16Array.of(4096, 11264, 19328, 32768, 0)
  readonly #horizontal = new Component()
  readonly #vertical = new Component()
  readonly #step: number
  readonly #scale: number
  readonly #searchThreshold: number
  dx = 0
  dy = 0
  #predictor = 0
  #newContext = 0
  #refContext = 0
  #at = 0

  constructor(columns: number, shift: number, scale: number, exhaustive: boolean) {
    this.#columns = columns
    this.#cells = new Int32Array(11 * columns)
    this.#step = 1 << shift
    this.#scale = scale
    // At ordinary effort, reuse the nearest vector or zero when their
    // mean error is below roughly two samples at the default quality.
    this.#searchThreshold = scale * (exhaustive ? 4 : 10)
  }

  nextBand() {
    this.#cells.copyWithin(0, this.#columns * 8)
    this.#cells.fill(0, this.#columns * 3)
  }

  #vote(cell: number, near: boolean) {
    if (!cell) return
    const value = cell & valueMask
    for (let i = 0; i < this.#count; i++) {
      if (this.#near[i] === value) {
        this.#votes[i] = (this.#votes[i] ?? 0) + 1
        return
      }
    }
    if (near) {
      this.#near[this.#count] = value
      this.#votes[this.#count++] = 1
    } else this.#multiple = true
  }

  #context(column: number, row: number) {
    const cells = this.#cells,
      cols = this.#columns
    const at = (row + 3) * cols + column
    this.#at = at
    const above = cells[at - cols] ?? 0
    const left = column ? (cells[at - 1] ?? 0) : 0
    const corner = column + 1 < cols ? (cells[at - cols + 1] ?? 0) : 0
    this.#count = 0
    this.#multiple = false
    this.#vote(above, true)
    this.#vote(left, true)
    this.#vote(corner, true)
    if (column) this.#vote(cells[at - cols - 1] ?? 0, false)
    for (let distance = 2; distance <= 3; distance++) {
      this.#vote(cells[at - distance * cols] ?? 0, false)
      if (column >= distance) this.#vote(cells[at - distance] ?? 0, false)
    }
    let best = 0
    for (let i = 1; i < this.#count; i++)
      if ((this.#votes[i] ?? 0) > (this.#votes[best] ?? 0)) best = i
    this.#predictor = this.#count ? (this.#near[best] ?? 0) : 0
    const adjacent = Number(!!above) + Number(!!left)
    const hasNew = Number(!!((above | left | corner) & isNew))
    this.#newContext = adjacent ? 2 * adjacent + 1 - hasNew : 0
    this.#refContext = adjacent === 2 ? 5 : adjacent * 3
  }

  // Compare full native luma blocks. Keep integer chroma displacements by
  // stepping two luma pixels in 4:2:0. Earlier bands have already been
  // replaced, so all candidates start at or below this band's first row.
  find(
    column: number,
    row: number,
    current: SamplePlane,
    previous: SamplePlane,
    at: number,
    ref: number,
    stride: number,
  ) {
    this.#context(column, row)
    this.dx = 0
    this.dy = 0
    let best = error8x8(current, previous, at, ref, stride, 0, Infinity)
    const penalty = this.#scale
    if (best <= penalty) return
    const x0 = column ? -8 : 0
    const x1 = column + 1 < this.#columns ? 8 : 0
    const y0 = row ? -8 : 0
    const y1 = ref - 8 * column + 16 * stride <= previous.length ? 8 : 0
    const step = this.#step
    const px = unpackX(this.#predictor),
      py = unpackY(this.#predictor)
    if ((px || py) && px >= x0 && px <= x1 && py >= y0 && py <= y1) {
      const error = error8x8(current, previous, at, ref + py * stride + px, stride, penalty, best)
      if (error < best) {
        this.dx = px
        this.dy = py
        best = error
      }
    }
    const rate = 4 * penalty
    if (best <= this.#searchThreshold) return
    for (let dy = y0; dy <= y1; dy += step) {
      for (let dx = x0; dx <= x1; dx += step) {
        if ((!dx && !dy) || (dx === px && dy === py)) continue
        const error = error8x8(current, previous, at, ref + dy * stride + dx, stride, rate, best)
        if (error >= best) continue
        this.dx = dx
        this.dy = dy
        best = error
        if (error === rate) return
      }
    }
  }

  write(symbols: Av1TileSymbols) {
    const packed = vector(this.dx, this.dy)
    const global = !this.dx && !this.dy
    const fresh = !global && packed !== this.#predictor
    this.#cells[this.#at] = packed | (fresh ? isNew : 0)
    const cdf = this.#newMv[this.#newContext]
    if (!cdf) throw invalidInput('AV1 motion context missing')
    symbols.writeSymbol(cdf, Number(!fresh))
    if (!fresh) {
      symbols.writeSymbol(this.#zeroMv, Number(!global))
      if (!global) {
        const ref = this.#refMv[this.#refContext]
        if (!ref) throw invalidInput('AV1 nearest motion context missing')
        symbols.writeSymbol(ref, 0)
      }
      return
    }
    if (this.#count > 1) symbols.writeSymbol(this.#drlNear, 0)
    else if (this.#multiple) symbols.writeSymbol(this.#drlFar, 0)
    const x = this.dx - unpackX(this.#predictor),
      y = this.dy - unpackY(this.#predictor)
    symbols.writeSymbol(this.#joint, Number(!!x) + 2 * Number(!!y))
    if (y) this.#vertical.write(symbols, y)
    if (x) this.#horizontal.write(symbols, x)
  }
}

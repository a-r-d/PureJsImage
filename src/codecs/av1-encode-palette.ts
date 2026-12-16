import { invalidInput } from '../errors.ts'
import type { Av1TileSymbols } from './av1-encode-symbols.ts'
import type { Av1SampleArray } from './av1-intra.ts'
import {
  colorMapDefaults,
  paletteSizeDefaults,
  paletteUvModeDefaults,
  paletteYModeDefaults,
} from './av1-palette-cdfs.ts'

// Sample at most 32 small squares before writing the first tile symbol.
export const screenContentBand = (
  pixels: Av1SampleArray,
  stride: number,
  rows: number,
  background = -1,
  bitDepth: 8 | 10 | 12 = 8,
): boolean | undefined => {
  const colors = new Uint16Array(8)
  const maximumValue = (1 << bitDepth) - 1
  const contrast = 1 << (bitDepth - 4)
  let sparse = 0
  let flatOrContrasting = 0
  let samples = 0
  for (let y = 0; y < rows; y += Math.max(8, rows >> 2)) {
    for (let x = 0; x < stride; x += Math.max(8, Math.ceil(stride / 8))) {
      let count = 0
      for (let j = 0; j < 8 && y + j < rows && count <= 8; j++) {
        for (let i = 0; i < 8 && x + i < stride; i++) {
          const value = pixels[(y + 1 + j) * stride + x + i] ?? 0
          let color = 0
          while (color < count && colors[color] !== value) color++
          if (color === count) {
            if (count < 8) colors[count] = value
            if (++count > 8) break
          }
        }
      }
      if (count === 1 && colors[0] === background) continue
      if (count <= 8) {
        sparse++
        let minimum = maximumValue,
          maximum = 0
        for (let k = 0; k < count; k++) {
          const color = colors[k] ?? 0
          minimum = Math.min(minimum, color)
          maximum = Math.max(maximum, color)
        }
        if (count === 1 || maximum - minimum >= contrast) flatOrContrasting++
      }
      samples++
    }
  }
  // A few samples on the edge of a uniform margin say little about what follows.
  if (background >= 0 && samples < 4) return undefined
  if (sparse * 4 >= samples * 3 && flatOrContrasting * 2 >= samples) return true
  if (flatOrContrasting === 0) return false

  // Antialiased text can give a small square many shades. Look for two
  // distinct horizontal fills that each cover most of two nearby scanlines.
  const step = Math.ceil(stride / 32)
  const majority = Math.ceil((3 * Math.ceil(stride / step)) / 4)
  const counts = new Uint8Array(1 << bitDepth)
  let previous = -1,
    darkest = maximumValue,
    lightest = 0
  for (let y = 0; y < rows; y += 2) {
    counts.fill(0)
    let fill = -1
    for (let x = 0; x < stride; x += step) {
      const value = pixels[(y + 1) * stride + x] ?? 0
      const count = (counts[value] ?? 0) + 1
      counts[value] = count
      if (count >= majority) {
        fill = value
        break
      }
    }
    if (fill >= 0 && fill === previous) {
      darkest = Math.min(darkest, fill)
      lightest = Math.max(lightest, fill)
      if (lightest - darkest >= contrast) return true
    }
    previous = fill
  }
  return false
}

const makeCdf = (values: readonly number[]): Uint16Array => Uint16Array.from(values)
const literal = (writer: Av1TileSymbols, value: number, bits: number): void => {
  for (let b = bits - 1; b >= 0; b--) writer.writeBoolean((value >>> b) & 1)
}

class PalettePlane {
  readonly colors = new Uint32Array(8)
  readonly #bitDepth: 8 | 10 | 12
  readonly indices = new Uint8Array(1024)
  readonly above: Uint8Array
  readonly left = new Uint8Array(16)
  readonly aboveColors: Uint16Array
  readonly leftColors = new Uint16Array(16 * 8)
  readonly #cached = new Uint16Array(16)
  readonly #remaining = new Uint16Array(8)
  readonly #order = new Uint8Array(8)
  count = 0
  bits = 0
  distortion = 0
  readonly #counts = new Uint16Array(8)
  readonly #firstSum = new Uint32Array(8)
  readonly #secondSum = new Uint32Array(8)
  readonly #tolerance: number
  readonly #errorScale: number

  constructor(stride: number, tolerance: number, scale: number, bitDepth: 8 | 10 | 12) {
    this.#bitDepth = bitDepth
    this.#tolerance = tolerance
    this.#errorScale = scale
    this.above = new Uint8Array(stride >> 2)
    this.aboveColors = new Uint16Array((stride >> 2) * 8)
  }

  // Pack U and V so sorting preserves the association, including ties on U.
  find(
    first: Av1SampleArray,
    second: Av1SampleArray | undefined,
    stride: number,
    offset: number,
    size: number,
  ): boolean {
    this.count = 0
    let count = 0
    this.#counts.fill(0)
    this.#firstSum.fill(0)
    this.#secondSum.fill(0)
    for (let j = 0; j < size; j++) {
      for (let i = 0; i < size; i++) {
        const p = offset + j * stride + i
        const value = ((first[p] ?? 0) << 16) | (second?.[p] ?? 0)
        let k = 0
        while (k < count) {
          const old = this.colors[k] ?? 0
          if (
            Math.abs((old >>> 16) - (value >>> 16)) <= this.#tolerance &&
            Math.abs((old & 0xffff) - (value & 0xffff)) <= this.#tolerance
          )
            break
          k++
        }
        if (k === count) {
          if (count === 8) return false
          this.colors[count++] = value
        }
        this.indices[j * size + i] = k
        this.#counts[k] = (this.#counts[k] ?? 0) + 1
        this.#firstSum[k] = (this.#firstSum[k] ?? 0) + (value >>> 16)
        this.#secondSum[k] = (this.#secondSum[k] ?? 0) + (value & 0xffff)
      }
    }
    if (count < 2) return false
    for (let k = 0; k < count; k++) {
      const n = this.#counts[k] ?? 1
      this.colors[k] =
        (Math.round((this.#firstSum[k] ?? 0) / n) << 16) + Math.round((this.#secondSum[k] ?? 0) / n)
      for (let i = 0; i < k; i++) if (this.colors[k] === this.colors[i]) return false
    }
    let error = 0
    for (let j = 0; j < size; j++)
      for (let i = 0; i < size; i++) {
        const value = this.colors[this.indices[j * size + i] ?? 0] ?? 0,
          p = offset + j * stride + i
        error +=
          ((first[p] ?? 0) - (value >>> 16)) ** 2 + ((second?.[p] ?? 0) - (value & 0xffff)) ** 2
      }
    this.distortion = error * this.#errorScale
    const sorted = this.colors.subarray(0, count)
    for (let k = 0; k < count; k++) {
      let rank = 0
      for (let n = 0; n < count; n++) if ((sorted[n] ?? 0) < (sorted[k] ?? 0)) rank++
      this.#order[k] = rank
    }
    for (let i = 0; i < size * size; i++) this.indices[i] = this.#order[this.indices[i] ?? 0] ?? 0
    sorted.sort()
    let changes = 0
    for (let y = 1; y < size; y++) {
      for (let x = 1; x < size; x++) {
        const p = y * size + x,
          v = this.indices[p]
        if (v !== this.indices[p - 1] && v !== this.indices[p - size]) changes++
      }
    }
    this.bits =
      12 +
      count * (second ? 2 * this.#bitDepth - 3 : this.#bitDepth - 2) +
      size +
      size * size * 0.04 +
      changes * (2 + Math.log2(count))
    this.count = count
    return true
  }

  reconstruct(
    first: Av1SampleArray,
    second: Av1SampleArray | undefined,
    stride: number,
    offset: number,
    size: number,
  ): void {
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const value = this.colors[this.indices[y * size + x] ?? 0] ?? 0
        first[offset + y * stride + x] = value >>> 16
        if (second) second[offset + y * stride + x] = value & 0xffff
      }
  }

  writeColors(writer: Av1TileSymbols, plane: number, x: number, y: number): void {
    const depth = this.#bitDepth
    const maximum = (1 << depth) - 1
    const midpoint = 1 << (depth - 1)
    const ax = x >> 2,
      ly = (y & 63) >> 2
    const nAbove = y & 63 ? (this.above[ax] ?? 0) : 0
    const nLeft = x ? (this.left[ly] ?? 0) : 0
    this.#cached.set(this.aboveColors.subarray(ax * 8, ax * 8 + nAbove))
    this.#cached.set(this.leftColors.subarray(ly * 8, ly * 8 + nLeft), nAbove)
    const cache = this.#cached.subarray(0, nAbove + nLeft)
    cache.sort()
    let used = 0,
      matches = 0
    for (let k = 0; k < cache.length && matches < this.count; k++) {
      const value = cache[k] ?? 0
      if (value === cache[k - 1]) continue
      let i = 0
      while (i < this.count && (this.colors[i] ?? 0) >>> 16 !== value) i++
      writer.writeBoolean(Number(i < this.count))
      if (i < this.count) {
        used |= 1 << i
        matches++
      }
    }
    let n = 0
    for (let k = 0; k < this.count; k++)
      if (!(used & (1 << k))) this.#remaining[n++] = (this.colors[k] ?? 0) >>> 16
    if (n) literal(writer, this.#remaining[0] ?? 0, depth)
    if (n > 1) {
      const minimum = plane === 0 ? 1 : 0
      let delta = 0
      for (let k = 1; k < n; k++)
        delta = Math.max(delta, (this.#remaining[k] ?? 0) - (this.#remaining[k - 1] ?? 0) - minimum)
      let bits = Math.max(depth - 3, 32 - Math.clz32(delta))
      literal(writer, bits - (depth - 3), 2)
      for (let k = 1; k < n; k++) {
        const v = this.#remaining[k] ?? 0
        literal(writer, v - (this.#remaining[k - 1] ?? 0) - minimum, bits)
        if (v + minimum >= maximum) break
        bits = Math.min(bits, 32 - Math.clz32(maximum - v - minimum))
      }
    }
    if (plane) {
      // AV1 permits signed modular deltas for V, including across the full-range boundary.
      let maximumDelta = 0,
        signs = 0
      for (let k = 1; k < this.count; k++) {
        const delta =
          (((this.colors[k] ?? 0) - (this.colors[k - 1] ?? 0) + midpoint) & maximum) - midpoint
        maximumDelta = Math.max(maximumDelta, Math.abs(delta))
        if (delta) signs++
      }
      const bits = Math.max(depth - 4, 32 - Math.clz32(maximumDelta))
      const deltas =
        bits < depth && 2 + depth + bits * (this.count - 1) + signs < this.count * depth
      writer.writeBoolean(Number(deltas))
      if (deltas) {
        literal(writer, bits - (depth - 4), 2)
        literal(writer, (this.colors[0] ?? 0) & maximum, depth)
        for (let k = 1; k < this.count; k++) {
          const delta =
            (((this.colors[k] ?? 0) - (this.colors[k - 1] ?? 0) + midpoint) & maximum) - midpoint
          literal(writer, Math.abs(delta), bits)
          if (delta) writer.writeBoolean(Number(delta < 0))
        }
      } else
        for (let k = 0; k < this.count; k++) literal(writer, (this.colors[k] ?? 0) & maximum, depth)
    }
  }

  store(x: number, y: number, size: number): void {
    const ax = x >> 2,
      ly = (y & 63) >> 2,
      units = size >> 2
    this.above.fill(this.count, ax, ax + units)
    this.left.fill(this.count, ly, ly + units)
    for (let k = 0; k < this.count; k++) {
      const value = (this.colors[k] ?? 0) >>> 16
      for (let i = 0; i < units; i++) {
        this.aboveColors[(ax + i) * 8 + k] = value
        this.leftColors[(ly + i) * 8 + k] = value
      }
    }
  }

  writeIndices(writer: Av1TileSymbols, size: number, contexts: readonly Uint16Array[]): void {
    const bits = 32 - Math.clz32(this.count - 1)
    const short = (1 << bits) - this.count
    const first = this.indices[0] ?? 0
    literal(writer, first < short ? first : first + short, first < short ? bits - 1 : bits)
    for (let d = 1; d < 2 * size - 1; d++) {
      for (let x = Math.min(d, size - 1); x >= Math.max(0, d - size + 1); x--) {
        const y = d - x,
          p = y * size + x
        const left = this.indices[p - 1] ?? 0,
          top = this.indices[p - size] ?? 0
        const diagonal = this.indices[p - size - 1] ?? 0
        // Sort the three contributing colors by score (2 left, 2 above,
        // 1 diagonal), breaking ties by ascending palette index.
        let a = x ? left : top,
          b = -1,
          c = -1,
          context = 0
        if (x && y) {
          if (left === top) {
            if (left === diagonal) context = 4
            else {
              b = diagonal
              context = 3
            }
          } else if (diagonal === left || diagonal === top) {
            a = diagonal
            b = a === left ? top : left
            context = 2
          } else {
            a = Math.min(left, top)
            b = Math.max(left, top)
            c = diagonal
            context = 1
          }
        }
        const v = this.indices[p] ?? 0
        const rank =
          v === a
            ? 0
            : v === b
              ? 1
              : v === c
                ? 2
                : v + Number(a > v) + Number(b > v) + Number(c > v)
        const cdf = contexts[context]
        if (!cdf) throw invalidInput('Missing AV1 palette index CDF')
        writer.writeSymbol(cdf, rank)
      }
    }
  }
}

/** Adaptive CDFs and the two block boundaries are local to this tile. */
export class Av1EncodePalette {
  readonly savedLuma = new Int32Array(1024)
  readonly y: PalettePlane
  readonly uv: PalettePlane
  readonly #modeY = paletteYModeDefaults.map((row) => row.map(makeCdf))
  readonly #modeUv = paletteUvModeDefaults.map(makeCdf)
  readonly #sizes = paletteSizeDefaults.map((row) => row.map(makeCdf))
  readonly #maps = colorMapDefaults.map((row) => row.map((size) => size.map(makeCdf)))

  constructor(stride: number, qStep: number, uvStep: number, bitDepth: 8 | 10 | 12 = 8) {
    const tolerance = Math.max(1, Math.round(qStep / 8))
    const scale = (8 / qStep) ** 2
    this.y = new PalettePlane(stride, tolerance, scale, bitDepth)
    this.uv = new PalettePlane(
      stride,
      Math.max(1, Math.round(uvStep / 8)),
      (8 / uvStep) ** 2,
      bitDepth,
    )
  }

  write(
    writer: Av1TileSymbols,
    x: number,
    y: number,
    size: number,
    yMode: number,
    uvMode: number,
    hasChroma: boolean,
    uvSize: number,
  ): void {
    const sizeContext = 2 * Math.log2(size) - 6
    if (size >= 8) {
      for (let plane = 0; plane < 2; plane++) {
        const palette = plane ? this.uv : this.y
        if (plane ? !hasChroma || uvMode !== 0 : yMode !== 0) continue
        const context =
          Number(y > 0 && (this.y.above[x >> 2] ?? 0) > 0) +
          Number(x > 0 && (this.y.left[(y & 63) >> 2] ?? 0) > 0)
        const modeCdf = plane
          ? this.#modeUv[Number(this.y.count > 0)]
          : this.#modeY[sizeContext]?.[context]
        if (!modeCdf) throw invalidInput('Missing AV1 palette mode CDF')
        writer.writeSymbol(modeCdf, Number(palette.count > 0))
        if (!palette.count) continue
        const cdf = this.#sizes[plane]?.[sizeContext]
        if (!cdf) throw invalidInput('Missing AV1 palette size CDF')
        writer.writeSymbol(cdf, palette.count - 2)
        palette.writeColors(writer, plane, x, y)
      }
      for (let plane = 0; plane < 2; plane++) {
        const palette = plane ? this.uv : this.y
        if (!palette.count) continue
        const contexts = this.#maps[plane]?.[palette.count - 2]
        if (!contexts) throw invalidInput('Missing AV1 palette map CDFs')
        palette.writeIndices(writer, plane ? uvSize : size, contexts)
      }
    }
    this.y.store(x, y, size)
    this.uv.store(x, y, size)
  }
}

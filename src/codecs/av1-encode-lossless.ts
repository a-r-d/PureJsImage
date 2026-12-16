import { invalidInput, unsupportedOperation } from '../errors.ts'
import { Av1CoefficientEncoder, type EncoderCdfs } from './av1-coeff-encode.ts'
import { Av1TileSymbols } from './av1-encode-symbols.ts'
import {
  cflAlphaDefaults,
  cflSignDefault,
  edgePartitionCdf,
  keyframeModeDefaults,
  partitionDefaults,
  uvModeDefaults,
  zeroDefaults,
} from './av1-encode-tables.ts'

const cdf = (values: readonly number[]): Uint16Array => new Uint16Array(values)

const inverseWht4 = (
  input: Int32Array,
  inputOffset: number,
  inputStride: number,
  output: Int32Array,
  outputOffset: number,
  outputStride: number,
): void => {
  let a = input[inputOffset] ?? 0
  let c = input[inputOffset + inputStride] ?? 0
  let d = input[inputOffset + inputStride * 2] ?? 0
  let b = input[inputOffset + inputStride * 3] ?? 0
  a += c
  d -= b
  const e = (a - d) >> 1
  b = e - b
  c = e - c
  a -= b
  d += c
  output[outputOffset] = a
  output[outputOffset + outputStride] = b
  output[outputOffset + outputStride * 2] = c
  output[outputOffset + outputStride * 3] = d
}

export const forwardLossless4x4 = (
  residual: Int32Array,
  intermediate: Int32Array,
  output: Int32Array,
): void => {
  // Reverse the decoder's row-then-column order. Each lifting step is
  // self-inverse but its integer rounding makes the order significant.
  for (let x = 0; x < 4; x++) inverseWht4(residual, x, 4, intermediate, x, 4)
  for (let y = 0; y < 16; y += 4) inverseWht4(intermediate, y, 1, output, y, 1)
}

export type SamplePlane = Uint8Array | Uint16Array

export interface Av1Planes {
  readonly y: SamplePlane
  readonly u: SamplePlane
  readonly v: SamplePlane
  readonly yStride: number
  readonly yHeight: number
  readonly chromaStride: number
  readonly chromaHeight: number
}

// The selected AV1 mode numbers are also their own keyframe contexts.
type SpatialMode = 0 | 1 | 2 // DC, vertical, horizontal
type ChromaMode = SpatialMode | 13 // chroma from luma (CfL)
const noCoefficients = new Int32Array(0)

// Price a reversible 4x4 transform without mutating the entropy coder.
// AC levels need position symbols as well as magnitude and sign.
const transformedCost = (coefficients: Int32Array): number => {
  let cost = 0
  for (let i = 0; i < 16; i++) {
    const magnitude = Math.abs(coefficients[i] ?? 0)
    if (magnitude) cost += (i === 0 ? 2 : 4) + 2 * (31 - Math.clz32(magnitude))
  }
  return cost
}

const dcPrediction = (
  data: SamplePlane,
  stride: number,
  row: number,
  column: number,
  midpoint: number,
): number => {
  const start = 4 * (row * stride + column)
  let sum = 0
  if (row) for (let i = 0; i < 4; i++) sum += data[start - stride + i] ?? 0
  if (column) for (let i = 0; i < 4; i++) sum += data[start + i * stride - 1] ?? 0
  const n = (Number(row > 0) + Number(column > 0)) * 4
  return n ? Math.floor((sum + n / 2) / n) : midpoint
}

// In identity RGB, G is luma and B and R are chroma. Predict detail
// in both chroma planes from G with a unit CfL slope. Subtract the
// mean in Q3 before AV1's signed rounding, including at half steps.
const lumaAc = (
  data: SamplePlane,
  stride: number,
  row: number,
  column: number,
  ac: Int32Array,
): Int32Array | undefined => {
  let sum = 0
  const start = 4 * (row * stride + column)
  for (let j = 0; j < 4; j++)
    for (let i = 0; i < 4; i++) {
      const sample = data[start + j * stride + i] ?? 0
      ac[j * 4 + i] = sample
      sum += sample
    }
  const mean = (sum + 1) >> 1
  let nonzero = 0
  for (let i = 0; i < 16; i++) {
    const delta = 8 * (ac[i] ?? 0) - mean
    const rounded = (delta + 4 + (delta >> 31)) >> 3
    ac[i] = rounded
    nonzero |= rounded
  }
  return nonzero ? ac : undefined
}

class LosslessPlaneSearch {
  readonly #dc = new Int32Array(16)
  readonly #v = new Int32Array(16)
  readonly #h = new Int32Array(16)
  readonly #cfl = new Int32Array(16)
  readonly #temp = new Int32Array(16)
  dcCost = 0
  vCost = 0
  hCost = 0
  cflCost = 0

  prepare(
    data: SamplePlane,
    stride: number,
    row: number,
    column: number,
    midpoint: number,
    luma?: Int32Array,
  ): void {
    const start = 4 * (row * stride + column)
    const dc = dcPrediction(data, stride, row, column, midpoint)
    // Keep reads in the band at frame boundaries. A missing edge
    // disqualifies that directional mode when the costs are recorded.
    const above = row ? start - stride : start
    const leftColumn = column ? start - 1 : start
    let nonzero = 0
    let nonzeroV = 0
    let nonzeroH = 0
    for (let y = 0; y < 4; y++) {
      const left = data[leftColumn + y * stride] ?? 0
      for (let x = 0; x < 4; x++) {
        const i = 4 * y + x
        const value = data[start + y * stride + x] ?? 0
        const v = value - (data[above + x] ?? 0)
        const h = value - left
        this.#dc[i] = value - dc
        nonzero |= value - dc
        this.#v[i] = v
        nonzeroV |= v
        this.#h[i] = h
        nonzeroH |= h
      }
    }
    this.cflCost = Infinity
    if (luma) {
      let nonzeroCfl = 0
      for (let i = 0; i < 16; i++) {
        const prediction = Math.max(0, Math.min(midpoint * 2 - 1, dc + (luma[i] ?? 0)))
        const delta = (this.#dc[i] ?? 0) + dc - prediction
        this.#cfl[i] = delta
        nonzeroCfl |= delta
      }
      this.cflCost = nonzeroCfl ? this.#cost(this.#cfl) : 0
    }
    this.dcCost = nonzero ? this.#cost(this.#dc) : 0
    this.vCost = row ? (nonzeroV ? this.#cost(this.#v) : 0) : Infinity
    this.hCost = column ? (nonzeroH ? this.#cost(this.#h) : 0) : Infinity
  }

  #cost(samples: Int32Array): number {
    forwardLossless4x4(samples, this.#temp, samples)
    return transformedCost(samples)
  }

  coefficients(mode: ChromaMode): Int32Array {
    if (mode === 0) return this.dcCost ? this.#dc : noCoefficients
    if (mode === 1) return this.vCost ? this.#v : noCoefficients
    if (mode === 2) return this.hCost ? this.#h : noCoefficients
    return this.cflCost ? this.#cfl : noCoefficients
  }
}

// Approximate -log2(probability) using the current 15-bit CDF interval.
const modeCost = (table: Uint16Array, mode: number): number =>
  Math.clz32(Math.max(1, (table[mode] ?? 0) - (mode ? (table[mode - 1] ?? 0) : 0))) - 16

function chooseMode(table: Uint16Array, first: LosslessPlaneSearch): SpatialMode
function chooseMode(
  table: Uint16Array,
  first: LosslessPlaneSearch,
  second: LosslessPlaneSearch,
): ChromaMode
function chooseMode(
  table: Uint16Array,
  first: LosslessPlaneSearch,
  second?: LosslessPlaneSearch,
): ChromaMode {
  let best = first.dcCost + (second?.dcCost ?? 0) + modeCost(table, 0)
  let mode: SpatialMode = 0
  const v = first.vCost + (second?.vCost ?? 0) + modeCost(table, 1)
  if (v < best) {
    mode = 1
    best = v
  }
  const h = first.hCost + (second?.hCost ?? 0) + modeCost(table, 2)
  if (h < best) {
    mode = 2
    best = h
  }
  if (second && first.cflCost + second.cflCost + modeCost(table, 13) + 1 < best) return 13
  return mode
}

export class Av1LosslessTile {
  readonly #monochrome: boolean
  readonly #target: Av1Planes
  readonly #midpoint: number
  readonly #miColumns: number
  #miRows: number
  readonly #chromaShift: 0 | 1
  readonly #symbols = new Av1TileSymbols()
  readonly #coefficients: Av1CoefficientEncoder
  readonly #partitionCdfs = Array.from(partitionDefaults.values(), (contexts) => contexts.map(cdf))
  readonly #skipCdf = Uint16Array.of(31671, 32768, 0)
  readonly #yModes: Uint16Array[]
  readonly #uvModes: Uint16Array[]
  readonly #modeAbove: Uint8Array
  readonly #modeLeft: Uint8Array
  readonly #ySearch: LosslessPlaneSearch | undefined
  readonly #uSearch: LosslessPlaneSearch | undefined
  readonly #vSearch: LosslessPlaneSearch | undefined
  readonly #residual = new Int32Array(16)
  readonly #temp = new Int32Array(16)
  readonly #cflSign = cdf(cflSignDefault)
  readonly #cflAlpha = cdf(cflAlphaDefaults[5])
  readonly #allZeroCdfs = zeroDefaults[0][0].map((probability) => cdf([probability, 32768, 0]))
  readonly #lumaLevels: Uint8Array
  readonly #lumaDc: Uint8Array
  readonly #chromaLevels: readonly [Uint8Array, Uint8Array]
  readonly #chromaDc: readonly [Uint8Array, Uint8Array]

  constructor(target: Av1Planes, defaults: EncoderCdfs, midpoint: number, predict: boolean) {
    this.#midpoint = midpoint
    this.#coefficients = new Av1CoefficientEncoder(this.#symbols, defaults, true)
    this.#monochrome = target.chromaStride === 0
    this.#target = target
    this.#chromaShift = target.chromaStride === target.yStride ? 0 : 1
    this.#miColumns = target.yStride >> 2
    this.#modeAbove = new Uint8Array(predict ? this.#miColumns : 0)
    this.#modeLeft = new Uint8Array(predict ? target.yHeight >> 2 : 0)
    this.#yModes = predict
      ? keyframeModeDefaults.slice(0, 3).flatMap((row) => row.slice(0, 3).map(cdf))
      : [cdf(keyframeModeDefaults[0][0])]
    this.#uvModes =
      predict && !this.#monochrome ? uvModeDefaults.slice(0, 3).map(cdf) : [cdf(uvModeDefaults[0])]
    if (predict) {
      this.#ySearch = new LosslessPlaneSearch()
      if (!this.#monochrome) {
        this.#uSearch = new LosslessPlaneSearch()
        this.#vSearch = new LosslessPlaneSearch()
      }
    }
    this.#miRows = target.yHeight >> 2
    const lumaContexts = this.#miColumns * this.#miRows
    const chromaContexts = (target.chromaStride >> 2) * (target.chromaHeight >> 2)
    this.#lumaLevels = new Uint8Array(lumaContexts)
    this.#lumaDc = new Uint8Array(lumaContexts)
    this.#chromaLevels = [new Uint8Array(chromaContexts), new Uint8Array(chromaContexts)]
    this.#chromaDc = [new Uint8Array(chromaContexts), new Uint8Array(chromaContexts)]
  }

  // Carry one 4x4 context row per plane. 4:2:0 needs two luma rows
  // to keep the chroma blocks aligned to their 8x8 luma neighborhoods.
  encodeBand(top: number, rows: number): void {
    const { yStride, chromaStride, y, u, v } = this.#target
    const history = this.#chromaShift && !this.#monochrome ? 2 : 1
    this.#miRows = (top === 0 ? 0 : history) + (rows >> 2)
    for (let column = 0; column < this.#miColumns; column += 16)
      this.#encodePartition(top === 0 ? 0 : history, column, 64)
    if (rows !== 64) return
    const last = this.#miRows - history
    y.copyWithin(0, last * 4 * yStride, this.#miRows * 4 * yStride)
    for (const contexts of [this.#lumaLevels, this.#lumaDc])
      contexts.copyWithin(0, last * this.#miColumns, this.#miRows * this.#miColumns)
    if (this.#monochrome) return
    const uvEnd = this.#miRows >> this.#chromaShift
    for (const plane of [u, v])
      plane.copyWithin(0, (uvEnd - 1) * 4 * chromaStride, uvEnd * 4 * chromaStride)
    for (const contexts of [...this.#chromaLevels, ...this.#chromaDc])
      contexts.copyWithin(0, (uvEnd - 1) * (chromaStride >> 2), uvEnd * (chromaStride >> 2))
  }

  finish(): Uint8Array {
    return this.#symbols.finish()
  }

  #encodePartition(row: number, column: number, size: number): void {
    if (row >= this.#miRows || column >= this.#miColumns) return
    const halfMi = size >> 3
    const hasRows = row + halfMi < this.#miRows
    const hasColumns = column + halfMi < this.#miColumns
    // Every leaf is 4x4, so an available neighbor is always smaller.
    const context = Number(column > 0) * 2 + Number(row > 0)
    const partitionCdf = this.#partitionCdfs[28 - Math.clz32(size)]?.[context]
    if (!partitionCdf) throw unsupportedOperation(`Unsupported AV1 partition size ${size}`)
    if (hasRows && hasColumns) this.#symbols.writeSymbol(partitionCdf, 3)
    else if (hasColumns)
      this.#symbols.writeSymbol(edgePartitionCdf(partitionCdf, size, 'horizontal'), 1)
    else if (hasRows) this.#symbols.writeSymbol(edgePartitionCdf(partitionCdf, size, 'vertical'), 1)
    if (size === 8) {
      this.#encodeBlock(row, column)
      this.#encodeBlock(row, column + 1)
      this.#encodeBlock(row + 1, column)
      this.#encodeBlock(row + 1, column + 1)
      return
    }
    const half = size >> 1
    this.#encodePartition(row, column, half)
    this.#encodePartition(row, column + halfMi, half)
    this.#encodePartition(row + halfMi, column, half)
    this.#encodePartition(row + halfMi, column + halfMi, half)
  }

  #encodeBlock(row: number, column: number): void {
    if (row >= this.#miRows || column >= this.#miColumns) return
    this.#symbols.writeSymbol(this.#skipCdf, 0)
    const { y, u, v, yStride, chromaStride } = this.#target
    const search = this.#ySearch
    const above = search && row ? (this.#modeAbove[column] ?? 0) : 0
    const left = search && column ? (this.#modeLeft[row] ?? 0) : 0
    const yCdf = this.#yModes[above * 3 + left]
    if (!yCdf) throw invalidInput('Missing AV1 lossless mode table')
    let yMode: SpatialMode = 0
    if (search) {
      search.prepare(y, yStride, row, column, this.#midpoint)
      yMode = chooseMode(yCdf, search)
      this.#modeAbove[column] = yMode
      this.#modeLeft[row] = yMode
    }
    this.#symbols.writeSymbol(yCdf, yMode)
    const shift = this.#chromaShift
    const hasChroma = !this.#monochrome && (shift === 0 || ((row & 1) === 1 && (column & 1) === 1))
    let uvMode: ChromaMode = 0
    if (hasChroma) {
      const uvCdf = this.#uvModes[yMode]
      if (!uvCdf) throw invalidInput('Missing AV1 lossless chroma table')
      if (this.#uSearch && this.#vSearch) {
        const ac = lumaAc(y, yStride, row, column, this.#residual)
        this.#uSearch.prepare(u, chromaStride, row, column, this.#midpoint, ac)
        this.#vSearch.prepare(v, chromaStride, row, column, this.#midpoint, ac)
        uvMode = chooseMode(uvCdf, this.#uSearch, this.#vSearch)
      }
      this.#symbols.writeSymbol(uvCdf, uvMode)
      if (uvMode === 13) {
        // Positive/positive signs (2 * 3 + 2 - 1), alpha index 7
        // for both slopes (+8 in Q3) in shared context 5.
        this.#symbols.writeSymbol(this.#cflSign, 7)
        this.#symbols.writeSymbol(this.#cflAlpha, 7)
        this.#symbols.writeSymbol(this.#cflAlpha, 7)
      }
    }
    this.#encodePlane(0, row, column, search?.coefficients(yMode))
    if (hasChroma) {
      this.#encodePlane(1, row >> shift, column >> shift, this.#uSearch?.coefficients(uvMode))
      this.#encodePlane(2, row >> shift, column >> shift, this.#vSearch?.coefficients(uvMode))
    }
  }

  #encodePlane(
    plane: 0 | 1 | 2,
    row: number,
    column: number,
    prepared: Int32Array | undefined,
  ): void {
    const rows = plane === 0 ? this.#miRows : this.#miRows >> this.#chromaShift
    const columns = plane === 0 ? this.#miColumns : this.#miColumns >> this.#chromaShift
    const levels =
      plane === 0 ? this.#lumaLevels : plane === 1 ? this.#chromaLevels[0] : this.#chromaLevels[1]
    const dc = plane === 0 ? this.#lumaDc : plane === 1 ? this.#chromaDc[0] : this.#chromaDc[1]
    const coefficients = prepared ?? this.#residual
    let nonzero = coefficients.length
    if (!prepared) {
      nonzero = 0
      const target = plane === 0 ? this.#target.y : plane === 1 ? this.#target.u : this.#target.v
      const stride = plane === 0 ? this.#target.yStride : this.#target.chromaStride
      const prediction = dcPrediction(target, stride, row, column, this.#midpoint)
      const start = 4 * (row * stride + column)
      for (let y = 0; y < 4; y++)
        for (let x = 0; x < 4; x++) {
          const difference = (target[start + y * stride + x] ?? 0) - prediction
          coefficients[y * 4 + x] = difference
          nonzero |= difference
        }
      if (nonzero) forwardLossless4x4(coefficients, this.#temp, coefficients)
    }
    let aboveLevel = 0
    let leftLevel = 0
    let dcSign = 0
    if (row > 0) {
      const context = (row - 1) * columns + column
      aboveLevel = levels[context] ?? 0
      const category = dc[context] ?? 0
      dcSign += category === 1 ? -1 : category === 2 ? 1 : 0
    }
    if (column > 0) {
      const context = row * columns + column - 1
      leftLevel = levels[context] ?? 0
      const category = dc[context] ?? 0
      dcSign += category === 1 ? -1 : category === 2 ? 1 : 0
    }
    const zeroContext = plane === 0 ? 0 : 7 + Number(aboveLevel !== 0) + Number(leftLevel !== 0)
    const zeroCdf = this.#allZeroCdfs[zeroContext]
    if (!zeroCdf) throw invalidInput('AV1 all-zero coefficient context is invalid')
    this.#symbols.writeSymbol(zeroCdf, nonzero ? 0 : 1)
    const context = row * columns + column
    if (!nonzero) {
      levels[context] = 0
      dc[context] = 0
      return
    }
    const result = this.#coefficients.write(
      plane,
      4,
      4,
      0,
      coefficients,
      dcSign < 0 ? 1 : dcSign > 0 ? 2 : 0,
    )
    levels[context] = result.levelContext
    dc[context] = result.dcCategory
    if (row >= rows || column >= columns) throw invalidInput('AV1 coefficient context overflow')
  }
}

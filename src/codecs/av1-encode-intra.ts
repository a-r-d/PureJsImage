import { invalidInput } from '../errors.ts'
import { Av1CoefficientEncoder, type EncoderCdfs, quantizerContext } from './av1-coeff-encode.ts'
import { Av1FilterSearch } from './av1-encode-filter.ts'
import { Av1EncodePalette, screenContentBand } from './av1-encode-palette.ts'
import { Av1PartitionSearch } from './av1-encode-partition.ts'
import { Av1Prediction, bestPrediction } from './av1-encode-predict.ts'
import { Av1TileSymbols } from './av1-encode-symbols.ts'
import {
  angleDeltaDefaults,
  cflAlphaDefaults,
  cflSignDefault,
  edgePartitionCdf,
  intraModeContexts,
  intraTxType16x16Defaults,
  keyframeModeDefaults,
  partitionDefaults,
  reducedIntraTxTypeDefault,
  uvModeDefaults,
  zeroDefaults,
} from './av1-encode-tables.ts'
import {
  Av1ForwardTransform,
  type Av1SquareSize,
  partitionRateWeight,
} from './av1-encode-transform.ts'
import type { Av1FrameHeader } from './av1-frame.ts'
import type { Av1SampleArray } from './av1-intra.ts'
import { av1AcQuantizers } from './av1-quant.ts'
import { inverseTransform } from './av1-transform.ts'

export interface Av1EncodeBand {
  readonly y: Av1SampleArray
  readonly u: Av1SampleArray
  readonly v: Av1SampleArray
  readonly yStride: number
  readonly chromaStride: number
}

const modeTransform = [0, 1, 2, 0, 3, 1, 2, 2, 1, 3, 1, 2, 3, 0] as const
const chromaPlanes = [1, 2] as const
const modeRate = (cdf: Uint16Array, mode: number): number =>
  15 - Math.log2(Math.max(1, (cdf[mode] ?? 0) - (cdf[mode - 1] ?? 0)))
const makeCdf = (values: readonly number[]): Uint16Array => new Uint16Array(values)
const boundary = (width: number) => ({
  above: new Uint8Array(width >> 2),
  left: new Uint8Array(16),
})

const uniformPlane = (data: Av1SampleArray, stride: number, rows: number): boolean => {
  const color = data[stride]
  const end = stride * (1 + rows)
  for (let i = stride + 1; i < end; i++) if (data[i] !== color) return false
  return true
}

/** One tile. The first row of each plane carries the prior superblock row's bottom edge. */
export class Av1LossyTile {
  readonly #symbols = new Av1TileSymbols()
  readonly #coefficients: Av1CoefficientEncoder
  readonly #transform: Av1ForwardTransform
  readonly filters: Av1FilterSearch
  readonly #search: Av1PartitionSearch
  readonly #bitDepth: 8 | 10 | 12
  readonly #maximum: number
  readonly #sampleScale: number
  readonly #highEffort: boolean
  readonly balanced: boolean
  readonly #header: Av1FrameHeader
  readonly #partition = Array.from(partitionDefaults.values(), (contexts) => contexts.map(makeCdf))
  readonly #skip = Uint16Array.of(31671, 32768, 0)
  readonly #yMode = keyframeModeDefaults.flatMap((row) => row.map(makeCdf))
  readonly #uvMode = uvModeDefaults.map(makeCdf)
  readonly #angles = angleDeltaDefaults.map(makeCdf)
  readonly #txType = [
    Array.from({ length: 13 }, () => makeCdf(reducedIntraTxTypeDefault)),
    Array.from({ length: 13 }, () => makeCdf(reducedIntraTxTypeDefault)),
    intraTxType16x16Defaults.map(makeCdf),
  ]
  readonly #predictions: readonly [Av1Prediction, Av1Prediction, Av1Prediction]
  readonly #modes: ReturnType<typeof boundary>
  readonly #cflSign = makeCdf(cflSignDefault)
  readonly #cflAlpha = cflAlphaDefaults.map(makeCdf)
  readonly #lumaAc: Int16Array
  readonly #chromaShift: 0 | 1
  readonly #zero: Uint16Array[][]
  readonly #sizes: ReturnType<typeof boundary>
  readonly #contexts: readonly ReturnType<typeof boundary>[]
  #palette?: Av1EncodePalette
  #marginLuma = -1
  get screenContent(): boolean {
    return this.#palette !== undefined
  }
  #quantizer: number
  #delta = 0
  readonly #deltaCdf = Uint16Array.of(28160, 32120, 32677, 32768, 0)
  #activity?: Float64Array
  get adaptiveQuantization(): boolean {
    return this.#activity !== undefined
  }
  #lumaTransform = 0
  readonly #residual = new Float64Array(1024)

  constructor(
    header: Av1FrameHeader,
    highEffort: boolean,
    defaults: EncoderCdfs,
    chromaShift: 0 | 1,
    bitDepth: 8 | 10 | 12 = 8,
    balanced = false,
  ) {
    this.balanced = balanced
    this.#bitDepth = bitDepth
    this.#maximum = (1 << bitDepth) - 1
    // The mode score uses absolute sample differences. Scale its bit penalty
    // and the activity threshold by the same factor as the source samples.
    this.#sampleScale = 1 << (bitDepth - 8)
    this.#chromaShift = chromaShift
    const maxUvSamples = chromaShift ? 256 : 1024
    // Chroma-from-luma uses three fractional bits. Even a 12-bit maximum
    // becomes 32760 before subtracting the block mean.
    this.#lumaAc = new Int16Array(maxUvSamples)
    this.#predictions = [
      new Av1Prediction(0, bitDepth),
      new Av1Prediction(maxUvSamples, bitDepth),
      new Av1Prediction(maxUvSamples, bitDepth),
    ]
    this.#highEffort = highEffort
    this.#header = header
    this.filters = new Av1FilterSearch(header, chromaShift, bitDepth)
    const q = header.baseQuantizer
    this.#quantizer = q
    const qContext = quantizerContext(q)
    this.#coefficients = new Av1CoefficientEncoder(this.#symbols, defaults)
    this.#transform = new Av1ForwardTransform(q, chromaShift, bitDepth, balanced)
    this.#search = new Av1PartitionSearch(this.#transform, bitDepth)
    this.#zero = zeroDefaults.map((sizes) =>
      sizes[qContext].map((v) => Uint16Array.of(v, 32768, 0)),
    )
    const stride = Math.ceil(header.frameWidth / 8) * 8
    this.#modes = boundary(stride)
    this.#sizes = boundary(stride)
    this.#contexts = [
      boundary(stride),
      boundary(stride >> chromaShift),
      boundary(stride >> chromaShift),
    ]
  }

  encodeBand(band: Av1EncodeBand, top: number, rows: number): void {
    if (top === 0 && screenContentBand(band.y, band.yStride, rows, -1, this.#bitDepth)) {
      const quantizers = av1AcQuantizers[this.#bitDepth === 8 ? 0 : this.#bitDepth === 10 ? 1 : 2]
      this.#palette = new Av1EncodePalette(
        band.yStride,
        quantizers[this.#header.baseQuantizer] ?? 4,
        quantizers[this.#header.baseQuantizer + this.#header.deltaUAc] ?? 4,
        this.#bitDepth,
      )
      this.#search.palette = this.#palette
      this.filters.screenContent = true
      // A blank top margin can precede either artwork or a photo. Signal both
      // tools now, then decide on pixels as they arrive in later bands.
      if (
        rows < this.#header.frameHeight &&
        band.chromaStride > 0 &&
        this.#header.frameWidth >= 128 &&
        uniformPlane(band.y, band.yStride, rows) &&
        uniformPlane(band.u, band.chromaStride, rows >> this.#chromaShift) &&
        uniformPlane(band.v, band.chromaStride, rows >> this.#chromaShift)
      )
        this.#marginLuma = band.y[band.yStride] ?? 0
    } else if (this.#marginLuma >= 0) {
      const screen = screenContentBand(band.y, band.yStride, rows, this.#marginLuma, this.#bitDepth)
      if (screen !== undefined) {
        this.#marginLuma = -1
        if (!screen && this.#palette) {
          this.#search.palette = undefined
          this.#palette.y.count = 0
          this.#palette.uv.count = 0
        }
      }
    }
    // Relative masking needs two complete superblock columns for comparison.
    if (
      top === 0 &&
      (!this.#palette || this.#marginLuma >= 0) &&
      band.chromaStride > 0 &&
      this.#header.frameWidth >= 128
    )
      this.#activity = new Float64Array(Math.ceil(band.yStride / 64))
    const activity = this.#search.palette ? undefined : this.#activity
    const mean = activity ? this.#measureActivity(band, rows, activity) : 0
    const masking = this.balanced ? 0.04 : 0.16
    const base = this.#header.baseQuantizer
    const minStep = Math.ceil((1 - base) / 4),
      maxStep = Math.floor((255 - base) / 4)
    for (let x = 0; x < band.yStride; x += 64) {
      if (activity) {
        const difference = (activity[x >> 6] ?? mean) - mean
        const step = Math.round((base * Math.max(-0.24, Math.min(0.24, masking * difference))) / 4)
        const q = base + 4 * Math.max(minStep, Math.min(maxStep, step))
        this.#delta = (q - this.#quantizer) / 4
        if (this.#delta) this.#transform.setQuantizer(q)
        this.#quantizer = q
      }
      const measure = this.filters.begin(band, top, x)
      this.#encodePartition(band, top, rows, x, 0, 64, true, false)
      if (measure) this.filters.observe(band, x)
    }
  }

  // Log standard deviation limits the influence of a few high-contrast cells.
  // Measure before reconstruction overwrites source samples in this band.
  #measureActivity(band: Av1EncodeBand, rows: number, activities: Float64Array): number {
    let total = 0
    let cells = 0
    for (let left = 0; left < band.yStride; left += 64) {
      let activity = 0
      let count = 0
      const right = Math.min(left + 64, band.yStride)
      for (let y = 0; y < rows; y += 8)
        for (let x = left; x < right; x += 8) {
          let sum = 0,
            squares = 0
          for (let dy = 0; dy < 8; dy += 2)
            for (let dx = 0; dx < 8; dx += 2) {
              const value = band.y[(1 + y + dy) * band.yStride + x + dx] ?? 0
              sum += value
              squares += value * value
            }
          activity += Math.log1p(Math.sqrt(16 * squares - sum * sum) / (16 * this.#sampleScale))
          count++
        }
      activities[left >> 6] = activity / count
      total += activity
      cells += count
    }
    return total / cells
  }

  #writeDelta(): void {
    const magnitude = Math.abs(this.#delta)
    this.#symbols.writeSymbol(this.#deltaCdf, Math.min(3, magnitude))
    if (magnitude >= 3) {
      const bits = 31 - Math.clz32(magnitude - 1)
      for (let b = 2; b >= 0; b--) this.#symbols.writeBoolean(((bits - 1) >> b) & 1)
      const extra = magnitude - 1 - (1 << bits)
      for (let b = bits - 1; b >= 0; b--) this.#symbols.writeBoolean((extra >> b) & 1)
    }
    if (magnitude) this.#symbols.writeBoolean(Number(this.#delta < 0))
  }

  finish(): Uint8Array {
    return this.#symbols.finish()
  }

  #encodePartition(
    band: Av1EncodeBand,
    top: number,
    rows: number,
    x: number,
    y: number,
    size: number,
    topRight: boolean,
    bottomLeft: boolean,
  ): void {
    if (y >= rows || x >= band.yStride) return
    const half = size >> 1
    const hasRows = y + half < rows
    const hasColumns = x + half < band.yStride
    if (size === 32) this.#search.choose(band.y, band.yStride, top, x, y, rows, size)
    if (size === 4) {
      this.#encodeBlock(band, top, rows, x, y, size, topRight, bottomLeft)
      return
    }
    const above = top + y > 0 && (this.#sizes.above[x >> 2] ?? 0) < size
    const left = x > 0 && (this.#sizes.left[y >> 2] ?? 0) < size
    const partition = this.#partition[28 - Math.clz32(size)]?.[Number(left) * 2 + Number(above)]
    if (!partition) throw invalidInput('Missing AV1 partition context')
    const split = size === 64 || this.#search.split(x, y, size)
    if (hasRows && hasColumns) this.#symbols.writeSymbol(partition, split ? 3 : 0)
    else if (hasColumns)
      this.#symbols.writeSymbol(edgePartitionCdf(partition, size, 'horizontal'), 1)
    else if (hasRows) this.#symbols.writeSymbol(edgePartitionCdf(partition, size, 'vertical'), 1)
    if (split) {
      this.#encodePartition(band, top, rows, x, y, half, true, true)
      this.#encodePartition(band, top, rows, x + half, y, half, topRight, false)
      this.#encodePartition(band, top, rows, x, y + half, half, true, bottomLeft)
      this.#encodePartition(band, top, rows, x + half, y + half, half, false, false)
      return
    }
    if (size !== 8 && size !== 16 && size !== 32) throw invalidInput('Invalid AV1 leaf partition')
    this.#encodeBlock(band, top, rows, x, y, size, topRight, bottomLeft)
  }

  #encodeBlock(
    band: Av1EncodeBand,
    top: number,
    rows: number,
    x: number,
    y: number,
    size: Av1SquareSize,
    topRight: boolean,
    bottomLeft: boolean,
  ): void {
    this.filters.block(x, y, size)
    const shift = this.#chromaShift
    const hasChroma =
      band.chromaStride > 0 && (!shift || size > 4 || ((x & 4) !== 0 && (y & 4) !== 0))
    const uvSize = !shift ? size : size === 32 ? 16 : size === 16 ? 8 : 4
    const uvX = shift ? (x & ~7) >> 1 : x,
      uvY = shift ? (y & ~7) >> 1 : y
    const aboveMode = top + y ? (this.#modes.above[x >> 2] ?? 0) : 0
    const leftMode = x ? (this.#modes.left[y >> 2] ?? 0) : 0
    const yCdf =
      this.#yMode[(intraModeContexts[aboveMode] ?? 0) * 5 + (intraModeContexts[leftMode] ?? 0)]
    if (!yCdf) throw invalidInput('Missing AV1 luma mode context')
    const rateWeight = this.#quantizer * 0.4 * this.#sampleScale
    const palette = this.#search.palette
    if (palette) {
      palette.y.count = 0
      palette.uv.count = 0
      if (size >= 8) {
        palette.y.find(band.y, undefined, band.yStride, (y + 1) * band.yStride + x, size)
        if (hasChroma)
          palette.uv.find(
            band.u,
            band.v,
            band.chromaStride,
            (uvY + 1) * band.chromaStride + uvX,
            uvSize,
          )
      }
    }
    this.#scorePlane(0, band.y, band.yStride, top, x, y, size, topRight, bottomLeft, rows)
    let yMode = bestPrediction(this.#predictions[0], undefined, yCdf, rateWeight)
    const angleCdf = this.#angles[yMode - 1]
    let yDelta =
      size >= 8 && yMode >= 1 && yMode <= 8 && angleCdf
        ? this.#predictions[0].refineAngle(
            yMode,
            band.y,
            band.yStride,
            (y + 1) * band.yStride + x,
            size,
            rateWeight,
            angleCdf,
          )
        : 0
    if (this.balanced && (this.#highEffort || yMode !== 0)) {
      const mode = this.#refineMode(
        band,
        false,
        (y + 1) * band.yStride + x,
        size,
        yCdf,
        yMode,
        yDelta,
        size >= 8,
      )
      if (mode !== yMode) yDelta = 0
      yMode = mode
    }
    if (palette?.y.count) {
      const cost = this.#transformCost(
        0,
        band.y,
        band.yStride,
        (y + 1) * band.yStride + x,
        size,
        yMode,
        yDelta,
      )
      if (palette.y.distortion + palette.y.bits * partitionRateWeight < cost) {
        yMode = 0
        yDelta = 0
        palette.y.reconstruct(band.y, undefined, band.yStride, (y + 1) * band.yStride + x, size)
      } else palette.y.count = 0
    }
    this.#symbols.writeSymbol(this.#skip, 0)
    if (this.#activity && ((x | y) & 63) === 0) this.#writeDelta()
    this.#symbols.writeSymbol(yCdf, yMode)
    if (size >= 8) this.#writeAngle(yMode, yDelta)
    const yActive = palette?.y.count
      ? 0
      : this.#preparePlane(0, band.y, band.yStride, x, y, size, yMode, yDelta)
    let uvMode = 0,
      uvDelta = 0
    if (hasChroma) {
      const uvCdf = this.#uvMode[yMode]
      if (!uvCdf) throw invalidInput('Missing AV1 chroma mode CDF')
      this.#scorePlane(
        1,
        band.u,
        band.chromaStride,
        top >> shift,
        uvX,
        uvY,
        uvSize,
        topRight,
        bottomLeft,
        rows >> this.#chromaShift,
      )
      this.#scorePlane(
        2,
        band.v,
        band.chromaStride,
        top >> shift,
        uvX,
        uvY,
        uvSize,
        topRight,
        bottomLeft,
        rows >> this.#chromaShift,
      )
      uvMode =
        size === 4
          ? 0
          : bestPrediction(this.#predictions[1], this.#predictions[2], uvCdf, rateWeight)
      const lumaVariance = this.#subsampleLuma(
        band.y,
        band.yStride,
        uvX << shift,
        uvY << shift,
        uvSize,
      )
      const u = this.#predictions[1],
        v = this.#predictions[2]
      const uvOffset = (1 + uvY) * band.chromaStride + uvX
      u.scoreCfl(this.#lumaAc, lumaVariance, band.u, band.chromaStride, uvOffset, uvSize)
      v.scoreCfl(this.#lumaAc, lumaVariance, band.v, band.chromaStride, uvOffset, uvSize)
      const oldCost =
        (u.costs[uvMode] ?? 0) + (v.costs[uvMode] ?? 0) + rateWeight * modeRate(uvCdf, uvMode)
      const cflCost =
        (u.costs[13] ?? 0) +
        (v.costs[13] ?? 0) +
        rateWeight *
          (modeRate(uvCdf, 13) + 3 + Number(u.alpha !== 0) * 2 + Number(v.alpha !== 0) * 2)
      if ((u.alpha || v.alpha) && cflCost < oldCost) uvMode = 13
      const uvAngleCdf = this.#angles[uvMode - 1]
      if (this.#highEffort && size >= 8 && uvMode >= 1 && uvMode <= 8 && uvAngleCdf)
        uvDelta = u.refineAngle(
          uvMode,
          band.u,
          band.chromaStride,
          uvOffset,
          uvSize,
          rateWeight,
          uvAngleCdf,
          v,
          band.v,
        )
      if (this.balanced) {
        const mode = this.#refineMode(
          band,
          true,
          uvOffset,
          uvSize,
          uvCdf,
          uvMode,
          uvDelta,
          size >= 8,
        )
        if (mode !== uvMode) uvDelta = 0
        uvMode = mode
      }
      if (palette?.uv.count) {
        if (yActive) palette.savedLuma.set(this.#transform.coefficients.subarray(0, size * size))
        const cost =
          this.#transformCost(1, band.u, band.chromaStride, uvOffset, uvSize, uvMode, uvDelta) +
          this.#transformCost(2, band.v, band.chromaStride, uvOffset, uvSize, uvMode, uvDelta)
        if (palette.uv.distortion + palette.uv.bits * partitionRateWeight < cost) {
          uvMode = 0
          uvDelta = 0
          palette.uv.reconstruct(band.u, band.v, band.chromaStride, uvOffset, uvSize)
        } else palette.uv.count = 0
        if (yActive) this.#transform.coefficients.set(palette.savedLuma.subarray(0, size * size))
      }
      this.#symbols.writeSymbol(uvCdf, uvMode)
      if (uvMode === 13) this.#writeCfl(this.#predictions[1].alpha, this.#predictions[2].alpha)
      if (size >= 8) this.#writeAngle(uvMode, uvDelta)
    }
    this.#palette?.write(this.#symbols, x, top + y, size, yMode, uvMode, hasChroma, uvSize)
    this.#emitPlane(0, top, x, y, size, yMode, yActive)
    if (hasChroma) {
      for (const plane of chromaPlanes) {
        const active = palette?.uv.count
          ? 0
          : this.#preparePlane(
              plane,
              plane === 1 ? band.u : band.v,
              band.chromaStride,
              uvX,
              uvY,
              uvSize,
              uvMode,
              uvDelta,
            )
        this.#emitPlane(plane, top >> shift, uvX, uvY, uvSize, uvMode, active)
      }
    }
    this.#modes.above.fill(yMode, x >> 2, (x + size) >> 2)
    this.#modes.left.fill(yMode, y >> 2, (y + size) >> 2)
    this.#sizes.above.fill(size, x >> 2, (x + size) >> 2)
    this.#sizes.left.fill(size, y >> 2, (y + size) >> 2)
  }

  #subsampleLuma(
    pixels: Av1SampleArray,
    stride: number,
    x: number,
    y: number,
    size: Av1SquareSize,
  ): number {
    let sum = 0
    if (!this.#chromaShift) {
      for (let j = 0; j < size; j++) {
        const row = (1 + y + j) * stride + x
        for (let i = 0; i < size; i++) {
          const level = 8 * (pixels[row + i] ?? 0)
          this.#lumaAc[j * size + i] = level
          sum += level
        }
      }
    } else
      for (let j = 0; j < size; j++)
        for (let i = 0; i < size; i++) {
          const p = (1 + y + 2 * j) * stride + x + 2 * i
          const level =
            2 *
            ((pixels[p] ?? 0) +
              (pixels[p + 1] ?? 0) +
              (pixels[p + stride] ?? 0) +
              (pixels[p + stride + 1] ?? 0))
          this.#lumaAc[j * size + i] = level
          sum += level
        }
    const mean = Math.floor((sum + (size * size) / 2) / (size * size))
    let variance = 0
    for (let i = 0; i < size * size; i++) {
      const ac = (this.#lumaAc[i] ?? 0) - mean
      this.#lumaAc[i] = ac
      variance += ac * ac
    }
    return variance
  }

  #writeCfl(u: number, v: number): void {
    const signU = u < 0 ? 1 : u > 0 ? 2 : 0,
      signV = v < 0 ? 1 : v > 0 ? 2 : 0
    this.#symbols.writeSymbol(this.#cflSign, 3 * signU + signV - 1)
    if (u) {
      const cdf = this.#cflAlpha[(signU - 1) * 3 + signV]
      if (!cdf) throw invalidInput('Missing AV1 U alpha CDF')
      this.#symbols.writeSymbol(cdf, Math.abs(u) - 1)
    }
    if (v) {
      const cdf = this.#cflAlpha[(signV - 1) * 3 + signU]
      if (!cdf) throw invalidInput('Missing AV1 V alpha CDF')
      this.#symbols.writeSymbol(cdf, Math.abs(v) - 1)
    }
  }

  #writeAngle(mode: number, delta: number): void {
    if (mode < 1 || mode > 8) return
    const cdf = this.#angles[mode - 1]
    if (!cdf) throw invalidInput('Missing AV1 angle CDF')
    this.#symbols.writeSymbol(cdf, 3 + delta)
  }

  #scorePlane(
    plane: 0 | 1 | 2,
    pixels: Av1SampleArray,
    stride: number,
    top: number,
    x: number,
    y: number,
    size: Av1SquareSize,
    topRight: boolean,
    bottomLeft: boolean,
    rows: number,
  ): void {
    const offset = (1 + y) * stride + x
    const prediction = this.#predictions[plane]
    prediction.edges(pixels, stride, offset, size, top + y > 0, x > 0, topRight, bottomLeft, rows)
    prediction.scoreModes(pixels, stride, offset, size)
  }

  // A low spatial prediction error can still produce many expensive
  // coefficients. Compare the estimated transform cost to DC, which
  // often captures a smooth block or a previously compressed texture.
  // Test chroma from luma even when its spatial score ranks behind
  // the leading mode. High effort also examines nearby spatial scores.
  #refineMode(
    band: Av1EncodeBand,
    chroma: boolean,
    offset: number,
    size: Av1SquareSize,
    cdf: Uint16Array,
    selected: number,
    delta: number,
    allowAngle: boolean,
  ): number {
    const first = this.#predictions[chroma ? 1 : 0]
    const second = chroma ? this.#predictions[2] : undefined
    const threshold = 1.3 * ((first.costs[selected] ?? 0) + (second?.costs[selected] ?? 0))
    let best = Infinity,
      winner = selected
    const count = chroma ? 14 : 13
    for (let mode = 0; mode < count; mode++) {
      if (mode !== 0 && mode !== selected) {
        if ((!this.#highEffort || (chroma && !allowAngle)) && mode !== 13) continue
        if (mode === 13 && !first.alpha && !second?.alpha) continue
        if ((first.costs[mode] ?? Infinity) + (second?.costs[mode] ?? 0) > threshold) continue
      }
      const angle = mode === selected ? delta : 0
      let bits = modeRate(cdf, mode)
      if (allowAngle && mode >= 1 && mode <= 8) {
        const table = this.#angles[mode - 1]
        if (!table) throw invalidInput('Missing AV1 angle CDF')
        bits += modeRate(table, 3 + angle)
      }
      if (mode === 13) bits += 3 + Number(first.alpha !== 0) * 2 + Number(second?.alpha !== 0) * 2
      const cost =
        bits * partitionRateWeight +
        (chroma
          ? this.#transformCost(1, band.u, band.chromaStride, offset, size, mode, angle) +
            this.#transformCost(2, band.v, band.chromaStride, offset, size, mode, angle)
          : this.#transformCost(0, band.y, band.yStride, offset, size, mode, angle))
      if (cost < best) {
        best = cost
        winner = mode
      }
    }
    return winner
  }

  #transformCost(
    plane: 0 | 1 | 2,
    pixels: Av1SampleArray,
    stride: number,
    offset: number,
    size: Av1SquareSize,
    mode: number,
    delta: number,
  ): number {
    const predictor = this.#predictions[plane]
    predictor.predict(mode, size, delta)
    for (let j = 0; j < size; j++)
      for (let i = 0; i < size; i++)
        this.#residual[j * size + i] =
          (pixels[offset + j * stride + i] ?? 0) - (predictor.samples[j * size + i] ?? 0)
    this.#transform.quantize(
      this.#residual,
      size,
      size === 32 ? 0 : (modeTransform[mode] ?? 0),
      true,
      plane,
    )
    return this.#transform.cost
  }

  #preparePlane(
    plane: 0 | 1 | 2,
    pixels: Av1SampleArray,
    stride: number,
    x: number,
    y: number,
    size: Av1SquareSize,
    mode: number,
    delta: number,
  ): number {
    const offset = (1 + y) * stride + x
    const predictor = this.#predictions[plane]
    predictor.predict(mode, size, delta)
    const pred = predictor.samples
    let txType: 0 | 1 | 2 | 3 | 9 = size === 32 ? 0 : (modeTransform[mode] ?? 0)
    let support = 0
    for (let row = 0; row < size; row++) {
      for (let col = 0; col < size; col++) {
        const difference =
          (pixels[offset + row * stride + col] ?? 0) - (pred[row * size + col] ?? 0)
        this.#residual[row * size + col] = difference
        if (difference) support++
      }
    }
    let activeRows = this.#transform.quantize(this.#residual, size, txType, false, plane)
    if (
      this.#highEffort ||
      this.balanced ||
      (!this.#search.palette && size === (plane === 0 || !this.#chromaShift ? 32 : 16))
    )
      activeRows = this.#coefficients.refine(
        plane,
        size,
        this.#transform.scaledTargets(size, plane),
        this.#transform.coefficients,
      )
    let residual = activeRows
      ? inverseTransform(
          this.#transform.coefficients,
          size,
          size,
          txType,
          plane,
          this.#header,
          this.#quantizer,
          this.#bitDepth,
          activeRows,
        )
      : undefined
    if (
      !plane &&
      size <= 16 &&
      residual &&
      support * 4 <= size * size &&
      this.#transform.chooseIdentity(this.#residual, residual, size)
    ) {
      txType = 9
      activeRows = size
      residual = inverseTransform(
        this.#transform.coefficients,
        size,
        size,
        txType,
        plane,
        this.#header,
        this.#quantizer,
        this.#bitDepth,
        activeRows,
      )
    }
    if (!plane) this.#lumaTransform = txType
    for (let row = 0; row < size; row++) {
      for (let col = 0; col < size; col++) {
        pixels[offset + row * stride + col] = Math.max(
          0,
          Math.min(
            this.#maximum,
            (pred[row * size + col] ?? 0) + (residual?.[row * size + col] ?? 0),
          ),
        )
      }
    }
    return activeRows
  }

  #emitPlane(
    plane: 0 | 1 | 2,
    top: number,
    x: number,
    y: number,
    size: Av1SquareSize,
    mode: number,
    activeRows: number,
  ): void {
    const txType = plane === 0 ? this.#lumaTransform : size === 32 ? 0 : (modeTransform[mode] ?? 0)
    const haveAbove = top + y > 0
    const ctx = this.#contexts[plane]
    if (!ctx) throw invalidInput('Missing AV1 coefficient boundary')
    let above = 0,
      left = 0,
      sign = 0
    for (let i = 0; i < size >> 2; i++) {
      const a = haveAbove ? (ctx.above[(x >> 2) + i] ?? 0) : 0
      const l = x ? (ctx.left[(y >> 2) + i] ?? 0) : 0
      above |= a
      left |= l
      sign += (a >= 128 ? 1 : a >= 64 ? -1 : 0) + (l >= 128 ? 1 : l >= 64 ? -1 : 0)
    }
    const zero =
      this.#zero[29 - Math.clz32(size)]?.[plane ? 7 + Number(above !== 0) + Number(left !== 0) : 0]
    if (!zero) throw invalidInput('Missing AV1 coefficient skip CDF')
    this.#symbols.writeSymbol(zero, activeRows ? 0 : 1)
    let context = 0
    if (activeRows) {
      if (!plane && size < 32) {
        const txCdf = this.#txType[29 - Math.clz32(size)]?.[mode]
        if (!txCdf) throw invalidInput('Missing AV1 transform type CDF')
        this.#symbols.writeSymbol(
          txCdf,
          txType === 9 ? 0 : txType === 0 ? 1 : txType === 1 ? 3 : txType === 2 ? 4 : 2,
        )
      }
      const coeffs = this.#transform.coefficients
      const block = this.#coefficients.write(
        plane,
        size,
        size,
        txType,
        coeffs,
        sign < 0 ? 1 : sign > 0 ? 2 : 0,
      )
      context = block.levelContext | (block.dcCategory << 6)
    }
    ctx.above.fill(context, x >> 2, (x + size) >> 2)
    ctx.left.fill(context, y >> 2, (y + size) >> 2)
  }
}

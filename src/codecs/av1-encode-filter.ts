import {
  Av1CdefScores,
  candidatePrimary as primary,
  candidateSecondary as secondary,
} from './av1-encode-cdef.ts'
import type { Av1EncodeBand } from './av1-encode-intra.ts'
import type { Av1FrameHeader } from './av1-frame.ts'
import type { Av1SampleArray } from './av1-intra.ts'
import {
  type Av1FilterPlane,
  type Av1PostFilterState,
  applyAv1LoopFilter,
} from './av1-post-filter.ts'

export interface Av1EncoderFilters {
  readonly level: number
  readonly primary: number
  readonly secondary: number
  readonly uvPrimary: number
  readonly uvSecondary: number
  readonly damping: number
}

// Strong deblocking can blur real graphic edges at unsampled superblock boundaries.
const screenLevels = [0, 4, 8, 12] as const

const addRegion = (score: Float64Array, total: Float64Array, squares: Float64Array): void => {
  const original = score[0] ?? 0
  for (let i = 0; i < score.length; i++) {
    const cost = score[i] ?? 0
    total[i] = (total[i] ?? 0) + cost
    squares[i] = (squares[i] ?? 0) + (original - cost) ** 2
  }
}

const conservativeCost = (
  scores: Float64Array,
  squares: Float64Array,
  index: number,
  samples: number,
  factor: number,
): number => {
  const cost = scores[index] ?? 0
  if (!factor) return cost
  const gain = (scores[0] ?? 0) - cost
  return cost + Math.sqrt(factor * Math.max(0, (squares[index] ?? 0) - (gain * gain) / samples))
}

type SamplePlanes = [Av1SampleArray, Av1SampleArray, Av1SampleArray]
const makePlanes = (chroma: number, bitDepth: 8 | 10 | 12): SamplePlanes => {
  const Samples = bitDepth === 8 ? Uint8Array : Uint16Array
  return [new Samples(4096), new Samples(chroma), new Samples(chroma)]
}
const unusedRestoration = {
  columns: 0,
  rows: 0,
  unitSize: 0,
  types: new Uint8Array(0),
  sgrSets: new Uint8Array(0),
  sgrXqd: new Int16Array(0),
  wiener: new Int8Array(0),
}

/** Compares filter strengths on a bounded, evenly spaced sample of superblocks.
 * The frame header can be finalized after tile coding because one CDEF strength
 * per plane requires zero index bits. The intra predictor always uses unfiltered pixels. */
export class Av1FilterSearch {
  readonly #header: Av1FrameHeader
  readonly #source: SamplePlanes
  readonly #recon: SamplePlanes
  readonly #cdef: Av1CdefScores
  readonly #filtered: SamplePlanes
  readonly #extents: [Uint8Array, Uint8Array, Uint8Array]
  readonly #bitDepth: 8 | 10 | 12
  readonly #chromaShift: 0 | 1
  readonly #lumaScores = new Float64Array(20)
  readonly #chromaScores = new Float64Array(20)
  readonly #regionY = new Float64Array(20)
  readonly #regionUv = new Float64Array(20)
  readonly #squaresY = new Float64Array(20)
  readonly #squaresUv = new Float64Array(20)
  #samples = 0
  readonly #levels: readonly number[]
  readonly #interval: number
  readonly #columns: number
  readonly #stagger: number
  readonly #damping: number
  screenContent = false
  #sampling = false
  #width = 0
  #height = 0

  constructor(header: Av1FrameHeader, chromaShift: 0 | 1, bitDepth: 8 | 10 | 12 = 8) {
    this.#bitDepth = bitDepth
    this.#chromaShift = chromaShift
    const uvSamples = chromaShift ? 1024 : 4096
    this.#source = makePlanes(uvSamples, bitDepth)
    this.#recon = makePlanes(uvSamples, bitDepth)
    this.#filtered = makePlanes(uvSamples, bitDepth)
    this.#extents = [
      new Uint8Array(256),
      new Uint8Array(uvSamples >> 4),
      new Uint8Array(uvSamples >> 4),
    ]
    this.#header = header
    const q = header.baseQuantizer
    this.#levels = [
      0,
      Math.min(63, Math.max(1, Math.round((q * q) / 1600))),
      Math.min(63, Math.max(2, Math.round((q * q) / 800))),
      Math.min(63, Math.max(3, Math.round((q * q) / 480))),
    ]
    this.#damping = 3 + (q >> 6)
    this.#cdef = new Av1CdefScores(this.#damping, bitDepth)
    this.#columns = Math.ceil(header.frameWidth / 64)
    this.#interval = Math.max(
      1,
      Math.ceil((Math.ceil(header.frameWidth / 64) * Math.ceil(header.frameHeight / 64)) / 6),
    )
    // A whole-row stride would otherwise sample one column for the entire image.
    this.#stagger =
      this.#interval % this.#columns === 0 ? Math.max(1, Math.round(this.#columns * 0.618)) : 0
  }

  begin(band: Av1EncodeBand, top: number, x: number): boolean {
    const row = top >> 6
    const column =
      ((x >> 6) +
        (this.#stagger ? Math.floor((row * this.#columns) / this.#interval) * this.#stagger : 0)) %
      this.#columns
    const index = row * this.#columns + column
    this.#sampling = index % this.#interval === Math.floor(this.#interval / 2)
    if (!this.#sampling) return false
    this.#width = Math.min(this.#header.frameWidth - x, 64)
    this.#height = Math.min(this.#header.frameHeight - top, 64)
    this.#copyBand(band, x, this.#source)
    return true
  }

  block(x: number, y: number, size: number): void {
    if (!this.#sampling) return
    const col = (x & 63) >> 2,
      row = y >> 2,
      n = size >> 2
    for (let j = 0; j < n; j++)
      this.#extents[0].fill(size, (row + j) * 16 + col, (row + j) * 16 + col + n)
    const shift = this.#chromaShift
    const uv = Math.max(4, size >> shift),
      uvCol = col >> shift,
      uvRow = row >> shift
    for (let j = 0; j < uv >> 2; j++) {
      const p = (uvRow + j) * (16 >> shift) + uvCol
      this.#extents[1].fill(uv, p, p + (uv >> 2))
      this.#extents[2].fill(uv, p, p + (uv >> 2))
    }
  }

  #copyBand(band: Av1EncodeBand, x: number, destination: SamplePlanes): void {
    const planes = [band.y, band.u, band.v]
    for (let i = 0; i < 3; i++) {
      const data = planes[i],
        out = destination[i],
        stride = i ? band.chromaStride : band.yStride
      if (!data || !out || !stride) continue
      const shift = i ? this.#chromaShift : 0
      const w = (Math.ceil(this.#width / 8) * 8) >> shift,
        h = (Math.ceil(this.#height / 8) * 8) >> shift
      const left = x >> shift
      for (let row = 0; row < h; row++) {
        const at = (row + 1) * stride + left
        out.set(data.subarray(at, at + w), row * (64 >> shift))
      }
    }
  }

  observe(band: Av1EncodeBand, x: number): void {
    this.#copyBand(band, x, this.#recon)
    const width = this.#width,
      height = this.#height
    const miColumns = Math.ceil(width / 8) * 2,
      miRows = Math.ceil(height / 8) * 2
    const zero = new Uint8Array(256)
    const state: Av1PostFilterState = {
      bitDepth: this.#bitDepth,
      chromaShiftX: this.#chromaShift,
      chromaShiftY: this.#chromaShift,
      cdefColumns: 1,
      cdefIndices: Uint16Array.of(1),
      contextMiColumns: 16,
      contextMiRows: 16,
      miColumns,
      miRows,
      miColumnStart: 0,
      miRowStart: 0,
      skips: zero,
      segmentIds: zero,
      transformWidths: this.#extents,
      transformHeights: this.#extents,
      restoration: [unusedRestoration, unusedRestoration, unusedRestoration],
    }
    const mono = band.chromaStride === 0
    const descriptor = (data: Av1SampleArray, i: number): Av1FilterPlane => ({
      data,
      width: i ? (mono ? 0 : (miColumns * 4) >> this.#chromaShift) : miColumns * 4,
      height: i ? (mono ? 0 : (miRows * 4) >> this.#chromaShift) : miRows * 4,
      stride: i ? 64 >> this.#chromaShift : 64,
    })
    const planes: [Av1FilterPlane, Av1FilterPlane, Av1FilterPlane] = [
      descriptor(this.#filtered[0], 0),
      descriptor(this.#filtered[1], 1),
      descriptor(this.#filtered[2], 2),
    ]
    const levels = this.screenContent ? screenLevels : this.#levels
    const sparse = !this.screenContent && this.#interval > 1
    const yScores = sparse ? this.#regionY.fill(0) : this.#lumaScores
    const uvScores = sparse ? this.#regionUv.fill(0) : this.#chromaScores
    for (let l = 0; l < levels.length; l++) {
      const level = levels[l] ?? 0
      const header = {
        ...this.#header,
        frameWidth: width,
        frameHeight: height,
        loopFilterLevels: [level, level, mono ? 0 : level, mono ? 0 : level],
        cdefDamping: this.#damping,
      }
      for (let i = 0; i < 3; i++) this.#filtered[i]?.set(this.#recon[i] ?? [])
      if (level) applyAv1LoopFilter(planes, header, state)
      this.#cdef.accumulate(
        planes,
        this.#source,
        width,
        height,
        yScores,
        uvScores,
        l * primary.length,
        this.#chromaShift,
      )
    }
    if (sparse) {
      addRegion(yScores, this.#lumaScores, this.#squaresY)
      addRegion(uvScores, this.#chromaScores, this.#squaresUv)
      this.#samples++
    }
  }

  select(): Av1EncoderFilters {
    let best = Infinity,
      level = 0,
      y = 0,
      uv = 0
    const levels = this.screenContent ? screenLevels : this.#levels
    // A shared strength must improve more than one sampled patch. Charge one
    // standard error of its paired gain, corrected for the sampled fraction.
    const n = this.#samples
    const regions = this.#columns * Math.ceil(this.#header.frameHeight / 64)
    const factor = n > 1 ? (n * (regions - n)) / ((n - 1) * (regions - 1)) : 0
    for (let l = 0; l < levels.length; l++) {
      let yScore = Infinity,
        uvScore = Infinity,
        yc = 0,
        uvc = 0
      for (let c = 0; c < primary.length; c++) {
        const index = l * primary.length + c
        const a = conservativeCost(this.#lumaScores, this.#squaresY, index, n, factor),
          b = conservativeCost(this.#chromaScores, this.#squaresUv, index, n, factor)
        if (a < yScore) {
          yScore = a
          yc = c
        }
        if (b < uvScore) {
          uvScore = b
          uvc = c
        }
      }
      if (yScore + uvScore < best) {
        best = yScore + uvScore
        level = levels[l] ?? 0
        y = yc
        uv = uvc
      }
    }
    return {
      level,
      primary: primary[y] ?? 0,
      secondary: secondary[y] ?? 0,
      uvPrimary: primary[uv] ?? 0,
      uvSecondary: secondary[uv] ?? 0,
      damping: this.#damping,
    }
  }
}

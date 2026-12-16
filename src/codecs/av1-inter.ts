import { invalidInput, unsupportedOperation } from '../errors.ts'
import type { Av1SequenceHeader } from './av1.ts'
import type { Av1FrameHeader } from './av1-frame.ts'
import type { Av1AnimationReference, Av1DecodedFrame } from './av1-intra.ts'
import { Av1MotionSearch } from './av1-motion.ts'
import type { Av1SymbolDecoder } from './av1-symbol.ts'
import { Av1WarpEstimator } from './av1-warp.ts'

// AV1 section 10 default probabilities. Inter frames use size groups instead
// of the neighbor-mode contexts used by key frames.
const modeDefaults = [
  [22801, 23489, 24293, 24756, 25601, 26123, 26606, 27418, 27945, 29228, 29685, 30349, 32768, 0],
  [18673, 19845, 22631, 23318, 23950, 24649, 25527, 27364, 28152, 29701, 29984, 30852, 32768, 0],
  [19770, 20979, 23396, 23939, 24241, 24654, 25136, 27073, 27830, 29360, 29730, 30659, 32768, 0],
  [20155, 21301, 22838, 23178, 23261, 23533, 23703, 24804, 25352, 26575, 27016, 28049, 32768, 0],
]
const binary = (p: number) => Uint16Array.of(p, 32768, 0)

// Each 8x8 cell stores an eighth-pixel translation, plus a packed
// reference index, NEWMV flag, block dimensions and two filter indices.
// The top two bits record the loop-filter mode type and residual skip.
export const av1MotionBytesPerCell = 6
export interface Av1MotionField {
  readonly cells: Uint16Array
  readonly x: Int16Array
  readonly y: Int16Array
  readonly hints: readonly number[]
  readonly stride: number
}

export const createAv1MotionField = (
  header: Av1FrameHeader,
  references: readonly (Av1AnimationReference | undefined)[],
): Av1MotionField | undefined => {
  if (!header.inter) return undefined
  const stride = Math.ceil(header.frameWidth / 8)
  const hints = header.inter.refFrameIdx.map((slot) => {
    const source = references[slot]
    if (!source) throw invalidInput('Missing AV1 motion reference')
    if (source.decoded.width !== header.frameWidth || source.decoded.height !== header.frameHeight)
      throw unsupportedOperation('Scaled AV1 motion references are not supported')
    return source.header.orderHint
  })
  const count = stride * Math.ceil(header.frameHeight / 8)
  return {
    hints,
    stride,
    cells: new Uint16Array(count),
    x: new Int16Array(count),
    y: new Int16Array(count),
  }
}

const infoAt = (motion: Av1MotionField, x: number, y: number) => {
  if (x < 0 || x >= motion.stride || y < 0) return 0
  return motion.cells[y * motion.stride + x] ?? 0
}

const interpolationDefaults = [
  [31935, 32720],
  [5568, 32719],
  [422, 2938],
  [28244, 32608],
  [31910, 32724],
  [4120, 32712],
  [305, 2247],
  [27403, 32636],
]

const symbol = (symbols: Av1SymbolDecoder, table: Uint16Array | undefined) => {
  if (!table) throw invalidInput('AV1 motion prediction CDF is missing')
  return symbols.readSymbol(table)
}

const singleRefDefaults = [
  [4897, 1555, 4236, 8650, 904, 1444],
  [16973, 16751, 19647, 24773, 11014, 15087],
  [29744, 30279, 31194, 31895, 26875, 30304],
]
const motionDefaults = [
  [10923, 21845],
  [10923, 21845],
  [10923, 21845],
  [7651, 24760],
  [4738, 24765],
  [5391, 25528],
  [19419, 26810],
  [5123, 23606],
  [11606, 24308],
  [26260, 29116],
  [20360, 28062],
  [21679, 26830],
  [29516, 30701],
  [28898, 30397],
  [30878, 31335],
  [32507, 32558],
  [10923, 21845],
  [10923, 21845],
  [28799, 31390],
  [26431, 30774],
  [28973, 31594],
  [29742, 31203],
]

const referenceVote = (ref: number, start: number, split: number, end: number) => {
  if (ref < start || ref > end) return 0
  return ref <= split ? 1 : -1
}

export class Av1InterModes {
  readonly #motion: Av1MotionField | undefined
  constructor(motion: Av1MotionField | undefined) {
    this.#motion = motion
  }

  readonly search = new Av1MotionSearch()
  readonly #warp = new Av1WarpEstimator()
  warp: Av1WarpEstimator | undefined
  overlap: Av1MotionField | undefined
  filterX = 0
  filterY = 0
  readonly #interpolation = interpolationDefaults.map((row) => Uint16Array.of(...row, 32768, 0))
  readonly #isInter = [806, 16662, 20186, 26538].map(binary)
  readonly #yMode = modeDefaults.map((row) => new Uint16Array(row))
  // Only context zero is reachable until compound blocks are supported.
  readonly skipMode = binary(32621)
  readonly #compound = [26828, 24035].map(binary)
  readonly #singleRef = singleRefDefaults.map((row) => row.map(binary))
  readonly #newMv = [24035, 16630, 15339, 8386, 12222, 4676].map(binary)
  readonly #zeroMv = [2175, 1054].map(binary)
  readonly #refMv = [23974, 24188, 17848, 28622, 24312, 19923].map(binary)
  readonly #interIntra = [26887, 27597, 30237].map(binary)
  readonly #obmc = [
    16384, 16384, 16384, 10437, 9371, 9301, 17432, 14423, 15142, 25817, 22823, 22083, 30128, 31014,
    31560, 32638, 16384, 16384, 23664, 20901, 24008, 26879,
  ].map(binary)
  readonly #motionMode = motionDefaults.map((row) => Uint16Array.of(...row, 32768, 0))

  tables() {
    return [
      ...this.search.tables(),
      ...this.#interpolation,
      ...this.#isInter,
      ...this.#yMode,
      this.skipMode,
      ...this.#compound,
      ...this.#singleRef.flat(),
      ...this.#newMv,
      ...this.#zeroMv,
      ...this.#refMv,
      ...this.#interIntra,
      ...this.#obmc,
      ...this.#motionMode,
    ]
  }

  #referenceBit(
    symbols: Av1SymbolDecoder,
    above: number,
    left: number,
    bit: number,
    start: number,
    split: number,
    end: number,
  ) {
    const vote = referenceVote(above, start, split, end) + referenceVote(left, start, split, end)
    return symbol(symbols, this.#singleRef[1 + Math.sign(vote)]?.[bit])
  }

  #readReference(symbols: Av1SymbolDecoder, above: number, left: number) {
    if (this.#referenceBit(symbols, above, left, 0, 1, 4, 7)) {
      if (this.#referenceBit(symbols, above, left, 1, 5, 6, 7)) return 7
      return 5 + this.#referenceBit(symbols, above, left, 5, 5, 5, 6)
    }
    if (this.#referenceBit(symbols, above, left, 2, 1, 2, 4))
      return 3 + this.#referenceBit(symbols, above, left, 4, 3, 3, 4)
    return 1 + this.#referenceBit(symbols, above, left, 3, 1, 1, 2)
  }

  #readFilter(symbols: Av1SymbolDecoder, ref: number, above: number, left: number, dir: number) {
    const shift = 10 + dir * 2
    const a = (above & 7) === ref ? (above >> shift) & 3 : 3
    const b = (left & 7) === ref ? (left >> shift) & 3 : 3
    const context = a === b || b === 3 ? a : a === 3 ? b : 3
    return symbol(symbols, this.#interpolation[4 * dir + context])
  }

  predict(
    symbols: Av1SymbolDecoder,
    sequence: Av1SequenceHeader,
    header: Av1FrameHeader,
    references: readonly (Av1AnimationReference | undefined)[],
    row: number,
    column: number,
    width: number,
    height: number,
    aboveWidth: number,
    leftHeight: number,
    skip: number,
  ): Av1DecodedFrame {
    const inter = header.inter
    const motion = this.#motion
    const min = Math.min(width, height)
    const max = Math.max(width, height)
    if (!inter || !motion || min < 8 || row & 1 || column & 1)
      throw unsupportedOperation('Unsupported AV1 motion prediction context')
    const x = column >> 1,
      y = row >> 1,
      w = width >> 3,
      h = height >> 3
    const above = infoAt(motion, x, y - 1)
    const left = infoAt(motion, x - 1, y)
    if (inter.referenceSelect) {
      // All previously decoded blocks have at most one reference. In this
      // case comp_mode uses only the backward-reference parity contexts.
      const context = x === 0 && y === 0 ? 1 : Number((above & 7) >= 5) ^ Number((left & 7) >= 5)
      if (symbol(symbols, this.#compound[context]))
        throw unsupportedOperation('AV1 compound motion prediction is not supported')
    }
    const ref = this.#readReference(symbols, above & 7, left & 7)
    const slot = inter.refFrameIdx[ref - 1]
    const reference = slot === undefined ? undefined : references[slot]
    if (!reference) throw invalidInput('Missing AV1 motion reference')

    const search = this.search
    search.find(header, inter, sequence.orderHintBits, motion, references, x, y, w, h, ref)
    const isNew = symbol(symbols, this.#newMv[search.newContext]) === 0
    const global = !isNew && symbol(symbols, this.#zeroMv[search.zeroContext]) === 0
    const near = !isNew && !global && symbol(symbols, this.#refMv[search.refContext]) === 1
    search.read(symbols, inter, isNew, global, near)
    const group = Math.log2(min) - 2
    if (
      sequence.enableInterintraCompound &&
      max <= 32 &&
      max <= min * 2 &&
      symbol(symbols, this.#interIntra[group - 1])
    )
      throw unsupportedOperation('AV1 inter-intra blending is not supported')
    this.warp = undefined
    this.overlap = undefined
    let localWarp = false
    if (inter.isMotionModeSwitchable) {
      let overlap = false
      for (let i = 0; i < w + h; i++) {
        const neighbor =
          (i < w ? infoAt(motion, x + i, y - 1) : infoAt(motion, x - 1, y + i - w)) & 7
        if (neighbor !== 0) {
          overlap = true
          break
        }
      }
      if (overlap) {
        const index =
          max === min * 4
            ? 16 + group * 2 + Number(width > height)
            : group * 3 + (width === height ? 0 : width < height ? 1 : 2)
        const warp =
          inter.allowWarpedMotion &&
          !inter.forceIntegerMv &&
          this.#warp.collect(motion, x, y, w, h, ref, search.x, search.y, aboveWidth, leftHeight)
        const mode = symbol(symbols, warp ? this.#motionMode[index] : this.#obmc[index])
        if (mode === 1) this.overlap = motion
        localWarp = mode === 2
        if (localWarp && this.#warp.estimate()) this.warp = this.#warp
      }
    }
    if (inter.interpolationFilter === 4) {
      this.filterY = global || localWarp ? 0 : this.#readFilter(symbols, ref, above, left, 0)
      this.filterX =
        !global && !localWarp && sequence.enableDualFilter
          ? this.#readFilter(symbols, ref, above, left, 1)
          : this.filterY
    } else {
      this.filterX = this.filterY = inter.interpolationFilter
    }
    const info =
      ref |
      (Number(isNew) << 3) |
      (Math.log2(w) << 4) |
      (Math.log2(h) << 7) |
      (this.filterY << 10) |
      (this.filterX << 12) |
      (Number(!global) << 14) |
      (skip << 15)
    for (let r = y; r < y + h; r++) {
      const start = r * motion.stride + x
      const end = start + Math.min(motion.stride - x, w)
      motion.cells.fill(info, start, end)
      motion.x.fill(search.x, start, end)
      motion.y.fill(search.y, start, end)
    }
    return reference.decoded
  }

  read(
    symbols: Av1SymbolDecoder,
    above: number | undefined,
    left: number | undefined,
    width: number,
    height: number,
  ): number {
    const context =
      above === undefined || left === undefined
        ? 2 * (above ?? left ?? 0)
        : above && left
          ? 3
          : above | left
    const isInter = this.#isInter[context]
    if (!isInter) throw invalidInput('AV1 inter context is invalid')
    if (symbols.readSymbol(isInter) === 1) return -1
    const mode = this.#yMode[Math.min(3, Math.log2(Math.min(width, height)) - 2)]
    if (!mode) throw invalidInput('AV1 inter block size group is invalid')
    return symbols.readSymbol(mode)
  }
}

// Frame-end CDFs can be shared by many reference slots. Reset adaptation
// counts when loading and never mutate an earlier frame's tables.
export interface Av1AnimationContext {
  readonly dense: readonly Uint16Array[]
  readonly sparse: readonly (Uint16Array | undefined)[][]
  readonly filters: Map<number, Uint16Array>
}

const loadCdf = (from: Uint16Array, to: Uint16Array = new Uint16Array(from.length)) => {
  to.set(from)
  to[to.length - 1] = 0
  return to
}

export const loadAnimationCdfs = (from: Av1AnimationContext, to: Av1AnimationContext) => {
  from.dense.forEach((cdf, i) => {
    const target = to.dense[i]
    if (!target || target.length !== cdf.length)
      throw invalidInput('Invalid AV1 primary reference entropy state')
    loadCdf(cdf, target)
  })
  from.sparse.forEach((table, i) => {
    const target = to.sparse[i]
    if (!target) throw invalidInput('Missing AV1 primary reference entropy state')
    table.forEach((cdf, key) => {
      if (cdf) target[key] = loadCdf(cdf)
    })
  })
  for (const [key, cdf] of from.filters) to.filters.set(key, loadCdf(cdf))
}

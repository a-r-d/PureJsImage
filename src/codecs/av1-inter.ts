import { invalidInput, unsupportedOperation } from '../errors.ts'
import type { Av1SequenceHeader } from './av1.ts'
import type { Av1FrameHeader } from './av1-frame.ts'
import type { Av1AnimationReference, Av1DecodedFrame } from './av1-intra.ts'
import type { Av1SymbolDecoder } from './av1-symbol.ts'

// AV1 section 10 default probabilities. Inter frames use size groups instead
// of the neighbor-mode contexts used by key frames.
const modeDefaults = [
  [22801, 23489, 24293, 24756, 25601, 26123, 26606, 27418, 27945, 29228, 29685, 30349, 32768, 0],
  [18673, 19845, 22631, 23318, 23950, 24649, 25527, 27364, 28152, 29701, 29984, 30852, 32768, 0],
  [19770, 20979, 23396, 23939, 24241, 24654, 25136, 27073, 27830, 29360, 29730, 30659, 32768, 0],
  [20155, 21301, 22838, 23178, 23261, 23533, 23703, 24804, 25352, 26575, 27016, 28049, 32768, 0],
]
const binary = (p: number) => Uint16Array.of(p, 32768, 0)

// Section 7.9. Without scaling or non-zero motion, projecting an 8x8
// cell never changes its position. We only need its reference index to
// distinguish a valid zero vector from an absent temporal candidate.
export interface Av1MotionField {
  readonly cells: Uint8Array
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
  return { hints, stride, cells: new Uint8Array(stride * Math.ceil(header.frameHeight / 8)) }
}

const relativeDist = (a: number, b: number, bits: number) => {
  const sign = 1 << (bits - 1)
  return ((a - b) & (sign - 1)) - ((a - b) & sign)
}

const zeroMvContext = (
  header: Av1FrameHeader,
  bits: number,
  references: readonly (Av1AnimationReference | undefined)[],
  motion: Av1MotionField,
  cell: number,
) => {
  const inter = header.inter
  if (!inter?.useRefFrameMvs) return 0
  // A projected zero vector overrides the default context of 1. LAST
  // is excluded for overlays, and at most two future sources are used
  // before LAST2 drops out of the projection list.
  let remaining = 2
  for (const ref of [0, 4, 5, 6, 1]) {
    const slot = inter.refFrameIdx[ref]
    const source = slot === undefined ? undefined : references[slot]
    const prior = source?.motion
    if (!source || !prior) continue
    if (ref === 0 && prior.hints[6] === motion.hints[3]) continue
    const dist = relativeDist(source.header.orderHint, header.orderHint, bits)
    if (ref >= 4) {
      if (dist <= 0) continue
      remaining--
    }
    const saved = prior.cells[cell] ?? 0
    const hint = prior.hints[saved - 1]
    if (hint !== undefined && Math.abs(dist) <= 31) {
      const offset = relativeDist(source.header.orderHint, hint, bits)
      if (offset > 0 && offset <= 31) return 0
    }
    if (!remaining) break
  }
  return 1
}

// Sections 7.10 and 8.3. All supported candidate vectors are (0, 0).
// They collapse to a single stack entry, so only the presence of a
// matching reference in each search direction matters for mode selection.
const refAt = (motion: Av1MotionField, x: number, y: number) => {
  if (x < 0 || x >= motion.stride || y < 0) return 0
  return motion.cells[y * motion.stride + x] ?? 0
}
const matches = (
  motion: Av1MotionField,
  x: number,
  y: number,
  across: boolean,
  length: number,
  ref: number,
) => {
  // Search at most 64 pixels. At widths >=64 AV1 samples every
  // 16 pixels. Otherwise each supported inter block spans >=8 pixels.
  const step = length >= 8 ? 2 : 1
  for (let i = 0; i < Math.min(length, 8); i += step) {
    if (refAt(motion, across ? x + i : x, across ? y : y + i) === ref) return true
  }
  return false
}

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

  readonly #isInter = [806, 16662, 20186, 26538].map(binary)
  readonly #yMode = modeDefaults.map((row) => new Uint16Array(row))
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
      ...this.#isInter,
      ...this.#yMode,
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

  predict(
    symbols: Av1SymbolDecoder,
    sequence: Av1SequenceHeader,
    header: Av1FrameHeader,
    references: readonly (Av1AnimationReference | undefined)[],
    row: number,
    column: number,
    width: number,
    height: number,
  ): Av1DecodedFrame {
    const inter = header.inter
    const motion = this.#motion
    const min = Math.min(width, height)
    const max = Math.max(width, height)
    if (
      !inter ||
      !motion ||
      min < 8 ||
      row & 1 ||
      column & 1 ||
      header.loopFilterLevels.some(Boolean)
    )
      throw unsupportedOperation('Unsupported AV1 motion prediction context')
    const x = column >> 1,
      y = row >> 1,
      w = width >> 3,
      h = height >> 3
    const ref = this.#readReference(symbols, refAt(motion, x, y - 1), refAt(motion, x - 1, y))
    const slot = inter.refFrameIdx[ref - 1]
    const reference = slot === undefined ? undefined : references[slot]
    if (!reference) throw invalidInput('Missing AV1 motion reference')

    const above =
      matches(motion, x, y - 1, true, w, ref) || (max <= 64 && refAt(motion, x + w, y - 1) === ref)
    const left = matches(motion, x - 1, y, false, h, ref)
    const close = Number(above) + Number(left)
    const total =
      Number(
        above ||
          refAt(motion, x - 1, y - 1) === ref ||
          matches(motion, x, y - 2, true, w, ref) ||
          matches(motion, x, y - 3, true, w, ref),
      ) +
      Number(
        left ||
          matches(motion, x - 2, y, false, h, ref) ||
          matches(motion, x - 3, y, false, h, ref),
      )
    const newContext = close === 0 ? Math.min(total, 1) : close === 1 ? 3 : 5
    if (!symbol(symbols, this.#newMv[newContext]))
      throw unsupportedOperation('New AV1 motion vectors are not supported')
    const ctx = zeroMvContext(
      header,
      sequence.orderHintBits,
      references,
      motion,
      y * motion.stride + x,
    )
    const global = symbol(symbols, this.#zeroMv[ctx]) === 0
    // NEARESTMV and NEARMV select the same zero vector, including the
    // identity global-motion fallback for an empty stack.
    if (!global) symbol(symbols, this.#refMv[close === 0 ? total : close === 1 ? 2 + total : 5])
    const group = Math.log2(min) - 2
    if (
      sequence.enableInterintraCompound &&
      max <= 32 &&
      max <= min * 2 &&
      symbol(symbols, this.#interIntra[group - 1])
    )
      throw unsupportedOperation('AV1 inter-intra blending is not supported')
    if (inter.isMotionModeSwitchable) {
      let overlap = false,
        same = false
      for (let i = 0; i < w + h; i++) {
        const neighbor = i < w ? refAt(motion, x + i, y - 1) : refAt(motion, x - 1, y + i - w)
        if (neighbor !== 0) overlap = true
        if (neighbor === ref) same = true
      }
      if (overlap) {
        const index =
          max === min * 4
            ? 16 + group * 2 + Number(width > height)
            : group * 3 + (width === height ? 0 : width < height ? 1 : 2)
        const warp = inter.allowWarpedMotion && !inter.forceIntegerMv
        if (warp && !same) throw unsupportedOperation('Unsupported AV1 warp sample context')
        if (symbol(symbols, warp ? this.#motionMode[index] : this.#obmc[index]))
          throw unsupportedOperation('AV1 overlapped and warped motion are not supported')
      }
    }
    if (!global && inter.interpolationFilter === 4)
      throw unsupportedOperation('AV1 switchable interpolation is not supported')
    for (let r = y; r < y + h; r++) {
      const start = r * motion.stride
      motion.cells.fill(ref, start + x, start + Math.min(motion.stride, x + w))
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

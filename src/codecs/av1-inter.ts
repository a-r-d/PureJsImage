import { invalidInput, unsupportedOperation } from '../errors.ts'
import { type Av1SequenceHeader, av1RelativeDist } from './av1.ts'
import type { Av1FrameHeader } from './av1-frame.ts'
import type { Av1AnimationReference, Av1DecodedFrame } from './av1-intra.ts'
import { Av1MotionSearch } from './av1-motion.ts'
import { av1MotionAt, storeAv1SmallMotion } from './av1-motion-detail.ts'
import type { Av1SymbolDecoder } from './av1-symbol.ts'
import { Av1WarpEstimator } from './av1-warp.ts'
import { fillAv1Wedge, wedgeIndexDefaults } from './av1-wedge.ts'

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
// Active compound blocks need one extra flag byte and two vector
// components. Reference frames retain only the selected temporal vector.
const compoundScratchSamples = 128 * 128
// Single-reference blocks can use inter-intra wedge masks up to 32 rows.
const interIntraMaskBytes = 32 * 128
export const av1MotionWorkingBytes = (header: Av1FrameHeader) =>
  header.inter
    ? Math.ceil(header.frameWidth / 8) *
        Math.ceil(header.frameHeight / 8) *
        (av1MotionBytesPerCell + (header.inter.referenceSelect ? 5 : 0)) +
      Math.ceil(header.frameWidth / 64) * Math.ceil(header.frameHeight / 64) * 1152 +
      (header.inter.referenceSelect ? compoundScratchSamples * 5 : interIntraMaskBytes)
    : 0

interface SecondaryMotion {
  readonly cells: Uint8Array
  readonly x: Int16Array
  readonly y: Int16Array
}
export interface Av1MotionField {
  details?: Int16Array[]
  readonly second?: SecondaryMotion
  readonly scaled: boolean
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
  let scaled = false
  const hints = header.inter.refFrameIdx.map((slot) => {
    const source = references[slot]
    if (!source) throw invalidInput('Missing AV1 motion reference')
    if (source.decoded.width !== header.frameWidth || source.decoded.height !== header.frameHeight)
      scaled = true
    return source.header.orderHint
  })
  const count = stride * Math.ceil(header.frameHeight / 8)
  return {
    hints,
    stride,
    scaled,
    ...(header.inter.referenceSelect
      ? {
          second: {
            cells: new Uint8Array(count),
            x: new Int16Array(count),
            y: new Int16Array(count),
          },
        }
      : {}),
    cells: new Uint16Array(count),
    x: new Int16Array(count),
    y: new Int16Array(count),
  }
}

// AV1 motion vector storage selects the last eligible past reference.
// Reuse the primary arrays after deblocking and drop the secondary map.
export const retainAv1Motion = (
  motion: Av1MotionField | undefined,
  header: Av1FrameHeader,
  bits: number,
): Av1MotionField | undefined => {
  if (motion?.details) delete motion.details
  if (!motion?.second) return motion
  const { second, ...field } = motion
  let past = 0
  for (let r = 1; r <= 7; r++)
    if (av1RelativeDist(field.hints[r - 1] ?? 0, header.orderHint, bits) < 0) past |= 1 << r
  for (let i = 0; i < field.cells.length; i++) {
    const ref = (second.cells[i] ?? 0) & 7
    if (!(past & (1 << ref))) continue
    const x = second.x[i] ?? 0,
      y = second.y[i] ?? 0
    if (Math.max(Math.abs(x), Math.abs(y)) > 4095) continue
    field.cells[i] = ref
    field.x[i] = x
    field.y[i] = y
  }
  return field
}

const infoAt = (motion: Av1MotionField, x: number, y: number) => {
  if (x < 0 || x >= motion.stride || y < 0) return 0
  const i = y * motion.stride + x
  return (motion.cells[i] ?? 0) | ((motion.second?.cells[i] ?? 0) << 16)
}

const interpolationDefaults = [
  [31935, 32720],
  [5568, 32719],
  [422, 2938],
  [28244, 32608],
  [31206, 31953],
  [4862, 32121],
  [770, 1152],
  [20889, 25637],
  [31910, 32724],
  [4120, 32712],
  [305, 2247],
  [27403, 32636],
  [31022, 32009],
  [2963, 32093],
  [601, 943],
  [14969, 21398],
]

const symbol = (symbols: Av1SymbolDecoder, table: Uint16Array | undefined) => {
  if (!table) throw invalidInput('AV1 motion prediction CDF is missing')
  return symbols.readSymbol(table)
}

// AV1 section 10: single, forward, backward and unidirectional
// reference decisions, each conditioned on the same three vote counts.
const referenceDefaults = [
  [4897, 1555, 4236, 8650, 904, 1444, 4946, 9468, 1503, 2235, 1423, 5284, 3865, 3128],
  [
    16973, 16751, 19647, 24773, 11014, 15087, 19891, 22441, 15160, 17182, 15175, 23152, 14173,
    15270,
  ],
  [
    29744, 30279, 31194, 31895, 26875, 30304, 30731, 31059, 27544, 30606, 30489, 31774, 25120,
    26710,
  ],
]
const compoundModeDefaults = [
  [7760, 13823, 15808, 17641, 19156, 20666, 26891],
  [10730, 19452, 21145, 22749, 24039, 25131, 28724],
  [10664, 20221, 21588, 22906, 24295, 25387, 28436],
  [13298, 16984, 20471, 24182, 25067, 25736, 26422],
  [18904, 23325, 25242, 27432, 27898, 28258, 30758],
  [10725, 17454, 20124, 22820, 24195, 25168, 26046],
  [17125, 24273, 25814, 27492, 28214, 28704, 30592],
  [13046, 23214, 24505, 25942, 27435, 28442, 29330],
]
const compoundContexts = Uint8Array.of(0, 1, 1, 1, 1, 1, 2, 3, 4, 4, 4, 4, 5, 6, 7)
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

// The high byte of a neighbor carries the second reference, skip_mode
// and compound_idx. For single-reference blocks these bits are zero.
const secondRef = (info: number) => (info >> 16) & 7
const backward = (ref: number) => ref >= 5
const sameDirection = (a: number, b: number) => Number(backward(a) === backward(b))

const compoundContext = (above: number, left: number, x: number, y: number) => {
  const a = above & 7,
    b = left & 7
  if (x && y) {
    if (secondRef(above) && secondRef(left)) return 4
    if (secondRef(above)) return 2 + Number(!b || backward(b))
    if (secondRef(left)) return 2 + Number(!a || backward(a))
    return 1 - sameDirection(a, b)
  }
  if (!x && !y) return 1
  return secondRef(above | left) ? 3 : Number(backward(a | b))
}

const referenceTypeContext = (above: number, left: number, x: number, y: number) => {
  const a = above & 7,
    b = left & 7,
    c = secondRef(above),
    d = secondRef(left)
  const uniA = sameDirection(a, c),
    uniB = sameDirection(b, d)
  if (!a || !b) {
    if (!c && !d) return 2
    const uni = c ? uniA : uniB
    return x && y ? 1 + 2 * uni : 4 * uni
  }
  const same = sameDirection(a, b)
  if (!c && !d) return 1 + 2 * same
  if (!c || !d) return (c ? uniA : uniB) ? 3 + same : 1
  if (uniA && uniB) return 3 + Number((a === 5) === (b === 5))
  return uniA || uniB ? 2 : 0
}

// AV1 7.11.3.15 quantizes the distance ratio to one of four
// complementary weight pairs. The smaller distance gets more weight.
const distanceWeight = (a: number, b: number) => {
  const small = Math.min(a, b, 31)
  const twiceLarge = 2 * Math.min(Math.max(a, b), 31)
  const low =
    small * 3 > twiceLarge ? 7 : small * 5 > twiceLarge ? 5 : small * 7 > twiceLarge ? 4 : 3
  return Math.min(a, 31) < Math.min(b, 31) ? 16 - low : low
}

const compoundIndexVote = (info: number) =>
  secondRef(info) ? (info >> 20) & 1 : Number((info & 7) === 7)
const groupVote = (info: number) => (secondRef(info) ? (info >> 21) & 1 : (info & 7) === 7 ? 3 : 0)

export class Av1InterModes {
  readonly motion: Av1MotionField | undefined
  constructor(motion: Av1MotionField | undefined) {
    this.motion = motion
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
  readonly #skipMode = [32621, 20708, 8127].map(binary)
  readonly #compound = [26828, 24035, 12031, 10640, 2901].map(binary)
  readonly #reference = referenceDefaults.map((row) => row.map(binary))
  readonly #referenceType = [1198, 2070, 9166, 7499, 22475].map(binary)
  readonly #compoundMode = compoundModeDefaults.map((row) => Uint16Array.of(...row, 32768, 0))
  readonly #group = [26607, 22891, 18840, 24594, 19934, 22674].map(binary)
  readonly #index = [18244, 12865, 7053, 13259, 9334, 4644].map(binary)
  readonly #compoundType = [23431, 13171, 11470, 9770, 9100, 8233, 6172, 11820, 7701].map(binary)
  readonly #wedgeIndex = wedgeIndexDefaults.map((row) => new Uint16Array(row))
  #mask: Uint8Array | undefined
  mask: Uint8Array | undefined
  differenceSign = -1
  secondReference: Av1DecodedFrame | undefined
  scratch: Int32Array | undefined
  weight = 8
  readonly #newMv = [24035, 16630, 15339, 8386, 12222, 4676].map(binary)
  readonly #zeroMv = [2175, 1054].map(binary)
  readonly #refMv = [23974, 24188, 17848, 28622, 24312, 19923].map(binary)
  readonly #interIntra = [26887, 27597, 30237].map(binary)
  readonly #interIntraMode = [
    Uint16Array.of(1875, 11082, 27332, 32768, 0),
    Uint16Array.of(2473, 9996, 26388, 32768, 0),
    Uint16Array.of(4238, 11537, 25926, 32768, 0),
  ]
  readonly #interIntraWedge = [20036, 24957, 26704, 27530, 29564, 29444, 26872].map(binary)
  interIntraMode = -1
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
      ...this.#skipMode,
      ...this.#referenceType,
      ...this.#compoundMode,
      ...this.#compoundType,
      ...this.#wedgeIndex,
      ...this.#group,
      ...this.#index,
      ...this.#compound,
      ...this.#reference.flat(),
      ...this.#newMv,
      ...this.#zeroMv,
      ...this.#refMv,
      ...this.#interIntra,
      ...this.#interIntraMode,
      ...this.#interIntraWedge,
      ...this.#obmc,
      ...this.#motionMode,
    ]
  }

  readSkipMode(symbols: Av1SymbolDecoder, row: number, column: number) {
    if (!this.motion?.second) throw invalidInput('AV1 compound skip requires two references')
    const x = column >> 1,
      y = row >> 1
    const above = infoAt(this.motion, x, y - 1)
    const left = infoAt(this.motion, x - 1, y)
    const context = ((above >> 19) & 1) + ((left >> 19) & 1)
    return symbol(symbols, this.#skipMode[context]) === 1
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
    const vote =
      referenceVote(above & 7, start, split, end) +
      referenceVote(left & 7, start, split, end) +
      referenceVote(secondRef(above), start, split, end) +
      referenceVote(secondRef(left), start, split, end)
    return symbol(symbols, this.#reference[1 + Math.sign(vote)]?.[bit])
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

  #readPair(symbols: Av1SymbolDecoder, above: number, left: number, x: number, y: number) {
    const type = symbol(symbols, this.#referenceType[referenceTypeContext(above, left, x, y)])
    if (type === 0) {
      if (this.#referenceBit(symbols, above, left, 11, 1, 4, 7)) return 5 | (7 << 3)
      const second = this.#referenceBit(symbols, above, left, 12, 2, 2, 4)
        ? 3 + this.#referenceBit(symbols, above, left, 13, 3, 3, 4)
        : 2
      return 1 | (second << 3)
    }
    const first = this.#referenceBit(symbols, above, left, 6, 1, 2, 4)
      ? 3 + this.#referenceBit(symbols, above, left, 8, 3, 3, 4)
      : 1 + this.#referenceBit(symbols, above, left, 7, 1, 1, 2)
    const second = this.#referenceBit(symbols, above, left, 9, 5, 6, 7)
      ? 7
      : 5 + this.#referenceBit(symbols, above, left, 10, 5, 5, 6)
    return first | (second << 3)
  }

  #readFilter(symbols: Av1SymbolDecoder, ref: number, above: number, left: number, dir: number) {
    const shift = 10 + dir * 2
    const a = (above & 7) === ref || secondRef(above) === ref ? (above >> shift) & 3 : 3
    const b = (left & 7) === ref || secondRef(left) === ref ? (left >> shift) & 3 : 3
    const context = a === b || b === 3 ? a : a === 3 ? b : 3
    return symbol(symbols, this.#interpolation[8 * dir + (this.secondReference ? 4 : 0) + context])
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
    skipMode: boolean,
  ): Av1DecodedFrame {
    const inter = header.inter
    const motion = this.motion
    const min = Math.min(width, height)
    const max = Math.max(width, height)
    if (!inter || !motion) throw unsupportedOperation('Unsupported AV1 motion prediction context')
    const x = column >> 1,
      y = row >> 1,
      w = width >> 3,
      h = height >> 3
    const above = av1MotionAt(motion, column, row - 1)
    const left = av1MotionAt(motion, column - 1, row)
    let pair: number
    if (skipMode) {
      if (!inter.skipModeFrames) throw invalidInput('Missing AV1 skip mode references')
      pair = inter.skipModeFrames[0] | (inter.skipModeFrames[1] << 3)
    } else if (
      min >= 8 &&
      inter.referenceSelect &&
      symbol(symbols, this.#compound[compoundContext(above, left, x, y)])
    ) {
      pair = this.#readPair(symbols, above, left, x, y)
    } else pair = this.#readReference(symbols, above, left)
    const ref = pair & 7,
      second = pair >> 3
    const slot = inter.refFrameIdx[ref - 1]
    const reference = slot === undefined ? undefined : references[slot]
    if (!reference) throw invalidInput('Missing AV1 motion reference')
    this.secondReference = undefined
    if (second) {
      if (motion.scaled) throw unsupportedOperation('Scaled AV1 compound motion is not supported')
      const otherSlot = inter.refFrameIdx[second - 1]
      const other = otherSlot === undefined ? undefined : references[otherSlot]
      if (!motion.second || !other) throw invalidInput('Missing AV1 compound reference')
      this.secondReference = other.decoded
      this.scratch ??= new Int32Array(compoundScratchSamples)
    }

    const search = this.search
    search.find(
      header,
      inter,
      sequence.orderHintBits,
      motion,
      references,
      column,
      row,
      width >> 2,
      height >> 2,
      ref,
      second,
    )
    let isNew: boolean, global: boolean
    if (second) {
      const ctx =
        compoundContexts[(search.refContext >> 1) * 5 + Math.min(search.newContext, 4)] ?? 0
      const mode = skipMode ? 0 : symbol(symbols, this.#compoundMode[ctx])
      global = mode === 6
      isNew = mode >= 2 && !global
      search.readCompound(symbols, inter, mode)
    } else {
      isNew = symbol(symbols, this.#newMv[search.newContext]) === 0
      global = !isNew && symbol(symbols, this.#zeroMv[search.zeroContext]) === 0
      const near = !isNew && !global && symbol(symbols, this.#refMv[search.refContext]) === 1
      search.read(symbols, inter, isNew, global, near)
    }
    const group = Math.log2(min) - 2
    this.interIntraMode = -1
    this.mask = undefined
    if (
      !second &&
      min >= 8 &&
      sequence.enableInterintraCompound &&
      max <= 32 &&
      max <= min * 2 &&
      symbol(symbols, this.#interIntra[group - 1])
    ) {
      this.interIntraMode = symbol(symbols, this.#interIntraMode[group - 1])
      const size = (group - 1) * 3 + (width === height ? 0 : width < height ? 1 : 2)
      if (symbol(symbols, this.#interIntraWedge[size])) {
        this.#mask ??= new Uint8Array(
          inter.referenceSelect ? compoundScratchSamples : interIntraMaskBytes,
        )
        this.mask = this.#mask
        fillAv1Wedge(this.mask, width, height, symbol(symbols, this.#wedgeIndex[size]), 0)
      }
    }
    this.warp = undefined
    this.overlap = undefined
    let localWarp = false
    if (min >= 8 && !second && this.interIntraMode < 0 && inter.isMotionModeSwitchable) {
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
          reference.decoded.width === header.frameWidth &&
          reference.decoded.height === header.frameHeight &&
          !inter.forceIntegerMv &&
          this.#warp.collect(
            motion,
            column,
            row,
            width >> 2,
            height >> 2,
            ref,
            search.x,
            search.y,
            aboveWidth,
            leftHeight,
          )
        const mode = symbol(symbols, warp ? this.#motionMode[index] : this.#obmc[index])
        if (mode === 1) this.overlap = motion
        localWarp = mode === 2
        if (localWarp && this.#warp.estimate()) this.warp = this.#warp
      }
    }
    let index = 1
    this.weight = 8
    this.differenceSign = -1
    if (second && !skipMode) {
      if (
        sequence.enableMaskedCompound &&
        symbol(symbols, this.#group[Math.min(5, groupVote(above) + groupVote(left))])
      ) {
        this.#mask ??= new Uint8Array(compoundScratchSamples)
        this.mask = this.#mask
        const size =
          max === min * 4
            ? 7 + Number(width > height)
            : (group - 1) * 3 + (width === height ? 0 : width < height ? 1 : 2)
        if (max <= 32 && symbol(symbols, this.#compoundType[size]) === 0) {
          const wedge = symbol(symbols, this.#wedgeIndex[size])
          fillAv1Wedge(this.mask, width, height, wedge, symbols.readLiteral(1))
        } else this.differenceSign = symbols.readLiteral(1)
      } else if (sequence.enableJointCompound) {
        const dist1 = Math.abs(
          av1RelativeDist(motion.hints[ref - 1] ?? 0, header.orderHint, sequence.orderHintBits),
        )
        const dist2 = Math.abs(
          av1RelativeDist(motion.hints[second - 1] ?? 0, header.orderHint, sequence.orderHintBits),
        )
        const ctx = (dist1 === dist2 ? 3 : 0) + compoundIndexVote(above) + compoundIndexVote(left)
        index = symbol(symbols, this.#index[ctx])
        if (!index) this.weight = distanceWeight(dist1, dist2)
      }
    }
    if (inter.interpolationFilter === 4) {
      this.filterY =
        skipMode || (global && min >= 8) || localWarp
          ? 0
          : this.#readFilter(symbols, ref, above, left, 0)
      this.filterX =
        !skipMode && (!global || min < 8) && !localWarp && sequence.enableDualFilter
          ? this.#readFilter(symbols, ref, above, left, 1)
          : this.filterY
    } else {
      this.filterX = this.filterY = inter.interpolationFilter
    }
    const info =
      ref |
      (Number(isNew) << 3) |
      (Math.log2(width >> 2) << 4) |
      (Math.log2(height >> 2) << 7) |
      (this.filterY << 10) |
      (this.filterX << 12) |
      (Number(!global) << 14) |
      (skip << 15)
    if (min < 8) {
      storeAv1SmallMotion(motion, column, row, width >> 2, height >> 2, info, search.x, search.y)
      return reference.decoded
    }
    for (let r = y; r < y + h; r++) {
      const start = r * motion.stride + x
      const end = start + Math.min(motion.stride - x, w)
      motion.cells.fill(info, start, end)
      motion.x.fill(search.x, start, end)
      motion.y.fill(search.y, start, end)
      if (second && motion.second) {
        motion.second.cells.fill(
          second | (Number(skipMode) << 3) | (index << 4) | (Number(!!this.mask) << 5),
          start,
          end,
        )
        motion.second.x.fill(search.x2, start, end)
        motion.second.y.fill(search.y2, start, end)
      }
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

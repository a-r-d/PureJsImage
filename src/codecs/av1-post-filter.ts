import { invalidInput } from '../errors.ts'
import type { Av1FrameHeader } from './av1-frame.ts'
import type { Av1MotionField } from './av1-inter.ts'
import { av1MotionAt } from './av1-motion-detail.ts'

export interface Av1FilterPlane {
  readonly data: Uint8Array | Uint16Array
  readonly height: number
  readonly rowOffsets?: Int32Array
  readonly storageHeight?: number
  readonly stride: number
  readonly width: number
  readonly yOrigin?: number
}

export interface Av1RestorationPlaneState {
  readonly columns: number
  readonly rows: number
  readonly sgrSets: Uint8Array
  readonly sgrXqd: Int16Array
  readonly types: Uint8Array
  readonly unitSize: number
  readonly wiener: Int8Array
}

export interface Av1PostFilterState {
  verticalDeblockComplete?: boolean
  readonly motion?: Av1MotionField
  readonly bitDepth: 8 | 10 | 12
  readonly cdefColumns: number
  readonly contextMiColumns: number
  readonly contextMiRows: number
  readonly chromaShiftX: number
  readonly chromaShiftY: number
  readonly cdefIndices: Uint16Array
  readonly miColumns: number
  readonly miColumnStart: number
  readonly miRows: number
  readonly miRowStart: number
  readonly restoration: readonly [
    Av1RestorationPlaneState,
    Av1RestorationPlaneState,
    Av1RestorationPlaneState,
  ]
  readonly skips: Uint8Array
  readonly segmentIds: Uint8Array
  readonly transformHeights: readonly [Uint8Array, Uint8Array, Uint8Array]
  readonly transformWidths: readonly [Uint8Array, Uint8Array, Uint8Array]
}

export const cdefDirections = Int8Array.from([
  -1, 1, -2, 2, 0, 1, -1, 2, 0, 1, 0, 2, 0, 1, 1, 2, 1, 1, 2, 2, 1, 0, 2, 1, 1, 0, 2, 0, 1, 0, 2,
  -1,
])
const cdefUvDirections422 = Uint8Array.from([7, 0, 2, 4, 5, 6, 6, 6])
const cdefPrimaryTaps = Uint8Array.from([4, 2, 3, 3])
const cdefSecondaryTaps = Uint8Array.from([2, 1, 2, 1])
const cdefDivisionTable = Uint16Array.from([0, 840, 420, 280, 210, 168, 140, 120, 105])
const sgrParameters = Uint8Array.from([
  2, 12, 1, 4, 2, 15, 1, 6, 2, 18, 1, 8, 2, 21, 1, 9, 2, 24, 1, 10, 2, 29, 1, 11, 2, 36, 1, 12, 2,
  45, 1, 13, 2, 56, 1, 14, 2, 68, 1, 15, 0, 0, 1, 5, 0, 0, 1, 8, 0, 0, 1, 11, 0, 0, 1, 14, 2, 30, 0,
  0, 2, 75, 0, 0,
])

const clip = (minimum: number, maximum: number, value: number): number =>
  Math.max(minimum, Math.min(maximum, value))

// Only for signed 32-bit inputs, including the rounding offset.
const round2 = (value: number, bits: number): number =>
  bits === 0 ? value : (value + (1 << (bits - 1))) >> bits

const floorLog2 = (value: number): number => Math.floor(Math.log2(value))

const boundaryRowOffset = (plane: Av1FilterPlane, y: number): number => {
  if (y < 0 || y >= plane.height) return -1
  if (plane.rowOffsets) return (plane.rowOffsets[y] ?? -1) * plane.stride
  const row = y - (plane.yOrigin ?? 0)
  return row < 0 || row >= (plane.storageHeight ?? plane.height) ? -1 : row * plane.stride
}

const sampleBuffer = (
  source: Uint8Array | Uint16Array,
  length: number,
): Uint8Array | Uint16Array =>
  source instanceof Uint8Array ? new Uint8Array(length) : new Uint16Array(length)

const segmentAt = (state: Av1PostFilterState, row: number, column: number): number => {
  if (state.segmentIds.length === 0) return 0
  const contextRow = row - state.miRowStart
  const contextColumn = column - state.miColumnStart
  if (
    contextRow < 0 ||
    contextRow >= state.contextMiRows ||
    contextColumn < 0 ||
    contextColumn >= state.contextMiColumns
  ) {
    return 0
  }
  return state.segmentIds[contextRow * state.contextMiColumns + contextColumn] ?? 0
}

const segmentLoopFilterLevel = (
  header: Av1FrameHeader,
  levelIndex: number,
  segment: number,
): number => {
  const baseLevel = header.loopFilterLevels[levelIndex] ?? 0
  const segmentDelta =
    header.segmentation.featureEnabled[segment]?.[levelIndex + 1] === true
      ? (header.segmentation.featureData[segment]?.[levelIndex + 1] ?? 0)
      : 0
  const level = clip(0, 63, baseLevel + segmentDelta)
  return header.loopFilterDeltaEnabled
    ? clip(0, 63, level + ((header.loopFilterRefDeltas[0] ?? 0) << (level >> 5)))
    : level
}

export const av1HasLoopFilter = (header: Av1FrameHeader): boolean => {
  // AV1 decode frame wrapup tests both luma base levels before applying
  // any reference, mode or segment deltas.
  if (!header.loopFilterLevels[0] && !header.loopFilterLevels[1]) return false
  // In an inter picture the effective level depends on both the reference
  // and prediction mode. Those are only known after tile reconstruction.
  if (header.inter) return true
  const segments = header.segmentation.enabled ? 8 : 1
  for (let index = 0; index < 4; index += 1) {
    if (index >= 2 && !header.loopFilterLevels[index]) continue
    for (let segment = 0; segment < segments; segment += 1) {
      if (segmentLoopFilterLevel(header, index, segment) !== 0) return true
    }
  }
  return false
}

const segmentLoopFilterLevels = (
  header: Av1FrameHeader,
): readonly [Uint8Array, Uint8Array, Uint8Array, Uint8Array] => {
  const levels: [Uint8Array, Uint8Array, Uint8Array, Uint8Array] = [
    new Uint8Array(8),
    new Uint8Array(8),
    new Uint8Array(8),
    new Uint8Array(8),
  ]
  for (let levelIndex = 0; levelIndex < levels.length; levelIndex += 1) {
    const segmentLevels = levels[levelIndex]
    if (!segmentLevels) continue
    for (let segment = 0; segment < segmentLevels.length; segment += 1) {
      segmentLevels[segment] = segmentLoopFilterLevel(header, levelIndex, segment)
    }
  }
  return levels
}

// AV1 7.14. No segmentation or delta LF is permitted on this inter
// path. One table per direction/plane covers the 8 references and
// two prediction mode types. Intra blocks use reference and mode 0.
const interLoopFilterLevels = (header: Av1FrameHeader): Uint8Array => {
  const levels = new Uint8Array(4 * 16)
  for (let i = 0; i < 4; i++) {
    const base = header.loopFilterLevels[i] ?? 0
    for (let index = 0; index < 16; index++) {
      const ref = index & 7
      const delta =
        (header.loopFilterRefDeltas[ref] ?? 0) +
        (ref ? (header.loopFilterModeDeltas[index >> 3] ?? 0) : 0)
      levels[i * 16 + index] = header.loopFilterDeltaEnabled
        ? clip(0, 63, base + (delta << (base >> 5)))
        : base
    }
  }
  return levels
}

const interEdgeLevel = (
  motion: Av1MotionField,
  levels: Uint8Array,
  levelIndex: number,
  row: number,
  column: number,
  pass: number,
  stepX: number,
  stepY: number,
): number => {
  const info = av1MotionAt(motion, column, row)
  if (info & 0x8000) {
    // A skipped inter block filters at prediction boundaries only.
    const extent = 4 << ((info >> (pass === 0 ? 4 : 7)) & 7)
    const pos = pass === 0 ? column : row
    if ((pos * 4) % extent >= 4 * (pass === 0 ? stepX : stepY)) return 0
  }
  const offset = levelIndex * 16
  const level = levels[offset + (info & 7) + ((info >> 11) & 8)] ?? 0
  if (level !== 0) return level
  // When the current side has level zero, consult the opposite side.
  const prevRow = pass === 0 ? row : row - stepY
  const prevColumn = pass === 0 ? column - stepX : column
  const prev = av1MotionAt(motion, prevColumn, prevRow)
  return levels[offset + (prev & 7) + ((prev >> 11) & 8)] ?? 0
}

const skipAt = (state: Av1PostFilterState, row: number, column: number): number => {
  const contextRow = row - state.miRowStart
  const contextColumn = column - state.miColumnStart
  if (
    contextRow < 0 ||
    contextRow >= state.contextMiRows ||
    contextColumn < 0 ||
    contextColumn >= state.contextMiColumns
  ) {
    return 0
  }
  return state.skips[contextRow * state.contextMiColumns + contextColumn] ?? 0
}

const filter4Clamp = (value: number, depthShift: number): number =>
  clip(-128 << depthShift, (128 << depthShift) - 1, value)

const narrowFilter = (
  data: Uint8Array | Uint16Array,
  center: number,
  step: number,
  p1: number,
  p0: number,
  q0: number,
  q1: number,
  highEdgeVariance: boolean,
  depthShift: number,
): void => {
  const sampleMaximum = (256 << depthShift) - 1
  let filter = highEdgeVariance ? filter4Clamp(p1 - q1, depthShift) : 0
  filter = filter4Clamp(filter + 3 * (q0 - p0), depthShift)
  const filter1 = Math.min(filter + 4, (128 << depthShift) - 1) >> 3
  const filter2 = Math.min(filter + 3, (128 << depthShift) - 1) >> 3
  data[center] = clip(0, sampleMaximum, q0 - filter1)
  data[center - step] = clip(0, sampleMaximum, p0 + filter2)
  if (!highEdgeVariance) {
    const outerFilter = (filter1 + 1) >> 1
    data[center + step] = clip(0, sampleMaximum, q1 - outerFilter)
    data[center - 2 * step] = clip(0, sampleMaximum, p1 + outerFilter)
  }
}

// Flat luma edges use two overlapping box sums. Slide outwards from the
// center, keeping the unfiltered samples in locals for both sides.
const flatLumaFilter = (
  data: Uint8Array | Uint16Array,
  center: number,
  step: number,
  long: boolean,
  threshold: number,
  p3: number,
  p2: number,
  p1: number,
  p0: number,
  q0: number,
  q1: number,
  q2: number,
  q3: number,
): void => {
  const sum = p3 + p2 + p1 + p0 + q0 + q1 + q2 + q3
  if (long) {
    const p4 = data[center - 5 * step] ?? 0
    const p5 = data[center - 6 * step] ?? 0
    const p6 = data[center - 7 * step] ?? 0
    const q4 = data[center + 4 * step] ?? 0
    const q5 = data[center + 5 * step] ?? 0
    const q6 = data[center + 6 * step] ?? 0
    if (
      Math.abs(p6 - p0) <= threshold &&
      Math.abs(q6 - q0) <= threshold &&
      Math.abs(p5 - p0) <= threshold &&
      Math.abs(q5 - q0) <= threshold &&
      Math.abs(p4 - p0) <= threshold &&
      Math.abs(q4 - q0) <= threshold
    ) {
      // A 13-sample box plus a 3-sample box, rounded once.
      const middle = sum + p4 + p5 + q4 + q5 + p0 + q0 + 8
      let left = middle + p6 + p1
      let right = middle + q6 + q1
      data[center - step] = left >> 4
      data[center] = right >> 4
      left += p6 + p2 - q5 - q0
      right += q6 + q2 - p5 - p0
      data[center - 2 * step] = left >> 4
      data[center + step] = right >> 4
      left += p6 + p3 - q4 - p0
      right += q6 + q3 - p4 - q0
      data[center - 3 * step] = left >> 4
      data[center + 2 * step] = right >> 4
      left += p6 + p4 - q3 - p1
      right += q6 + q4 - p3 - q1
      data[center - 4 * step] = left >> 4
      data[center + 3 * step] = right >> 4
      left += p6 + p5 - q2 - p2
      right += q6 + q5 - p2 - q2
      data[center - 5 * step] = left >> 4
      data[center + 4 * step] = right >> 4
      data[center - 6 * step] = (left + 2 * p6 - q1 - p3) >> 4
      data[center + 5 * step] = (right + 2 * q6 - p1 - q3) >> 4
      return
    }
  }
  // A 7-sample box plus the center sample.
  const left = sum + 4 - q3
  const right = sum + 4 - p3
  data[center - step] = (left + p0) >> 3
  data[center] = (right + q0) >> 3
  data[center - 2 * step] = (left + p3 - q2 + p1) >> 3
  data[center + step] = (right + q3 - p2 + q1) >> 3
  data[center - 3 * step] = (left + 2 * p3 - q2 - q1 + p2) >> 3
  data[center + 2 * step] = (right + 2 * q3 - p2 - p1 + q2) >> 3
}

const filterSample = (
  data: Uint8Array | Uint16Array,
  center: number,
  step: number,
  filterSize: number,
  limit: number,
  blockLimit: number,
  threshold: number,
  isLuma: boolean,
  depthShift: number,
): void => {
  const q0 = data[center] ?? 0
  const q1 = data[center + step] ?? 0
  const p0 = data[center - step] ?? 0
  const p1 = data[center - 2 * step] ?? 0
  const leftDifference = Math.abs(p1 - p0)
  const rightDifference = Math.abs(q1 - q0)
  if (
    leftDifference > limit ||
    rightDifference > limit ||
    2 * Math.abs(p0 - q0) + (Math.abs(p1 - q1) >> 1) > blockLimit
  )
    return
  const filterLength = filterSize === 4 ? 4 : !isLuma ? 6 : filterSize === 8 ? 8 : 16
  const flatThreshold = 1 << depthShift
  if (filterLength >= 6) {
    const p2 = data[center - 3 * step] ?? 0
    const q2 = data[center + 2 * step] ?? 0
    if (Math.abs(p2 - p1) > limit || Math.abs(q2 - q1) > limit) return
    const flat =
      leftDifference <= flatThreshold &&
      rightDifference <= flatThreshold &&
      Math.abs(p2 - p0) <= flatThreshold &&
      Math.abs(q2 - q0) <= flatThreshold
    if (flat && !isLuma) {
      // The six-tap chroma filter has four outputs. All six source samples
      // are already loaded for the flatness test.
      const left = 2 * (p1 + p0)
      const right = 2 * (q0 + q1)
      data[center - 2 * step] = (3 * p2 + left + q0 + 4) >> 3
      data[center - step] = (p2 + left + 2 * q0 + q1 + 4) >> 3
      data[center] = (p1 + 2 * p0 + right + q2 + 4) >> 3
      data[center + step] = (p0 + right + 3 * q2 + 4) >> 3
      return
    }
    if (filterLength >= 8) {
      const p3 = data[center - 4 * step] ?? 0
      const q3 = data[center + 3 * step] ?? 0
      if (Math.abs(p3 - p2) > limit || Math.abs(q3 - q2) > limit) return
      if (flat && Math.abs(p3 - p0) <= flatThreshold && Math.abs(q3 - q0) <= flatThreshold) {
        flatLumaFilter(
          data,
          center,
          step,
          filterLength >= 16,
          flatThreshold,
          p3,
          p2,
          p1,
          p0,
          q0,
          q1,
          q2,
          q3,
        )
        return
      }
    }
  }
  narrowFilter(
    data,
    center,
    step,
    p1,
    p0,
    q0,
    q1,
    leftDifference > threshold || rightDifference > threshold,
    depthShift,
  )
}

const filterEdgeRow = (
  plane: Av1FilterPlane,
  planeIndex: number,
  header: Av1FrameHeader,
  state: Av1PostFilterState,
  inputRow: number,
  pass: number,
  filterLevels: readonly Uint8Array[] | undefined,
  interLevels: Uint8Array | undefined,
): void => {
  const shiftX = planeIndex === 0 ? 0 : state.chromaShiftX
  const shiftY = planeIndex === 0 ? 0 : state.chromaShiftY
  const stepX = 1 << shiftX
  const stepY = 1 << shiftY
  const contextWidth = (state.contextMiColumns + stepX - 1) >> shiftX
  const contextHeight = state.contextMiRows >> shiftY
  const extents = (pass === 0 ? state.transformWidths : state.transformHeights)[planeIndex]
  const otherExtents = (pass === 0 ? state.transformHeights : state.transformWidths)[planeIndex]
  if (!extents || !otherExtents) return
  const levelIndex = planeIndex === 0 ? pass : planeIndex + 1
  const sharpnessShift = header.loopFilterSharpness > 4 ? 2 : header.loopFilterSharpness > 0 ? 1 : 0
  const depthShift = state.bitDepth - 8
  const motion = state.motion
  const step = pass === 0 ? 1 : plane.stride
  const alongEdge = pass === 0 ? plane.stride : 1
  const lumaY = inputRow * 4
  if (lumaY >= header.frameHeight || (pass === 1 && lumaY === 0)) return
  const row = inputRow | shiftY
  const contextRow = (row - state.miRowStart) >> shiftY
  if (contextRow < 0 || contextRow >= contextHeight) return
  const rowOffset = contextRow * contextWidth
  const y = lumaY >> shiftY
  for (let inputColumn = 0; inputColumn < state.miColumns; inputColumn += stepX) {
    const lumaX = inputColumn * 4
    if (lumaX >= header.frameWidth || (pass === 0 && lumaX === 0)) continue
    const column = inputColumn | shiftX
    const contextColumn = (column - state.miColumnStart) >> shiftX
    if (contextColumn < 0 || contextColumn >= contextWidth) continue
    const idx = rowOffset + contextColumn
    const x = lumaX >> shiftX
    // Most 4x4 positions are inside a larger transform. Read the previous
    // transform and segment only after finding an edge in this direction.
    const current = extents[idx] ?? 0
    if (!current || ((pass === 0 ? x : y) & (current - 1)) !== 0) continue
    if (!otherExtents[idx]) continue
    const level =
      motion && interLevels
        ? interEdgeLevel(motion, interLevels, levelIndex, row, column, pass, stepX, stepY)
        : (filterLevels?.[levelIndex]?.[segmentAt(state, row, column)] ?? 0)
    if (level === 0) continue
    const limit =
      header.loopFilterSharpness > 0
        ? clip(1, 9 - header.loopFilterSharpness, level >> sharpnessShift)
        : Math.max(1, level >> sharpnessShift)
    const blockLimit = 2 * (level + 2) + limit
    const threshold = level >> 4
    const previous =
      pass === 0
        ? contextColumn > 0
          ? (extents[idx - 1] ?? 0)
          : 0
        : contextRow > 0
          ? (extents[idx - contextWidth] ?? 0)
          : 0
    const baseFilterSize = Math.min(previous, current)
    const filterSize = Math.min(planeIndex === 0 ? 16 : 8, baseFilterSize)
    const start = y * plane.stride + x
    for (let index = 0; index < 4; index += 1) {
      filterSample(
        plane.data,
        start + alongEdge * index,
        step,
        filterSize,
        limit << depthShift,
        blockLimit << depthShift,
        threshold << depthShift,
        planeIndex === 0,
        depthShift,
      )
    }
  }
}

export const applyAv1LoopFilter = (
  planes: readonly [Av1FilterPlane, Av1FilterPlane, Av1FilterPlane],
  header: Av1FrameHeader,
  state: Av1PostFilterState,
  firstMiRow = 0,
): void => {
  if (!av1HasLoopFilter(header)) return
  const motion = state.motion
  const filterLevels = motion ? undefined : segmentLoopFilterLevels(header)
  const interLevels = motion ? interLoopFilterLevels(header) : undefined
  for (let planeIndex = 0; planeIndex < 3; planeIndex += 1) {
    if (planeIndex > 0 && (header.loopFilterLevels[planeIndex + 1] ?? 0) === 0) continue
    const plane = planes[planeIndex]
    if (!plane) continue
    for (let pass = state.verticalDeblockComplete ? 1 : 0; pass < 2; pass += 1) {
      const rowStep = planeIndex === 0 ? 1 : 1 << state.chromaShiftY
      for (let row = firstMiRow; row < state.miRows; row += rowStep) {
        filterEdgeRow(plane, planeIndex, header, state, row, pass, filterLevels, interLevels)
      }
    }
  }
}

export const cdefDirection = (
  plane: Av1FilterPlane,
  x: number,
  y: number,
  partial: Int32Array,
  costs: Float64Array,
  depthShift: number,
): readonly [number, number] => {
  partial.fill(0)
  costs.fill(0)
  const sourceY = y - (plane.yOrigin ?? 0)
  for (let row = 0; row < 8; row += 1) {
    for (let column = 0; column < 8; column += 1) {
      const value =
        ((plane.data[(sourceY + row) * plane.stride + x + column] ?? 0) >> depthShift) - 128
      partial[row + column] = (partial[row + column] ?? 0) + value
      partial[15 + row + (column >> 1)] = (partial[15 + row + (column >> 1)] ?? 0) + value
      partial[30 + row] = (partial[30 + row] ?? 0) + value
      partial[45 + 3 + row - (column >> 1)] = (partial[45 + 3 + row - (column >> 1)] ?? 0) + value
      partial[60 + 7 + row - column] = (partial[60 + 7 + row - column] ?? 0) + value
      partial[75 + 3 - (row >> 1) + column] = (partial[75 + 3 - (row >> 1) + column] ?? 0) + value
      partial[90 + column] = (partial[90 + column] ?? 0) + value
      partial[105 + (row >> 1) + column] = (partial[105 + (row >> 1) + column] ?? 0) + value
    }
  }
  for (let index = 0; index < 8; index += 1) {
    const horizontal = partial[30 + index] ?? 0
    const vertical = partial[90 + index] ?? 0
    costs[2] = (costs[2] ?? 0) + horizontal * horizontal
    costs[6] = (costs[6] ?? 0) + vertical * vertical
  }
  costs[2] = (costs[2] ?? 0) * (cdefDivisionTable[8] ?? 0)
  costs[6] = (costs[6] ?? 0) * (cdefDivisionTable[8] ?? 0)
  for (let index = 0; index < 7; index += 1) {
    const divisor = cdefDivisionTable[index + 1] ?? 0
    for (const direction of [0, 4] as const) {
      const offset = direction * 15
      const first = partial[offset + index] ?? 0
      const second = partial[offset + 14 - index] ?? 0
      costs[direction] = (costs[direction] ?? 0) + (first * first + second * second) * divisor
    }
  }
  for (const direction of [0, 4] as const) {
    const center = partial[direction * 15 + 7] ?? 0
    costs[direction] = (costs[direction] ?? 0) + center * center * (cdefDivisionTable[8] ?? 0)
  }
  for (let direction = 1; direction < 8; direction += 2) {
    const offset = direction * 15
    for (let index = 0; index <= 4; index += 1) {
      const value = partial[offset + 3 + index] ?? 0
      costs[direction] = (costs[direction] ?? 0) + value * value
    }
    costs[direction] = (costs[direction] ?? 0) * (cdefDivisionTable[8] ?? 0)
    for (let index = 0; index < 3; index += 1) {
      const first = partial[offset + index] ?? 0
      const second = partial[offset + 10 - index] ?? 0
      costs[direction] =
        (costs[direction] ?? 0) +
        (first * first + second * second) * (cdefDivisionTable[2 * index + 2] ?? 0)
    }
  }
  let bestCost = 0
  let direction = 0
  for (let index = 0; index < 8; index += 1) {
    if ((costs[index] ?? 0) > bestCost) {
      bestCost = costs[index] ?? 0
      direction = index
    }
  }
  return [direction, Math.floor((bestCost - (costs[(direction + 4) & 7] ?? 0)) / 1024)]
}

const constrainCdef = (
  difference: number,
  threshold: number,
  dampingAdjustment: number,
): number => {
  const magnitude = Math.abs(difference)
  const constrained = clip(0, magnitude, threshold - (magnitude >> dampingAdjustment))
  return difference < 0 ? -constrained : constrained
}

// An 8-bit sample difference is in [-255, 255]. Each 4-bit strength
// gets a row of signed corrections indexed by that difference plus 255.
const cdefTableBytes = 16 * 512
const cdefDifferences = (damping: number): Int8Array => {
  const values = new Int8Array(cdefTableBytes)
  for (let strength = 1; strength < 16; strength++) {
    const shift = Math.max(0, damping - floorLog2(strength))
    const center = strength * 512 + 255
    // The correction vanishes when the shifted magnitude reaches strength.
    for (let difference = 1; difference < strength << shift; difference++) {
      const correction = constrainCdef(difference, strength, shift)
      values[center + difference] = correction
      values[center - difference] = -correction
    }
  }
  return values
}

type CdefHeader = Pick<
  Av1FrameHeader,
  | 'frameHeight'
  | 'cdefDamping'
  | 'cdefYPrimaryStrengths'
  | 'cdefYSecondaryStrengths'
  | 'cdefUvPrimaryStrengths'
  | 'cdefUvSecondaryStrengths'
>

const hasLumaCdef = (header: CdefHeader): boolean =>
  header.cdefYPrimaryStrengths.some(Boolean) || header.cdefYSecondaryStrengths.some(Boolean)

const hasChromaCdef = (header: CdefHeader): boolean =>
  header.cdefUvPrimaryStrengths.some(Boolean) || header.cdefUvSecondaryStrengths.some(Boolean)

export const av1HasCdef = (header: CdefHeader): boolean =>
  hasLumaCdef(header) || hasChromaCdef(header)

export const estimateCdefWorkingBytes = (
  header: Av1FrameHeader,
  yStride: number,
  chromaStride: number,
  chromaShiftY: number,
  sampleBytes: number,
): number => {
  const table = sampleBytes === 1 ? cdefTableBytes : 0
  const luma = hasLumaCdef(header) ? 2 * yStride * 8 * sampleBytes + table : 0
  const chroma = hasChromaCdef(header)
    ? 4 * chromaStride * (8 >> chromaShiftY) * sampleBytes + table
    : 0
  return luma + chroma
}

const createCdefTaps = (damping: number, bitDepth: number, luma: boolean, chroma: boolean) => ({
  yDifferences: luma && bitDepth === 8 ? cdefDifferences(damping) : undefined,
  uvDifferences: chroma && bitDepth === 8 ? cdefDifferences(damping - 1) : undefined,
  directionOffsets: new Uint8Array(6),
  sampleOffsets: new Int32Array(6),
  weights: new Uint8Array(6),
  strengths: new Uint16Array(6),
  shifts: new Uint8Array(6),
})

// Each output band starts as a copy of its source. With a constant block
// and two-sample halo, every primary and secondary difference is zero.
const constantCdefWindow = (
  plane: Av1FilterPlane,
  x: number,
  y: number,
  width: number,
  height: number,
): boolean => {
  const start = (y - (plane.yOrigin ?? 0)) * plane.stride + x
  const sample = plane.data[start]
  for (let row = 0; row < height; row += 1) {
    const offset = start + row * plane.stride
    for (let column = 0; column < width; column += 1) {
      if (plane.data[offset + column] !== sample) return false
    }
  }
  return true
}

const filterInteriorCdef8 = (
  source: Av1FilterPlane,
  target: Av1FilterPlane,
  x0: number,
  y0: number,
  width: number,
  height: number,
  taps: ReturnType<typeof createCdefTaps>,
  count: number,
  differences: Int8Array,
): void => {
  const { sampleOffsets, strengths, weights } = taps
  const sourceOriginY = source.yOrigin ?? 0
  const targetOriginY = target.yOrigin ?? 0
  for (let row = 0; row < height; row += 1) {
    const position = (y0 + row - sourceOriginY) * source.stride + x0
    const output = (y0 + row - targetOriginY) * target.stride + x0
    for (let x = 0; x < width; x += 1) {
      const p = position + x
      const center = source.data[p] ?? 0
      let sum = 0
      let minimum = center
      let maximum = center
      for (let tap = 0; tap < count; tap += 1) {
        const offset = sampleOffsets[tap] ?? 0
        const a = source.data[p - offset] ?? 0
        const b = source.data[p + offset] ?? 0
        const base = (strengths[tap] ?? 0) * 512 + 255 - center
        sum += (weights[tap] ?? 0) * ((differences[base + a] ?? 0) + (differences[base + b] ?? 0))
        minimum = Math.min(minimum, a, b)
        maximum = Math.max(maximum, a, b)
      }
      target.data[output + x] = clip(minimum, maximum, center + ((8 + sum - Number(sum < 0)) >> 4))
    }
  }
}

const filterCdefBlock = (
  source: Av1FilterPlane,
  target: Av1FilterPlane,
  planeIndex: number,
  state: Av1PostFilterState,
  row: number,
  column: number,
  primaryStrength: number,
  secondaryStrength: number,
  damping: number,
  direction: number,
  taps: ReturnType<typeof createCdefTaps>,
): void => {
  const shiftX = planeIndex === 0 ? 0 : state.chromaShiftX
  const shiftY = planeIndex === 0 ? 0 : state.chromaShiftY
  const x0 = (column * 4) >> shiftX
  const y0 = (row * 4) >> shiftY
  const width = 8 >> shiftX
  const height = 8 >> shiftY
  if (primaryStrength === 0 && secondaryStrength === 0) return
  if (
    x0 >= 2 &&
    y0 >= 2 &&
    x0 + width + 2 <= source.width &&
    y0 + height + 2 <= source.height &&
    constantCdefWindow(source, x0 - 2, y0 - 2, width + 4, height + 4)
  ) {
    return
  }
  const tapSet = (primaryStrength >> (state.bitDepth - 8)) & 1
  const maxX = (state.miColumns * 4) >> shiftX
  const maxY = (state.miRows * 4) >> shiftY
  const interior = x0 >= 2 && y0 >= 2 && x0 + width + 2 <= maxX && y0 + height + 2 <= maxY
  const { directionOffsets, sampleOffsets, weights, strengths, shifts } = taps
  let count = 0
  // With only one strength, active weights sum to 12/16. Its rounded result
  // stays within the active sample range, so inactive taps cannot affect clipping.
  for (let delta = -2; delta <= 2; delta += 2) {
    const primary = delta === 0
    const strength = primary ? primaryStrength : secondaryStrength
    if (strength === 0) continue
    const shift = Math.max(0, damping - floorLog2(strength))
    const directionStart = ((direction + delta + 8) & 7) * 4
    const familyWeights = primary ? cdefPrimaryTaps : cdefSecondaryTaps
    for (let tap = 0; tap < 2; tap += 1) {
      const offset = directionStart + 2 * tap
      directionOffsets[count] = offset
      sampleOffsets[count] =
        (cdefDirections[offset] ?? 0) * source.stride + (cdefDirections[offset + 1] ?? 0)
      weights[count] = familyWeights[tapSet * 2 + tap] ?? 0
      strengths[count] = strength
      shifts[count] = shift
      count += 1
    }
  }
  const differences = planeIndex === 0 ? taps.yDifferences : taps.uvDifferences
  if (interior && differences) {
    filterInteriorCdef8(source, target, x0, y0, width, height, taps, count, differences)
    return
  }
  const sourceOriginY = source.yOrigin ?? 0
  const targetOriginY = target.yOrigin ?? 0
  for (let localY = 0; localY < height; localY += 1) {
    const y = y0 + localY
    const sourceRow = (y - sourceOriginY) * source.stride
    const targetRow = (y - targetOriginY) * target.stride
    for (let x = x0; x < x0 + width; x += 1) {
      const position = sourceRow + x
      const center = source.data[position] ?? 0
      let minimum = center
      let maximum = center
      let sum = 0
      for (let tap = 0; tap < count; tap += 1) {
        const offset = sampleOffsets[tap] ?? 0
        let a = center
        let b = center
        if (interior) {
          a = source.data[position - offset] ?? 0
          b = source.data[position + offset] ?? 0
        } else {
          const directionOffset = directionOffsets[tap] ?? 0
          const dy = cdefDirections[directionOffset] ?? 0
          const dx = cdefDirections[directionOffset + 1] ?? 0
          if (x - dx >= 0 && x - dx < maxX && y - dy >= 0 && y - dy < maxY) {
            a = source.data[position - offset] ?? 0
          }
          if (x + dx >= 0 && x + dx < maxX && y + dy >= 0 && y + dy < maxY) {
            b = source.data[position + offset] ?? 0
          }
        }
        const strength = strengths[tap] ?? 0
        const shift = shifts[tap] ?? 0
        sum +=
          (weights[tap] ?? 0) *
          (constrainCdef(a - center, strength, shift) + constrainCdef(b - center, strength, shift))
        minimum = Math.min(minimum, a, b)
        maximum = Math.max(maximum, a, b)
      }
      target.data[targetRow + x] = clip(
        minimum,
        maximum,
        center + ((8 + sum - Number(sum < 0)) >> 4),
      )
    }
  }
}

// The full-frame reader commits a delayed band in place. The streaming
// reader writes directly into an independent sliding window.
export const createAv1CdefRowFilter = (
  header: CdefHeader,
  bitDepth: Av1PostFilterState['bitDepth'],
) => {
  const luma = hasLumaCdef(header)
  const chroma = hasChromaCdef(header)
  const taps = createCdefTaps(header.cdefDamping, bitDepth, luma, chroma)
  const partial = new Int32Array(120)
  const costs = new Float64Array(8)
  const depthShift = bitDepth - 8
  return (
    planes: readonly [Av1FilterPlane, Av1FilterPlane, Av1FilterPlane],
    current: readonly [Av1FilterPlane, Av1FilterPlane, Av1FilterPlane],
    state: Av1PostFilterState,
    lumaY: number,
  ): void => {
    const row = lumaY >> 2
    for (let column = 0; column < state.miColumns; column += 2) {
      const baseRow = row & ~15
      const baseColumn = column & ~15
      const storedIndex =
        state.cdefIndices[(baseRow >> 4) * state.cdefColumns + (baseColumn >> 4)] ?? 0
      if (storedIndex === 0) continue
      const index = storedIndex - 1
      const skip =
        skipAt(state, row, column) === 1 &&
        skipAt(state, row, column + 1) === 1 &&
        skipAt(state, row + 1, column) === 1 &&
        skipAt(state, row + 1, column + 1) === 1
      if (skip) continue
      const lumaPrimaryBase = header.cdefYPrimaryStrengths[index] ?? 0
      const lumaSecondary = (header.cdefYSecondaryStrengths[index] ?? 0) << depthShift
      const chromaPrimary = (header.cdefUvPrimaryStrengths[index] ?? 0) << depthShift
      const chromaSecondary = (header.cdefUvSecondaryStrengths[index] ?? 0) << depthShift
      // Secondary-only filtering always uses direction zero.
      let lumaDirection = 0
      let lumaPrimary = 0
      if (lumaPrimaryBase || chromaPrimary) {
        const [direction, variance] = cdefDirection(
          planes[0],
          column * 4,
          row * 4,
          partial,
          costs,
          depthShift,
        )
        lumaDirection = direction
        if (variance > 0 && lumaPrimaryBase) {
          const scaledVariance = Math.floor(variance / 64)
          const varianceStrength = scaledVariance > 0 ? Math.min(floorLog2(scaledVariance), 12) : 0
          lumaPrimary = ((lumaPrimaryBase << depthShift) * (4 + varianceStrength) + 8) >> 4
        }
      }
      filterCdefBlock(
        planes[0],
        current[0],
        0,
        state,
        row,
        column,
        lumaPrimary,
        lumaSecondary,
        header.cdefDamping + depthShift,
        lumaPrimaryBase === 0 ? 0 : lumaDirection,
        taps,
      )
      if (chromaPrimary === 0 && chromaSecondary === 0) continue
      const chromaDirection =
        chromaPrimary === 0
          ? 0
          : state.chromaShiftX === 1 && state.chromaShiftY === 0
            ? (cdefUvDirections422[lumaDirection] ?? lumaDirection)
            : lumaDirection
      for (let planeIndex = 1; planeIndex < 3; planeIndex += 1) {
        const sourcePlane = planes[planeIndex]
        const outputPlane = current[planeIndex]
        if (!sourcePlane || !outputPlane || sourcePlane.width === 0 || sourcePlane.height === 0) {
          continue
        }
        filterCdefBlock(
          sourcePlane,
          outputPlane,
          planeIndex,
          state,
          row,
          column,
          chromaPrimary,
          chromaSecondary,
          header.cdefDamping + depthShift - 1,
          chromaDirection,
          taps,
        )
      }
    }
  }
}

export const applyAv1Cdef = (
  planes: readonly [Av1FilterPlane, Av1FilterPlane, Av1FilterPlane],
  header: CdefHeader,
  state: Av1PostFilterState,
): [Av1FilterPlane, Av1FilterPlane, Av1FilterPlane] => {
  interface MutableBand extends Av1FilterPlane {
    storageHeight: number
    yOrigin: number
  }
  const createBand = (plane: Av1FilterPlane, rows: number): MutableBand => ({
    data: sampleBuffer(plane.data, plane.stride * rows),
    height: plane.height,
    storageHeight: 0,
    stride: plane.stride,
    width: plane.width,
    yOrigin: 0,
  })
  const luma = hasLumaCdef(header)
  const chroma = hasChromaCdef(header)
  const chromaRows = chroma ? 8 >> state.chromaShiftY : 0
  const createBands = (): [MutableBand, MutableBand, MutableBand] => [
    createBand(planes[0], luma ? Math.min(planes[0].height, 8) : 0),
    createBand(planes[1], Math.min(planes[1].height, chromaRows)),
    createBand(planes[2], Math.min(planes[2].height, chromaRows)),
  ]
  let pending = createBands()
  let current = createBands()
  let hasPending = false
  const copyRows = (
    target: MutableBand,
    source: Av1FilterPlane,
    startY: number,
    rows: number,
  ): void => {
    const length = rows * source.stride
    target.data.set(source.data.subarray(startY * source.stride, startY * source.stride + length))
    target.yOrigin = startY
    target.storageHeight = rows
  }
  const commitBands = (bands: readonly [MutableBand, MutableBand, MutableBand]): void => {
    for (let planeIndex = 0; planeIndex < 3; planeIndex += 1) {
      const plane = planes[planeIndex]
      const band = bands[planeIndex]
      if (!plane || !band || band.storageHeight === 0) continue
      const length = band.storageHeight * plane.stride
      plane.data.set(band.data.subarray(0, length), band.yOrigin * plane.stride)
    }
  }
  const filter = createAv1CdefRowFilter(header, state.bitDepth)
  for (let lumaY = 0; lumaY < header.frameHeight; lumaY += 8) {
    for (let planeIndex = 0; planeIndex < 3; planeIndex += 1) {
      const plane = planes[planeIndex]
      const band = current[planeIndex]
      if (!plane || !band?.data.length) continue
      const shiftY = planeIndex === 0 ? 0 : state.chromaShiftY
      const startY = lumaY >> shiftY
      const rows = Math.min(plane.height - startY, 8 >> shiftY)
      copyRows(band, plane, startY, rows)
    }
    filter(planes, current, state, lumaY)
    // CDEF reads a two-row halo. Keep the previous band untouched until
    // this band has consumed its last two unfiltered rows.
    if (hasPending) commitBands(pending)
    const reusable = pending
    pending = current
    current = reusable
    hasPending = true
  }
  if (hasPending) commitBands(pending)
  return [planes[0], planes[1], planes[2]]
}

export const snapshotRestorationBoundaries = (
  planes: readonly [Av1FilterPlane, Av1FilterPlane, Av1FilterPlane],
  header: Av1FrameHeader,
  state: Av1PostFilterState,
): [Av1FilterPlane, Av1FilterPlane, Av1FilterPlane] => {
  const snapshotPlane = (index: 0 | 1 | 2): Av1FilterPlane => {
    const plane = planes[index]
    const shiftY = index === 0 ? 0 : state.chromaShiftY
    // At each internal stripe edge restoration reads the two deblocked
    // rows on either side. The final stripe ends at the visible image edge.
    const edges = Math.floor((header.frameHeight + 7) / 64)
    if (!edges || !state.restoration[index].types.some(Boolean)) {
      // A super-resolution pass still expects an explicit row map.
      return { ...plane, data: sampleBuffer(plane.data, 0), rowOffsets: new Int32Array(0) }
    }
    if (
      header.frameWidth === header.upscaledWidth &&
      !(index === 0 ? hasLumaCdef(header) : hasChromaCdef(header))
    )
      return plane
    const rowOffsets = new Int32Array(plane.height).fill(-1)
    const data = sampleBuffer(plane.data, edges * 4 * plane.stride)
    for (let edge = 0; edge < edges; edge += 1) {
      const first = ((56 + edge * 64) >> shiftY) - 2
      data.set(
        plane.data.subarray(first * plane.stride, (first + 4) * plane.stride),
        edge * 4 * plane.stride,
      )
      for (let row = 0; row < 4; row += 1) rowOffsets[first + row] = edge * 4 + row
    }
    return { data, height: plane.height, rowOffsets, stride: plane.stride, width: plane.width }
  }
  return [snapshotPlane(0), snapshotPlane(1), snapshotPlane(2)]
}

const wienerCoefficients = (
  source: Int8Array,
  offset: number,
  output: Int16Array,
  center: number,
): void => {
  output[3] = center
  for (let index = 0; index < 3; index += 1) {
    const value = source[offset + index] ?? 0
    output[index] = value
    output[6 - index] = value
    output[3] = (output[3] ?? 0) - 2 * value
  }
}

const wienerHorizontal8 = (
  input: Uint8Array | Uint16Array,
  start: number,
  output: Int16Array,
  target: number,
  width: number,
  h0: number,
  h1: number,
  h2: number,
  h3: number,
): void => {
  let a = input[start] ?? 0
  let b = input[start + 1] ?? 0
  let c = input[start + 2] ?? 0
  let d = input[start + 3] ?? 0
  let e = input[start + 4] ?? 0
  let f = input[start + 5] ?? 0
  for (let i = 0; i < width; i += 1) {
    const g = input[start + i + 6] ?? 0
    const sum = h0 * (a + g) + h1 * (b + f) + h2 * (c + e) + h3 * d
    output[target + i] = clip(-2048, 6143, (sum + 4) >> 3)
    a = b
    b = c
    c = d
    d = e
    e = f
    f = g
  }
}

const wienerVertical8 = (
  input: Int16Array,
  output: Av1FilterPlane,
  x: number,
  width: number,
  height: number,
  v0: number,
  v1: number,
  v2: number,
  v3: number,
): void => {
  for (let column = 0; column < width; column += 1) {
    let a = input[column] ?? 0
    let b = input[column + width] ?? 0
    let c = input[column + 2 * width] ?? 0
    let d = input[column + 3 * width] ?? 0
    let e = input[column + 4 * width] ?? 0
    let f = input[column + 5 * width] ?? 0
    let source = column + 6 * width
    let target = x + column
    for (let row = 0; row < height; row += 1) {
      const g = input[source] ?? 0
      const sum = v0 * (a + g) + v1 * (b + f) + v2 * (c + e) + v3 * d
      output.data[target] = clip(0, 255, (sum + 1024) >> 11)
      a = b
      b = c
      c = d
      d = e
      e = f
      f = g
      source += width
      target += output.stride
    }
  }
}

const restoreWienerBlock = (
  deblocked: Av1FilterPlane,
  cdef: Av1FilterPlane,
  output: Av1FilterPlane,
  unit: Av1RestorationPlaneState,
  unitIndex: number,
  x: number,
  y: number,
  width: number,
  height: number,
  planeEndX: number,
  planeEndY: number,
  stripeStartY: number,
  stripeEndY: number,
  verticalFilter: Int16Array,
  horizontalFilter: Int16Array,
  intermediate: Int16Array,
  window: Uint8Array | Uint16Array,
  windowStride: number,
  bitDepth: 8 | 10 | 12,
): void => {
  const coefficientOffset = unitIndex * 6
  const highBitDepth = bitDepth > 8
  wienerCoefficients(unit.wiener, coefficientOffset, verticalFilter, 128)
  wienerCoefficients(unit.wiener, coefficientOffset + 3, horizontalFilter, 128)
  const horizontalBits = 3 + Number(bitDepth === 12) * 2
  const verticalBits = 11 - Number(bitDepth === 12) * 2
  const horizontalOffset = 2 ** (bitDepth + 6)
  const horizontalMaximum = 2 ** (bitDepth + 8 - horizontalBits) - 1
  const verticalOffset = 2 ** (bitDepth + verticalBits - 1)
  const sampleMaximum = 2 ** bitDepth - 1
  const windowRadius = 2
  const originX = x - 3
  const originY = y - 3
  const windowRows = height + 6
  const windowColumns = width + 6
  const interior =
    !highBitDepth &&
    originX >= 0 &&
    originX + windowColumns - 1 <= planeEndX &&
    originX + windowColumns <= deblocked.width &&
    deblocked.data instanceof Uint8Array &&
    cdef.rowOffsets === undefined &&
    cdef.data instanceof Uint8Array
  const h0 = horizontalFilter[0] ?? 0
  const h1 = horizontalFilter[1] ?? 0
  const h2 = horizontalFilter[2] ?? 0
  const h3 = horizontalFilter[3] ?? 0
  const v0 = verticalFilter[0] ?? 0
  const v1 = verticalFilter[1] ?? 0
  const v2 = verticalFilter[2] ?? 0
  const v3 = verticalFilter[3] ?? 0
  const outputData = output.data
  const outputStride = output.stride
  // A zero outer vertical tap leaves the first and last intermediate rows unused.
  const verticalInset = v0 === 0 ? 1 : 0
  if (interior) {
    for (let row = verticalInset; row < windowRows - verticalInset; row += 1) {
      const sourceY = clip(0, planeEndY, originY + row)
      const acrossStripe = sourceY < stripeStartY || sourceY > stripeEndY
      const cdefData = acrossStripe ? deblocked.data : cdef.data
      const rowBase = acrossStripe
        ? boundaryRowOffset(deblocked, clip(stripeStartY - 2, stripeEndY + 2, sourceY))
        : sourceY * cdef.stride
      const intermediateRow = row * width
      // Missing halo rows have the same zero padding as the general window gather.
      if (rowBase < 0) {
        intermediate.fill(0, intermediateRow, intermediateRow + width)
        continue
      }
      const sourceRow = rowBase + originX
      wienerHorizontal8(cdefData, sourceRow, intermediate, intermediateRow, width, h0, h1, h2, h3)
    }
    wienerVertical8(intermediate, output, x, width, height, v0, v1, v2, v3)
    return
  }
  fillRestorationWindow(
    deblocked,
    cdef,
    x,
    y,
    width,
    height,
    windowRadius,
    planeEndX,
    planeEndY,
    stripeStartY,
    stripeEndY,
    window,
    windowStride,
  )
  if (!highBitDepth) {
    for (let row = verticalInset; row < windowRows - verticalInset; row += 1) {
      const windowRow = row * windowStride
      const intermediateRow = row * width
      wienerHorizontal8(window, windowRow, intermediate, intermediateRow, width, h0, h1, h2, h3)
    }
    wienerVertical8(intermediate, output, x, width, height, v0, v1, v2, v3)
    return
  }
  for (let row = 0; row < height + 6; row += 1) {
    const windowRow = row * windowStride
    for (let column = 0; column < width; column += 1) {
      const origin = windowRow + column
      const sum =
        h0 * ((window[origin] ?? 0) + (window[origin + 6] ?? 0)) +
        h1 * ((window[origin + 1] ?? 0) + (window[origin + 5] ?? 0)) +
        h2 * ((window[origin + 2] ?? 0) + (window[origin + 4] ?? 0)) +
        h3 * (window[origin + 3] ?? 0)
      intermediate[row * width + column] = clip(
        0,
        horizontalMaximum,
        round2(sum + horizontalOffset, horizontalBits),
      )
    }
  }
  for (let row = 0; row < height; row += 1) {
    const row0 = row * width
    for (let column = 0; column < width; column += 1) {
      const sum =
        v0 * ((intermediate[row0 + column] ?? 0) + (intermediate[row0 + width * 6 + column] ?? 0)) +
        v1 *
          ((intermediate[row0 + width + column] ?? 0) +
            (intermediate[row0 + width * 5 + column] ?? 0)) +
        v2 *
          ((intermediate[row0 + width * 2 + column] ?? 0) +
            (intermediate[row0 + width * 4 + column] ?? 0)) +
        v3 * (intermediate[row0 + width * 3 + column] ?? 0)
      outputData[row * outputStride + x + column] = clip(
        0,
        sampleMaximum,
        round2(sum - verticalOffset, verticalBits),
      )
    }
  }
}

const fillRestorationWindow = (
  deblocked: Av1FilterPlane,
  cdef: Av1FilterPlane,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
  planeEndX: number,
  planeEndY: number,
  stripeStartY: number,
  stripeEndY: number,
  window: Uint8Array | Uint16Array,
  windowStride: number,
): void => {
  const originX = x - 1 - radius
  const originY = y - 1 - radius
  const rows = height + 2 + 2 * radius
  const columns = width + 2 + 2 * radius
  const first = Math.max(0, -originX)
  const end = Math.min(columns, planeEndX + 1 - originX)
  for (let row = 0; row < rows; row += 1) {
    const sourceY = clip(0, planeEndY, originY + row)
    const destination = row * windowStride
    let data = cdef.data
    let offset = sourceY * cdef.stride
    let endColumn = end
    let rightEdge = planeEndX
    if (sourceY < stripeStartY || sourceY > stripeEndY) {
      const boundaryY = clip(stripeStartY - 2, stripeEndY + 2, sourceY)
      offset = boundaryRowOffset(deblocked, boundaryY)
      if (offset < 0 || deblocked.width === 0) {
        window.fill(0, destination, destination + columns)
        continue
      }
      data = deblocked.data
      endColumn = Math.min(end, deblocked.width - originX)
      if (rightEdge >= deblocked.width) rightEdge = -1
    }
    if (first > 0) window.fill(data[offset] ?? 0, destination, destination + first)
    const source = offset + originX
    for (let column = first; column < endColumn; column += 1) {
      window[destination + column] = data[source + column] ?? 0
    }
    if (endColumn < columns) {
      const pad = rightEdge < 0 ? 0 : (data[offset + rightEdge] ?? 0)
      window.fill(pad, destination + Math.max(first, endColumn), destination + columns)
    }
  }
}

// The 8-bit variance expression consumes the signed high 12 bits of its product.
// Keep its rare negative values as well as its saturated positive range.
const sgrProjectionA = Int16Array.from({ length: 4096 }, (_, index) => {
  const z = (index << 20) >> 20
  return z >= 255 ? 256 : z === 0 ? 1 : Math.floor((z * 256 + (z >> 1)) / (z + 1))
})

const sgrProjectionFactor = (oneOverN: number): Int32Array =>
  Int32Array.from(sgrProjectionA, (a, index) => (index === 4095 ? 0 : (256 - a) * oneOverN))
const sgrFactor3 = sgrProjectionFactor(455)
const sgrFactor5 = sgrProjectionFactor(164)

// The low 13 bits hold the byte sum, and the high 19 bits hold the
// centered square sum. Both moments fit for every window up to 5x5.
const sgrPackedSample = Int32Array.from({ length: 256 }, (_, v) => (((v - 128) ** 2) << 13) + v)

const writeSgrCoefficientRow = (
  moments: Int32Array,
  first: number,
  box: number,
  width: number,
  scale: number,
  factors: Int32Array,
  a: Int32Array,
  b: Int32Array,
  aStart: number,
  bStart: number,
): void => {
  const n = box * box
  let packed = 0
  for (let c = 0; c < box - 1; c += 1) packed = (packed + (moments[first + c] ?? 0)) | 0
  for (let c = 0; c < width; c += 1) {
    packed = (packed + (moments[first + c + box - 1] ?? 0)) | 0
    const sum = packed & 8191
    const centered = sum - 128 * n
    const variance = Math.imul(packed >>> 13, n) - Math.imul(centered, centered)
    const index = (Math.imul(variance, scale) + 524_288) >>> 20
    a[aStart + c] = sgrProjectionA[index] ?? 0
    b[bStart + c] = ((factors[index] ?? 0) * sum + 2048) >> 12
    packed = (packed - (moments[first + c] ?? 0)) | 0
  }
}

const restoreSelfGuided8 = (
  source: Uint8Array,
  sourceStride: number,
  x: number,
  y: number,
  width: number,
  height: number,
  set: number,
  weight0: number,
  weight2: number,
  output: Av1FilterPlane,
  window: Uint8Array,
  stride: number,
  a: Int32Array,
  b: Int32Array,
  filtered: Int32Array,
  moments: Int32Array,
  wide: Int32Array,
): void => {
  const hasWide = (sgrParameters[4 * set] ?? 0) !== 0
  const hasNarrow = (sgrParameters[4 * set + 2] ?? 0) !== 0
  const scale5 = hasWide ? Math.round(1_048_576 / (625 * (sgrParameters[4 * set + 1] ?? 1))) : 0
  const scale3 = hasNarrow ? Math.round(1_048_576 / (81 * (sgrParameters[4 * set + 3] ?? 1))) : 0
  const columns = width + 2
  // The two 3x3 windows and the 5x5 window overlap in the middle rows.
  for (let row = 0; row < height + 2; row += 2) {
    const start = row * stride
    for (let col = 0; col < columns + 4; col += 1) {
      const top = start + col
      const middle =
        (sgrPackedSample[window[top + 2 * stride] ?? 0] ?? 0) +
        (sgrPackedSample[window[top + 3 * stride] ?? 0] ?? 0)
      const first = middle + (sgrPackedSample[window[top + stride] ?? 0] ?? 0)
      const last = sgrPackedSample[window[top + 4 * stride] ?? 0] ?? 0
      moments[col] = first
      moments[stride + col] = middle + last
      moments[2 * stride + col] = first + last + (sgrPackedSample[window[top] ?? 0] ?? 0)
    }
    // Four narrow coefficient rows cover both output rows and their neighbors.
    const firstRow = row - 2
    const dst = (row & 3) * columns
    if (hasNarrow) {
      writeSgrCoefficientRow(moments, 1, 3, columns, scale3, sgrFactor3, a, b, dst, dst)
      if (row + 1 < height + 2) {
        writeSgrCoefficientRow(
          moments,
          stride + 1,
          3,
          columns,
          scale3,
          sgrFactor3,
          a,
          b,
          dst + columns,
          dst + columns,
        )
      }
    }
    if (hasWide) {
      writeSgrCoefficientRow(
        moments,
        2 * stride,
        5,
        columns,
        scale5,
        sgrFactor5,
        wide,
        wide,
        0,
        stride,
      )
      const secondRow = row - 1
      for (let col = 0; col < width; col += 1) {
        const blendA = 5 * ((wide[col] ?? 0) + (wide[col + 2] ?? 0)) + 6 * (wide[col + 1] ?? 0)
        const blendB =
          5 * ((wide[stride + col] ?? 0) + (wide[stride + col + 2] ?? 0)) +
          6 * (wide[stride + col + 1] ?? 0)
        if (firstRow >= 0) {
          const combinedA = blendA + (wide[2 * stride + col] ?? 0)
          const combinedB = blendB + (wide[3 * stride + col] ?? 0)
          filtered[col] =
            (combinedA * (source[(y + firstRow) * sourceStride + x + col] ?? 0) +
              combinedB +
              256) >>
            9
          if (secondRow < height)
            filtered[width + col] =
              (blendA * (source[(y + secondRow) * sourceStride + x + col] ?? 0) + blendB + 128) >> 8
        }
        wide[2 * stride + col] = blendA
        wide[3 * stride + col] = blendB
      }
    }
    if (firstRow < 0) continue
    const rows = Math.min(2, height - firstRow)
    if (hasNarrow) {
      projectSelfGuided3x3(
        source,
        sourceStride,
        output,
        x,
        y + firstRow,
        width,
        rows,
        a,
        b,
        filtered,
        hasWide ? weight0 : 0,
        weight2,
        firstRow,
      )
    } else {
      for (let localY = 0; localY < rows; localY += 1) {
        const sourceOffset = (y + firstRow + localY) * sourceStride + x
        const dest = (firstRow + localY) * output.stride + x
        for (let col = 0; col < width; col += 1) {
          const scaled = (source[sourceOffset + col] ?? 0) << 4
          const projected =
            (128 - weight0) * scaled + weight0 * (filtered[localY * width + col] ?? 0)
          output.data[dest + col] = clip(0, 255, round2(projected, 11))
        }
      }
    }
  }
}

const boxFilter8 = (
  cdefData: Uint8Array,
  cdefStride: number,
  windowRadius: number,
  x: number,
  y: number,
  width: number,
  height: number,
  set: number,
  pass: number,
  aValues: Int32Array,
  bValues: Int32Array,
  filtered: Int32Array,
  sums: Int32Array,
  squareSums: Int32Array,
  window: Uint8Array | Uint16Array,
  windowStride: number,
): void => {
  const radius = sgrParameters[set * 4 + pass * 2] ?? 0
  if (radius === 0) return
  const epsilon = sgrParameters[set * 4 + pass * 2 + 1] ?? 0
  const boxWidth = width + 2
  const n = (2 * radius + 1) ** 2
  const nSquaredEpsilon = n * n * epsilon
  const scale = Math.floor((1_048_576 + Math.floor(nSquaredEpsilon / 2)) / nSquaredEpsilon)
  const factors = radius === 2 ? sgrFactor5 : sgrFactor3
  const rowStep = pass === 0 ? 2 : 1
  // Track the moments of the current vertical box in one short row per pass.
  const box = 2 * radius + 1
  const columns = boxWidth + box - 1
  const start = (windowRadius - radius) * (windowStride + 1)
  for (let x = 0; x < columns; x += 1) {
    let sum = 0,
      squares = 0
    for (let k = 0; k < box; k += 1) {
      const v = window[start + k * windowStride + x] ?? 0
      sum += v
      squares += v * v
    }
    sums[x] = sum
    squareSums[x] = squares
  }
  for (let inputRow = -1; inputRow <= height; inputRow += rowStep) {
    let sum = 0,
      squares = 0
    const targetRow = (inputRow + 1) * boxWidth
    for (let c = 0; c < box - 1; c += 1) {
      sum += sums[c] ?? 0
      squares += squareSums[c] ?? 0
    }
    for (let c = 0; c < boxWidth; c += 1) {
      sum += sums[c + box - 1] ?? 0
      squares += squareSums[c + box - 1] ?? 0
      // For up to 25 byte samples both products fit in 26 bits. The
      // projection table uses bits 20..31 of the scaled variance.
      const variance = Math.imul(squares, n) - Math.imul(sum, sum)
      const index = (Math.imul(variance, scale) + 524_288) >>> 20
      const a = sgrProjectionA[index] ?? 0
      const b = ((factors[index] ?? 0) * sum + 2048) >> 12
      const target = targetRow + c
      aValues[target] = a
      bValues[target] = b
      sum -= sums[c] ?? 0
      squares -= squareSums[c] ?? 0
    }
    if (inputRow + rowStep <= height) {
      for (let k = 0; k < rowStep; k += 1) {
        const outgoing = start + (inputRow + 1 + k) * windowStride
        const incoming = outgoing + box * windowStride
        for (let c = 0; c < columns; c += 1) {
          const a = window[outgoing + c] ?? 0
          const b = window[incoming + c] ?? 0
          sums[c] = (sums[c] ?? 0) + b - a
          squareSums[c] = (squareSums[c] ?? 0) + b * b - a * a
        }
      }
    }
    if (pass === 0) {
      // The radius-two pass uses this horizontal blend on an odd row and
      // on each neighboring even row. Its inputs are still ahead of the write.
      const start = (inputRow + 1) * boxWidth
      for (let i = start; i < start + width; i += 1) {
        aValues[i] = 5 * ((aValues[i] ?? 0) + (aValues[i + 2] ?? 0)) + 6 * (aValues[i + 1] ?? 0)
        bValues[i] = 5 * ((bValues[i] ?? 0) + (bValues[i + 2] ?? 0)) + 6 * (bValues[i + 1] ?? 0)
      }
    }
  }
  if (pass === 0) {
    for (let row = 0; row < height; row += 1) {
      const odd = row & 1
      const shift = odd ? 8 : 9
      const rounding = 1 << (shift - 1)
      const cdefRow = (y + row) * cdefStride + x
      const first = (row + odd) * boxWidth
      const second = first + 2 * boxWidth
      for (let column = 0; column < width; column += 1) {
        let a = aValues[first + column] ?? 0
        let b = bValues[first + column] ?? 0
        if (!odd) {
          a += aValues[second + column] ?? 0
          b += bValues[second + column] ?? 0
        }
        filtered[row * width + column] =
          (a * (cdefData[cdefRow + column] ?? 0) + b + rounding) >> shift
      }
    }
    return
  }
  // The radius-one pass leaves its coefficients for the final projection below.
}

const projectSelfGuided3x3 = (
  cdefData: Uint8Array,
  cdefStride: number,
  output: Av1FilterPlane,
  x: number,
  y: number,
  width: number,
  height: number,
  aValues: Int32Array,
  bValues: Int32Array,
  filtered0: Int32Array,
  weight0: number,
  weight2: number,
  firstRow?: number,
): void => {
  const weight1 = 128 - weight0 - weight2
  const boxWidth = width + 2
  for (let row = 0; row < height; row += 1) {
    const cdefRow = (y + row) * cdefStride + x
    const destRow = (firstRow ?? 0) + row
    const row0 = (firstRow === undefined ? row : destRow & 3) * boxWidth
    const row1 = (firstRow === undefined ? row + 1 : (destRow + 1) & 3) * boxWidth
    const row2 = (firstRow === undefined ? row + 2 : (destRow + 2) & 3) * boxWidth
    // Edge columns use weights 3,4,3. The center adds the two outer
    // samples once more. Carry both contributions into the next pixel.
    const dest = destRow * output.stride + x
    let aLeft = 3 * ((aValues[row0] ?? 0) + (aValues[row2] ?? 0)) + 4 * (aValues[row1] ?? 0)
    let bLeft = 3 * ((bValues[row0] ?? 0) + (bValues[row2] ?? 0)) + 4 * (bValues[row1] ?? 0)
    let aOuter = (aValues[row0 + 1] ?? 0) + (aValues[row2 + 1] ?? 0)
    let bOuter = (bValues[row0 + 1] ?? 0) + (bValues[row2 + 1] ?? 0)
    let aCenter = 3 * aOuter + 4 * (aValues[row1 + 1] ?? 0)
    let bCenter = 3 * bOuter + 4 * (bValues[row1 + 1] ?? 0)
    for (let column = 0; column < width; column += 1) {
      const next = column + 2
      const aRight = (aValues[row0 + next] ?? 0) + (aValues[row2 + next] ?? 0)
      const bRight = (bValues[row0 + next] ?? 0) + (bValues[row2 + next] ?? 0)
      const aEdge = 3 * aRight + 4 * (aValues[row1 + next] ?? 0)
      const bEdge = 3 * bRight + 4 * (bValues[row1 + next] ?? 0)
      const a = aLeft + aCenter + aOuter + aEdge
      const b = bLeft + bCenter + bOuter + bEdge
      const source = cdefData[cdefRow + column] ?? 0
      const last = (a * source + b + 256) >> 9
      const projected =
        weight1 * (source << 4) + weight0 * (filtered0[row * width + column] ?? 0) + weight2 * last
      output.data[dest + column] = clip(0, 255, (projected + 1024) >> 11)
      aLeft = aCenter
      bLeft = bCenter
      aCenter = aEdge
      bCenter = bEdge
      aOuter = aRight
      bOuter = bRight
    }
  }
}

const boxFilter = (
  cdef: Av1FilterPlane,
  window: Uint8Array | Uint16Array,
  windowStride: number,
  windowRadius: number,
  x: number,
  y: number,
  width: number,
  height: number,
  set: number,
  pass: number,
  aValues: Int32Array,
  bValues: Int32Array,
  filtered: Int32Array,
  prefixSums: Int32Array,
  prefixSquares: Int32Array,
  prefixStride: number,
  bitDepth: 8 | 10 | 12,
): void => {
  if (bitDepth === 8 && cdef.data instanceof Uint8Array) {
    boxFilter8(
      cdef.data,
      cdef.stride,
      windowRadius,
      x,
      y,
      width,
      height,
      set,
      pass,
      aValues,
      bValues,
      filtered,
      prefixSums,
      prefixSquares,
      window,
      windowStride,
    )
    return
  }
  const radius = sgrParameters[set * 4 + pass * 2] ?? 0
  if (radius === 0) return
  const epsilon = sgrParameters[set * 4 + pass * 2 + 1] ?? 0
  const boxWidth = width + 2
  const n = (2 * radius + 1) ** 2
  const nSquaredEpsilon = n * n * epsilon
  const depthShift = bitDepth - 8
  const scale = Math.floor((2 ** 20 + Math.floor(nSquaredEpsilon / 2)) / nSquaredEpsilon)
  const oneOverN = Math.floor((2 ** 12 + Math.floor(n / 2)) / n)
  for (let inputRow = -1; inputRow <= height; inputRow += 1) {
    for (let inputColumn = -1; inputColumn <= width; inputColumn += 1) {
      const centerRow = inputRow + 1 + windowRadius
      const centerColumn = inputColumn + 1 + windowRadius
      const top = centerRow - radius
      const left = centerColumn - radius
      const bottom = centerRow + radius + 1
      const right = centerColumn + radius + 1
      const sum =
        (prefixSums[bottom * prefixStride + right] ?? 0) -
        (prefixSums[top * prefixStride + right] ?? 0) -
        (prefixSums[bottom * prefixStride + left] ?? 0) +
        (prefixSums[top * prefixStride + left] ?? 0)
      const squares =
        (prefixSquares[bottom * prefixStride + right] ?? 0) -
        (prefixSquares[top * prefixStride + right] ?? 0) -
        (prefixSquares[bottom * prefixStride + left] ?? 0) +
        (prefixSquares[top * prefixStride + left] ?? 0)
      // Prefix squares may wrap in tall 12-bit bands. The difference
      // always fits in 25 * 4095², so reduce it modulo 2^32 before rounding.
      const normalizedSquares = round2(squares >>> 0, depthShift * 2)
      const normalizedSum = round2(sum, depthShift)
      const variance = Math.max(0, normalizedSquares * n - normalizedSum * normalizedSum)
      // The variance and mean products can exceed the signed shift range.
      const z = Math.floor((variance * scale + (1 << 19)) / (1 << 20))
      const a = z >= 255 ? 256 : z === 0 ? 1 : Math.floor((z * 256 + Math.floor(z / 2)) / (z + 1))
      const b = Math.floor(((256 - a) * sum * oneOverN + 2048) / 4096)
      const target = (inputRow + 1) * boxWidth + inputColumn + 1
      aValues[target] = a
      bValues[target] = b
    }
  }
  const cdefData = cdef.data
  const cdefStride = cdef.stride
  if (pass === 0) {
    for (let row = 0; row < height; row += 1) {
      const oddRow = (row & 1) === 1
      const shift = oddRow ? 4 : 5
      const cdefRow = (y + row) * cdefStride + x
      const row0 = row * boxWidth
      const row1 = row0 + boxWidth
      const row2 = row1 + boxWidth
      for (let column = 0; column < width; column += 1) {
        let a = 0
        let b = 0
        if (oddRow) {
          const origin = row1 + column
          a =
            5 * (aValues[origin] ?? 0) +
            6 * (aValues[origin + 1] ?? 0) +
            5 * (aValues[origin + 2] ?? 0)
          b =
            5 * (bValues[origin] ?? 0) +
            6 * (bValues[origin + 1] ?? 0) +
            5 * (bValues[origin + 2] ?? 0)
        } else {
          const top = row0 + column
          const bottom = row2 + column
          a =
            5 *
              ((aValues[top] ?? 0) +
                (aValues[top + 2] ?? 0) +
                (aValues[bottom] ?? 0) +
                (aValues[bottom + 2] ?? 0)) +
            6 * ((aValues[top + 1] ?? 0) + (aValues[bottom + 1] ?? 0))
          b =
            5 *
              ((bValues[top] ?? 0) +
                (bValues[top + 2] ?? 0) +
                (bValues[bottom] ?? 0) +
                (bValues[bottom + 2] ?? 0)) +
            6 * ((bValues[top + 1] ?? 0) + (bValues[bottom + 1] ?? 0))
        }
        filtered[row * width + column] = round2(
          a * (cdefData[cdefRow + column] ?? 0) + b,
          8 + shift - 4,
        )
      }
    }
    return
  }
  for (let row = 0; row < height; row += 1) {
    const cdefRow = (y + row) * cdefStride + x
    const row0 = row * boxWidth
    const row1 = row0 + boxWidth
    const row2 = row1 + boxWidth
    for (let column = 0; column < width; column += 1) {
      const top = row0 + column
      const middle = row1 + column
      const bottom = row2 + column
      const a =
        3 *
          ((aValues[top] ?? 0) +
            (aValues[top + 2] ?? 0) +
            (aValues[bottom] ?? 0) +
            (aValues[bottom + 2] ?? 0)) +
        4 *
          ((aValues[top + 1] ?? 0) +
            (aValues[middle] ?? 0) +
            (aValues[middle + 1] ?? 0) +
            (aValues[middle + 2] ?? 0) +
            (aValues[bottom + 1] ?? 0))
      const b =
        3 *
          ((bValues[top] ?? 0) +
            (bValues[top + 2] ?? 0) +
            (bValues[bottom] ?? 0) +
            (bValues[bottom + 2] ?? 0)) +
        4 *
          ((bValues[top + 1] ?? 0) +
            (bValues[middle] ?? 0) +
            (bValues[middle + 1] ?? 0) +
            (bValues[middle + 2] ?? 0) +
            (bValues[bottom + 1] ?? 0))
      filtered[row * width + column] = round2(a * (cdefData[cdefRow + column] ?? 0) + b, 9)
    }
  }
}

const restoreSelfGuidedBlock = (
  deblocked: Av1FilterPlane,
  cdef: Av1FilterPlane,
  output: Av1FilterPlane,
  unit: Av1RestorationPlaneState,
  unitIndex: number,
  x: number,
  y: number,
  width: number,
  height: number,
  planeEndX: number,
  planeEndY: number,
  stripeStartY: number,
  stripeEndY: number,
  aValues: Int32Array,
  bValues: Int32Array,
  filtered0: Int32Array,
  filtered1: Int32Array,
  window: Uint8Array | Uint16Array,
  windowStride: number,
  prefixSums: Int32Array,
  prefixSquares: Int32Array,
  prefixStride: number,
  bitDepth: 8 | 10 | 12,
): void => {
  const set = unit.sgrSets[unitIndex] ?? 0
  const radius0 = sgrParameters[set * 4] ?? 0
  const radius1 = sgrParameters[set * 4 + 2] ?? 0
  const windowRadius =
    bitDepth === 8 && window instanceof Uint8Array ? 2 : Math.max(radius0, radius1)
  if (windowRadius > 0) {
    fillRestorationWindow(
      deblocked,
      cdef,
      x,
      y,
      width,
      height,
      windowRadius,
      planeEndX,
      planeEndY,
      stripeStartY,
      stripeEndY,
      window,
      windowStride,
    )
  }
  if (windowRadius > 0 && (bitDepth !== 8 || !(cdef.data instanceof Uint8Array))) {
    const windowRows = height + 2 + 2 * windowRadius
    const windowColumns = width + 2 + 2 * windowRadius
    for (let row = 0; row < windowRows; row += 1) {
      const windowRow = row * windowStride
      const prefixRow = (row + 1) * prefixStride
      const previousPrefixRow = row * prefixStride
      let rowSum = 0
      let rowSquares = 0
      for (let column = 0; column < windowColumns; column += 1) {
        const sample = window[windowRow + column] ?? 0
        rowSum += sample
        rowSquares += sample * sample
        prefixSums[prefixRow + column + 1] =
          (prefixSums[previousPrefixRow + column + 1] ?? 0) + rowSum
        prefixSquares[prefixRow + column + 1] =
          (prefixSquares[previousPrefixRow + column + 1] ?? 0) + rowSquares
      }
    }
  }
  const weight0 = unit.sgrXqd[unitIndex * 2] ?? 0
  const weight1 = unit.sgrXqd[unitIndex * 2 + 1] ?? 0
  const weight2 = 128 - weight0 - weight1
  if (bitDepth === 8 && window instanceof Uint8Array && cdef.data instanceof Uint8Array) {
    restoreSelfGuided8(
      cdef.data,
      cdef.stride,
      x,
      y,
      width,
      height,
      set,
      weight0,
      weight2,
      output,
      window,
      windowStride,
      aValues,
      bValues,
      filtered0,
      prefixSums,
      prefixSquares,
    )
    return
  }
  boxFilter(
    cdef,
    window,
    windowStride,
    windowRadius,
    x,
    y,
    width,
    height,
    set,
    0,
    aValues,
    bValues,
    filtered0,
    prefixSums,
    prefixSquares,
    prefixStride,
    bitDepth,
  )
  boxFilter(
    cdef,
    window,
    windowStride,
    windowRadius,
    x,
    y,
    width,
    height,
    set,
    1,
    aValues,
    bValues,
    filtered1,
    prefixSums,
    prefixSquares,
    prefixStride,
    bitDepth,
  )
  if (bitDepth === 8 && radius1 !== 0 && cdef.data instanceof Uint8Array) {
    // The final blend already reads the source. Project it directly into the output stripe.
    projectSelfGuided3x3(
      cdef.data,
      cdef.stride,
      output,
      x,
      y,
      width,
      height,
      aValues,
      bValues,
      filtered0,
      radius0 ? weight0 : 0,
      weight2,
    )
    return
  }
  for (let row = 0; row < height; row += 1) {
    for (let column = 0; column < width; column += 1) {
      const target = row * output.stride + x + column
      const source = cdef.data[(y + row) * cdef.stride + x + column] ?? 0
      const scaledSource = source << 4
      const sample = row * width + column
      const projected =
        weight1 * scaledSource +
        weight0 * (radius0 ? (filtered0[sample] ?? 0) : scaledSource) +
        weight2 * (radius1 ? (filtered1[sample] ?? 0) : scaledSource)
      output.data[target] = clip(0, 2 ** bitDepth - 1, round2(projected, 11))
    }
  }
}

const countRestorationUnits = (unitSize: number, planeSize: number): number =>
  Math.max(Math.floor((planeSize + (unitSize >> 1)) / unitSize), 1)

const validateRestorationPlaneState = (
  header: Av1FrameHeader,
  state: Av1RestorationState,
  planeIndex: number,
): void => {
  const plane = state.restoration[planeIndex]
  if (!plane) throw invalidInput('AV1 restoration plane state is missing')
  const unitSize = plane.unitSize
  if (
    !Number.isSafeInteger(unitSize) ||
    unitSize < 32 ||
    unitSize > 256 ||
    (unitSize & (unitSize - 1)) !== 0
  ) {
    throw invalidInput('AV1 restoration unit size is invalid')
  }
  const shiftX = planeIndex === 0 ? 0 : state.chromaShiftX
  const shiftY = planeIndex === 0 ? 0 : state.chromaShiftY
  const planeWidth = Math.ceil(header.upscaledWidth / 2 ** shiftX)
  const planeHeight = Math.ceil(header.frameHeight / 2 ** shiftY)
  const columns = countRestorationUnits(unitSize, planeWidth)
  const rows = countRestorationUnits(unitSize, planeHeight)
  const units = columns * rows
  if (!Number.isSafeInteger(units) || plane.columns !== columns || plane.rows !== rows) {
    throw invalidInput('AV1 restoration unit grid is invalid')
  }
  if (
    plane.types.length !== units ||
    plane.wiener.length !== units * 6 ||
    plane.sgrSets.length !== units ||
    plane.sgrXqd.length !== units * 2
  ) {
    throw invalidInput('AV1 restoration unit state is truncated')
  }
  const frameType = header.restorationTypes[planeIndex] ?? 0
  if (!Number.isSafeInteger(frameType) || frameType < 0 || frameType > 3) {
    throw invalidInput('AV1 restoration frame type is invalid')
  }
  for (let unit = 0; unit < units; unit += 1) {
    const type = plane.types[unit] ?? 0
    if (type > 2 || (type !== 0 && frameType !== 3 && type !== frameType)) {
      throw invalidInput('AV1 restoration unit type is invalid')
    }
    if (type === 1) {
      const offset = unit * 6
      for (const passOffset of [offset, offset + 3]) {
        const first = plane.wiener[passOffset] ?? 0
        const second = plane.wiener[passOffset + 1] ?? 0
        const third = plane.wiener[passOffset + 2] ?? 0
        if (
          (planeIndex === 0 ? first < -5 || first > 10 : first !== 0) ||
          second < -23 ||
          second > 8 ||
          third < -17 ||
          third > 46
        ) {
          throw invalidInput('AV1 Wiener restoration coefficients are invalid')
        }
      }
    } else if (type === 2) {
      const set = plane.sgrSets[unit] ?? 0
      const first = plane.sgrXqd[unit * 2] ?? 0
      const second = plane.sgrXqd[unit * 2 + 1] ?? 0
      const firstRadius = set < 10 || set >= 14
      const secondRadius = set < 14
      if (
        set > 15 ||
        (firstRadius ? first < -96 || first > 31 : first !== 0) ||
        (secondRadius ? second < -32 || second > 95 : second !== 95)
      ) {
        throw invalidInput('AV1 self-guided restoration parameters are invalid')
      }
    }
  }
}

export const validateRestorationState = (
  header: Av1FrameHeader,
  state: Av1RestorationState,
): void => {
  for (let planeIndex = 0; planeIndex < 3; planeIndex += 1) {
    validateRestorationPlaneState(header, state, planeIndex)
  }
}

export type Av1RestorationState = Pick<
  Av1PostFilterState,
  'bitDepth' | 'chromaShiftX' | 'chromaShiftY' | 'restoration'
>

export const createAv1RestorationBandFilter = (
  deblocked: readonly [Av1FilterPlane, Av1FilterPlane, Av1FilterPlane],
  cdef: readonly [Av1FilterPlane, Av1FilterPlane, Av1FilterPlane],
  header: Av1FrameHeader,
  state: Av1RestorationState,
  maxBandHeight = state.bitDepth === 8 ? 8 : 4,
  replayOrigin?: number,
) => {
  const verticalFilter = new Int16Array(7)
  const horizontalFilter = new Int16Array(7)
  let maxTileWidth = 4
  for (let planeIndex = 0; planeIndex < 3; planeIndex += 1) {
    const unit = state.restoration[planeIndex]
    if (!unit || unit.types.length === 0) continue
    const shiftX = planeIndex === 0 ? 0 : state.chromaShiftX
    const planeWidth = Math.ceil(header.upscaledWidth / 2 ** shiftX)
    const lastWidth = planeWidth - (unit.columns - 1) * unit.unitSize
    if (unit.unitSize > maxTileWidth) maxTileWidth = unit.unitSize
    if (lastWidth > maxTileWidth) maxTileWidth = lastWidth
  }
  // Keep high-depth prefix sums and coefficient scratch bounded even
  // for oversized final units. Reuse each gathered halo across 32 columns.
  if (state.bitDepth !== 8) maxTileWidth = 32
  else if (maxBandHeight > 8) maxTileWidth = Math.min(maxTileWidth, 128)
  const windowRows = maxBandHeight + 6
  const windowStride = maxTileWidth + 6
  const byteCdef = cdef.every((plane) => plane.data instanceof Uint8Array)
  const byteWindow = byteCdef && deblocked.every((plane) => plane.data instanceof Uint8Array)
  const window = byteWindow
    ? new Uint8Array(windowStride * windowRows)
    : new Uint16Array(windowStride * windowRows)
  const prefixStride = windowStride + 1
  const useByteMoments = state.bitDepth === 8 && byteCdef
  const momentsLength = useByteMoments ? windowStride : prefixStride * (windowRows + 1)
  const prefixSums = new Int32Array(useByteMoments ? 3 * windowStride : momentsLength)
  const prefixSquares = new Int32Array(useByteMoments ? 4 * windowStride : momentsLength)
  const byteRows = useByteMoments && byteWindow
  const coefficientRows = byteRows ? 4 : maxBandHeight + 2
  const aValues = new Int32Array((maxTileWidth + 2) * coefficientRows)
  const bValues = new Int32Array((maxTileWidth + 2) * coefficientRows)
  const filtered0 = new Int32Array(maxTileWidth * (byteRows ? 2 : maxBandHeight))
  const filtered1 = new Int32Array(useByteMoments ? 0 : maxTileWidth * maxBandHeight)
  // The first Wiener pass clips to [-2048, 6143] for bytes and [0, 32767]
  // for both high-bit-depth paths.
  const intermediate = new Int16Array(maxTileWidth * windowRows)
  return (
    lumaY: number,
    current: readonly [Av1FilterPlane, Av1FilterPlane, Av1FilterPlane],
    left: number,
    right: number,
    bandHeight = maxBandHeight,
    origin = replayOrigin,
  ): void => {
    for (let planeIndex = 0; planeIndex < 3; planeIndex += 1) {
      const plane = cdef[planeIndex]
      const band = current[planeIndex]
      if (!plane || !band?.data.length) continue
      const shiftY = planeIndex === 0 ? 0 : state.chromaShiftY
      const start = (lumaY >> shiftY) * plane.stride
      const length = Math.min(band.data.length, (bandHeight >> shiftY) * plane.stride)
      band.data.set(plane.data.subarray(start, start + length))
    }
    const stripeNumber = Math.floor((lumaY + 8) / 64)
    for (let planeIndex = 0; planeIndex < 3; planeIndex += 1) {
      const unit = state.restoration[planeIndex]
      const deblockedPlane = deblocked[planeIndex]
      const outputPlane = current[planeIndex]
      if (!unit || !deblockedPlane || !outputPlane?.data.length || unit.types.length === 0) continue
      const shiftX = planeIndex === 0 ? 0 : state.chromaShiftX
      const shiftY = planeIndex === 0 ? 0 : state.chromaShiftY
      const plane = cdef[planeIndex]
      if (!plane) continue
      const planeEndX = Math.ceil(header.upscaledWidth / 2 ** shiftX) - 1
      const planeEndY = Math.ceil(header.frameHeight / 2 ** shiftY) - 1
      const y = lumaY >> shiftY
      const height = Math.min(bandHeight >> shiftY, planeEndY - y + 1)
      if (height < 1) continue
      const stripeStartY = (-8 + stripeNumber * 64) >> shiftY
      const stripeEndY = stripeStartY + (64 >> shiftY) - 1
      const firstX = left >> shiftX
      const endX = Math.min(planeEndX + 1, Math.ceil(right / (1 << shiftX)))
      for (let x = firstX; x < endX; ) {
        const unitRow = Math.min(
          unit.rows - 1,
          Math.floor((((origin ?? 0) + lumaY + 8) >> shiftY) / unit.unitSize),
        )
        const unitColumn = Math.min(unit.columns - 1, Math.floor(x / unit.unitSize))
        let unitIndex = unitRow * unit.columns + unitColumn
        if (origin !== undefined) unitIndex %= unit.types.length
        const type = unit.types[unitIndex] ?? 0
        const nextUnitX =
          unitColumn + 1 < unit.columns ? (unitColumn + 1) * unit.unitSize : planeEndX + 1
        const width = Math.min(maxTileWidth, nextUnitX - x, endX - x)
        if (type === 1) {
          restoreWienerBlock(
            deblockedPlane,
            plane,
            outputPlane,
            unit,
            unitIndex,
            x,
            y,
            width,
            height,
            planeEndX,
            planeEndY,
            stripeStartY,
            stripeEndY,
            verticalFilter,
            horizontalFilter,
            intermediate,
            window,
            windowStride,
            state.bitDepth,
          )
        } else if (type === 2) {
          restoreSelfGuidedBlock(
            deblockedPlane,
            plane,
            outputPlane,
            unit,
            unitIndex,
            x,
            y,
            width,
            height,
            planeEndX,
            planeEndY,
            stripeStartY,
            stripeEndY,
            aValues,
            bValues,
            filtered0,
            filtered1,
            window,
            windowStride,
            prefixSums,
            prefixSquares,
            prefixStride,
            state.bitDepth,
          )
        }
        x += width
      }
    }
  }
}

export const applyAv1LoopRestoration = (
  deblocked: readonly [Av1FilterPlane, Av1FilterPlane, Av1FilterPlane],
  cdef: readonly [Av1FilterPlane, Av1FilterPlane, Av1FilterPlane],
  header: Av1FrameHeader,
  state: Av1RestorationState,
): [Av1FilterPlane, Av1FilterPlane, Av1FilterPlane] => {
  validateRestorationState(header, state)
  const bandHeight = state.bitDepth === 8 ? 8 : 4
  const createBand = (plane: Av1FilterPlane, rows: number): Av1FilterPlane => ({
    ...plane,
    data: sampleBuffer(plane.data, plane.stride * rows),
    height: rows,
  })
  // In-place restoration only needs to delay writes for filtered planes.
  const bandForPlane = (index: 0 | 1 | 2): Av1FilterPlane =>
    createBand(
      cdef[index],
      state.restoration[index].types.some(Boolean)
        ? bandHeight >> (index === 0 ? 0 : state.chromaShiftY)
        : 0,
    )
  const createBands = (): [Av1FilterPlane, Av1FilterPlane, Av1FilterPlane] => [
    bandForPlane(0),
    bandForPlane(1),
    bandForPlane(2),
  ]
  let pendingOldest = createBands()
  let pendingNewest = createBands()
  let current = createBands()
  let pendingOldestLumaY = 0
  let pendingNewestLumaY = 0
  let pendingCount = 0
  const commit = (target: Av1FilterPlane, source: Av1FilterPlane, startY: number): void => {
    const rows = Math.min(source.height, target.height - startY)
    const length = rows * target.stride
    target.data.set(source.data.subarray(0, length), startY * target.stride)
  }
  const commitBands = (
    bands: readonly [Av1FilterPlane, Av1FilterPlane, Av1FilterPlane],
    lumaY: number,
  ): void => {
    for (let planeIndex = 0; planeIndex < 3; planeIndex += 1) {
      const plane = cdef[planeIndex]
      const band = bands[planeIndex]
      if (!plane || !band || band.height === 0) continue
      const shiftY = planeIndex === 0 ? 0 : state.chromaShiftY
      commit(plane, band, lumaY >> shiftY)
    }
  }
  const restoreBand = createAv1RestorationBandFilter(deblocked, cdef, header, state)
  for (let lumaY = 0; lumaY < header.frameHeight; lumaY += bandHeight) {
    restoreBand(lumaY, current, 0, header.upscaledWidth)
    if (pendingCount === 2) commitBands(pendingOldest, pendingOldestLumaY)
    const reusable = pendingOldest
    pendingOldest = pendingNewest
    pendingOldestLumaY = pendingNewestLumaY
    pendingNewest = current
    pendingNewestLumaY = lumaY
    current = reusable
    pendingCount = Math.min(2, pendingCount + 1)
  }
  if (pendingCount === 2) commitBands(pendingOldest, pendingOldestLumaY)
  if (pendingCount > 0) commitBands(pendingNewest, pendingNewestLumaY)
  return [cdef[0], cdef[1], cdef[2]]
}

export interface Av1PreRestorationPlanes {
  readonly cdef: [Av1FilterPlane, Av1FilterPlane, Av1FilterPlane]
  readonly deblocked: [Av1FilterPlane, Av1FilterPlane, Av1FilterPlane]
  readonly hasRestoration: boolean
}

export const applyAv1DeblockAndCdef = (
  planes: [Av1FilterPlane, Av1FilterPlane, Av1FilterPlane],
  header: Av1FrameHeader,
  state: Av1PostFilterState,
  immutableRestorationInput = false,
): Av1PreRestorationPlanes => {
  applyAv1LoopFilter(planes, header, state)
  const hasRestoration = state.restoration.some((plane) => plane.types.some((value) => value !== 0))
  const hasCdef = av1HasCdef(header) && state.cdefIndices.some(Boolean)
  // Without CDEF the delayed restoration writes preserve the entire
  // deblocked halo. Super-resolution still consumes a separate row map.
  const deblocked =
    hasRestoration &&
    (hasCdef || (!immutableRestorationInput && header.frameWidth !== header.upscaledWidth))
      ? snapshotRestorationBoundaries(planes, header, state)
      : planes
  const cdef = hasCdef ? applyAv1Cdef(planes, header, state) : planes
  return { cdef, deblocked, hasRestoration }
}

export const applyAv1PostFilters = (
  planes: [Av1FilterPlane, Av1FilterPlane, Av1FilterPlane],
  header: Av1FrameHeader,
  state: Av1PostFilterState,
): [Av1FilterPlane, Av1FilterPlane, Av1FilterPlane] => {
  const filtered = applyAv1DeblockAndCdef(planes, header, state)
  return filtered.hasRestoration
    ? applyAv1LoopRestoration(filtered.deblocked, filtered.cdef, header, state)
    : filtered.cdef
}

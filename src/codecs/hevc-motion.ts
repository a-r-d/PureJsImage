import { invalidInput, unsupportedOperation } from '../errors.ts'
import type { HevcPpsInspection, HevcSliceData, HevcSpsInspection } from './hevc.ts'
import type { DecodedHevcPicture } from './hevc-picture.ts'

/** One vector in quarter-luma units per 4x4 block. Intra blocks have reference index -1. */
export interface HevcMotionField {
  readonly mvX: Int16Array
  readonly mvY: Int16Array
  readonly referenceIndex: Int8Array
  readonly distance: number
}

type MotionSlice = Pick<
  HevcSliceData,
  'temporalMotionVectorPrediction' | 'referenceDelta' | 'maxMergeCandidates'
>

// H.265 fractional sample interpolation filters. The phase is in quarters
// for luma and eighths for 4:2:0 chroma. Each filter sums to 64.
const luma = [
  [0, 0, 0, 64, 0, 0, 0, 0],
  [-1, 4, -10, 58, 17, -5, 1, 0],
  [-1, 4, -11, 40, 40, -11, 4, -1],
  [0, 1, -5, 17, 58, -10, 4, -1],
]
const chroma = [
  [0, 64, 0, 0],
  [-2, 58, 10, -2],
  [-4, 54, 16, -2],
  [-6, 46, 28, -4],
  [-4, 36, 36, -4],
  [-4, 28, 46, -6],
  [-2, 16, 54, -4],
  [-2, 10, 58, -2],
]

const clip = (value: number, maximum: number): number => Math.max(0, Math.min(maximum, value))

// With one L0 reference, both equality and selection need only the two
// signed 16-bit components. Keep candidates packed to avoid per-PU objects.
const vectorAt = (field: HevcMotionField, index: number): number | undefined => {
  if (field.referenceIndex[index] !== 0) return undefined
  return ((field.mvY[index] ?? 0) << 16) | ((field.mvX[index] ?? 0) & 0xffff)
}

const scaleComponent = (component: number, scale: number): number => {
  const value = component * scale
  const rounded = (value + 127 + (value < 0 ? 1 : 0)) >> 8
  return Math.min(32767, Math.max(-32768, rounded))
}

const validatePlanes = (picture: DecodedHevcPicture): void => {
  const samples = picture.width * picture.height
  if (
    picture.y.length !== samples ||
    picture.u.length !== samples / 4 ||
    picture.v.length !== samples / 4
  ) {
    throw invalidInput('HEVC motion plane length is invalid')
  }
}

/** Unweighted P prediction for a single short-term L0 reference. */
export class HevcMotionPredictor implements HevcMotionField {
  readonly mvX: Int16Array
  readonly mvY: Int16Array
  readonly referenceIndex: Int8Array
  readonly distance: number
  readonly field: HevcMotionField
  private readonly reference: DecodedHevcPicture
  private readonly target: DecodedHevcPicture
  private readonly slice: MotionSlice
  private readonly parallelMergeLevel: number
  private readonly log2CtbSize: number
  private readonly stride: number
  private readonly scratch = new Int16Array(64 * (64 + 7))

  constructor(
    reference: DecodedHevcPicture,
    target: DecodedHevcPicture,
    slice: MotionSlice,
    pps: Pick<HevcPpsInspection, 'parallelMergeLevel'>,
    sps: Pick<HevcSpsInspection, 'log2CtbSize'>,
  ) {
    if (
      reference.chromaFormat !== 1 ||
      target.chromaFormat !== 1 ||
      reference.width !== target.width ||
      reference.height !== target.height ||
      reference.bitDepth !== target.bitDepth
    ) {
      throw unsupportedOperation('HEVC P prediction requires matching 4:2:0 pictures')
    }
    validatePlanes(reference)
    validatePlanes(target)
    if (slice.referenceDelta === undefined || slice.referenceDelta >= 0) {
      throw unsupportedOperation('HEVC P prediction requires a preceding short-term reference')
    }
    this.reference = reference
    this.target = target
    this.slice = slice
    this.parallelMergeLevel = pps.parallelMergeLevel
    this.log2CtbSize = sps.log2CtbSize
    this.stride = Math.ceil(target.width / 4)
    const count = this.stride * Math.ceil(target.height / 4)
    this.mvX = new Int16Array(count)
    this.mvY = new Int16Array(count)
    this.referenceIndex = new Int8Array(count).fill(-1)
    this.distance = -slice.referenceDelta
    // Keep only this field on the decoded picture, so a P chain does not
    // retain all of its earlier reference pictures.
    this.field = {
      mvX: this.mvX,
      mvY: this.mvY,
      referenceIndex: this.referenceIndex,
      distance: this.distance,
    }
  }

  private compensate(
    plane: 'y' | 'u' | 'v',
    blockX: number,
    blockY: number,
    blockWidth: number,
    blockHeight: number,
    mvX: number,
    mvY: number,
  ): void {
    const step = plane === 'y' ? 0 : 1
    const reference = this.reference[plane]
    const target = this.target[plane]
    const stride = this.target.width >> step
    const rows = this.target.height >> step
    const bitDepth = this.target.bitDepth
    const x = blockX >> step
    const y = blockY >> step
    const width = blockWidth >> step
    const height = blockHeight >> step
    const scratch = this.scratch
    const precision = 2 + step
    const mask = (1 << precision) - 1
    const phaseX = mvX & mask
    const phaseY = mvY & mask
    const left = x + (mvX >> precision)
    const top = y + (mvY >> precision)
    if (phaseX === 0 && phaseY === 0) {
      const inside = left >= 0 && left + width <= stride
      for (let row = 0; row < height; row++) {
        const from = clip(top + row, rows - 1) * stride
        const to = (y + row) * stride + x
        if (inside) {
          for (let i = 0; i < width; i++) target[to + i] = reference[from + left + i] ?? 0
        } else {
          for (let i = 0; i < width; i++)
            target[to + i] = reference[from + clip(left + i, stride - 1)] ?? 0
        }
      }
      return
    }

    const filters = precision === 2 ? luma : chroma
    const horizontal = filters[phaseX]
    const vertical = filters[phaseY]
    if (!horizontal || !vertical) throw invalidInput('HEVC motion phase is invalid')
    const margin = (horizontal.length >> 1) - 1
    const firstRow = phaseY === 0 ? top : top - margin
    const filterRows = phaseY === 0 ? height : height + vertical.length - 1
    const maximum = (1 << bitDepth) - 1
    // Keep signed, unrounded intermediate results at 14-bit precision until
    // both passes are complete, including overshoot at high contrast edges.
    for (let row = 0; row < filterRows; row++) {
      const from = clip(firstRow + row, rows - 1) * stride
      for (let i = 0; i < width; i++) {
        let sum = 0
        if (phaseX === 0) {
          sum = (reference[from + clip(left + i, stride - 1)] ?? 0) << 6
        } else {
          for (let k = 0; k < horizontal.length; k++) {
            const column = clip(left + i + k - margin, stride - 1)
            sum += (horizontal[k] ?? 0) * (reference[from + column] ?? 0)
          }
        }
        if (phaseY === 0) target[(y + row) * stride + x + i] = clip((sum + 32) >> 6, maximum)
        else scratch[row * width + i] = sum >> (bitDepth - 8)
      }
    }
    if (phaseY === 0) return
    const shift = 20 - bitDepth
    const round = 1 << (shift - 1)
    for (let row = 0; row < height; row++) {
      for (let i = 0; i < width; i++) {
        let sum = 0
        for (let k = 0; k < vertical.length; k++) {
          sum += (vertical[k] ?? 0) * (scratch[(row + k) * width + i] ?? 0)
        }
        target[(y + row) * stride + x + i] = clip((sum + round) >> shift, maximum)
      }
    }
  }

  private neighbor(x: number, y: number): number | undefined {
    if (x < 0 || y < 0 || x >= this.target.width || y >= this.target.height) return undefined
    return vectorAt(this, (y >> 2) * this.stride + (x >> 2))
  }

  private temporal(x: number, y: number, width: number, height: number): number {
    const field = this.reference.motion
    if (!this.slice.temporalMotionVectorPrediction || !field) return 0
    const right = x + width
    const bottom = y + height
    let vector: number | undefined
    // The lower-right candidate may cross a CTB column but not a CTB row.
    // Both candidates address the top-left block of a 16x16 motion region.
    if (
      right < this.target.width &&
      bottom < this.target.height &&
      y >> this.log2CtbSize === bottom >> this.log2CtbSize
    ) {
      vector = vectorAt(field, ((bottom & ~15) >> 2) * this.stride + ((right & ~15) >> 2))
    }
    if (vector === undefined) {
      const centerX = (x + (width >> 1)) & ~15
      const centerY = (y + (height >> 1)) & ~15
      vector = vectorAt(field, (centerY >> 2) * this.stride + (centerX >> 2))
    }
    if (vector === undefined) return 0
    if (this.distance === field.distance) return vector
    const td = Math.min(127, field.distance)
    const tb = Math.min(127, this.distance)
    const reciprocal = Math.trunc((16384 + (td >> 1)) / td)
    const scale = Math.min(4095, (tb * reciprocal + 32) >> 6)
    const scaledX = scaleComponent((vector << 16) >> 16, scale)
    const scaledY = scaleComponent(vector >> 16, scale)
    return (scaledY << 16) | (scaledX & 0xffff)
  }

  private mergeNeighbor(x: number, y: number, nx: number, ny: number): number | undefined {
    const level = this.parallelMergeLevel
    if (nx >> level === x >> level && ny >> level === y >> level) return undefined
    return this.neighbor(nx, ny)
  }

  private merge(
    x: number,
    y: number,
    width: number,
    height: number,
    cuSize: number,
    partIndex: number,
    index: number,
  ): number {
    // Each spatial candidate has its own duplicate checks. For example,
    // B0 may match A1 as long as it differs from B1.
    let count = 0
    const a1 =
      partIndex === 1 && height === cuSize
        ? undefined
        : this.mergeNeighbor(x, y, x - 1, y + height - 1)
    if (a1 !== undefined && count++ === index) return a1
    const b1 =
      partIndex === 1 && width === cuSize
        ? undefined
        : this.mergeNeighbor(x, y, x + width - 1, y - 1)
    if (b1 !== undefined && b1 !== a1 && count++ === index) return b1
    const b0 = this.mergeNeighbor(x, y, x + width, y - 1)
    if (b0 !== undefined && b0 !== b1 && count++ === index) return b0
    const a0 = this.mergeNeighbor(x, y, x - 1, y + height)
    if (a0 !== undefined && a0 !== a1 && count++ === index) return a0
    if (count < 4) {
      const b2 = this.mergeNeighbor(x, y, x - 1, y - 1)
      if (b2 !== undefined && b2 !== a1 && b2 !== b1 && count++ === index) return b2
    }
    return index === count ? this.temporal(x, y, width, height) : 0
  }

  private amvp(x: number, y: number, width: number, height: number, index: number): number {
    const a = this.neighbor(x - 1, y + height) ?? this.neighbor(x - 1, y + height - 1)
    if (a !== undefined && index === 0) return a
    const b =
      this.neighbor(x + width, y - 1) ??
      this.neighbor(x + width - 1, y - 1) ??
      this.neighbor(x - 1, y - 1)
    const count = a === undefined ? 0 : 1
    if (b !== undefined && b !== a) {
      if (index === count) return b
      return this.temporal(x, y, width, height)
    }
    return index === count ? this.temporal(x, y, width, height) : 0
  }

  predict(
    x: number,
    y: number,
    width: number,
    height: number,
    cuX: number,
    cuY: number,
    cuSize: number,
    partIndex: number,
    mergeIdx: number | undefined,
    mvdX: number,
    mvdY: number,
    mvpFlag: number,
  ): void {
    const target = this.target
    if (
      x < 0 ||
      y < 0 ||
      width <= 0 ||
      height <= 0 ||
      width > 64 ||
      height > 64 ||
      x + width > target.width ||
      y + height > target.height ||
      ((x | y | width | height) & 3) !== 0
    ) {
      throw invalidInput('HEVC prediction block is out of range')
    }
    let vector: number
    if (mergeIdx === undefined) {
      vector = this.amvp(x, y, width, height, mvpFlag)
    } else {
      if (mergeIdx < 0 || mergeIdx >= this.slice.maxMergeCandidates) {
        throw invalidInput('HEVC merge index is invalid')
      }
      vector =
        cuSize === 8 && this.parallelMergeLevel > 2
          ? this.merge(cuX, cuY, cuSize, cuSize, cuSize, 0, mergeIdx)
          : this.merge(x, y, width, height, cuSize, partIndex, mergeIdx)
    }
    const dx = ((vector + (mergeIdx === undefined ? mvdX : 0)) << 16) >> 16
    const dy = (((vector >> 16) + (mergeIdx === undefined ? mvdY : 0)) << 16) >> 16
    for (let row = y; row < y + height; row += 4) {
      const start = (row >> 2) * this.stride + (x >> 2)
      const end = start + (width >> 2)
      this.mvX.fill(dx, start, end)
      this.mvY.fill(dy, start, end)
      this.referenceIndex.fill(0, start, end)
    }
    this.compensate('y', x, y, width, height, dx, dy)
    this.compensate('u', x, y, width, height, dx, dy)
    this.compensate('v', x, y, width, height, dx, dy)
  }
}

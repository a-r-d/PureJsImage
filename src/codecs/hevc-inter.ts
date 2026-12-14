import { invalidInput } from '../errors.ts'
import type { HevcSpsInspection } from './hevc.ts'
import type { HevcCabacDecoder } from './hevc-cabac.ts'
import type { HevcCabacContexts } from './hevc-contexts.ts'
import type { HevcDeblockInter } from './hevc-deblock.ts'
import type { HevcMotionPredictor } from './hevc-motion.ts'

interface Partition {
  readonly horizontal: boolean
  readonly firstSize: number
}

const partition = (
  cabac: HevcCabacDecoder,
  contexts: HevcCabacContexts,
  sps: HevcSpsInspection,
  size: number,
): Partition => {
  if (cabac.decodeDecision(contexts.context(contexts.partMode, 0, 'inter partition'))) {
    return { horizontal: false, firstSize: size }
  }
  const horizontal =
    cabac.decodeDecision(contexts.context(contexts.partMode, 1, 'inter partition')) === 1
  const minimum = size === 1 << sps.log2MinCodingBlockSize
  if (
    minimum &&
    !horizontal &&
    size > 8 &&
    !cabac.decodeDecision(contexts.context(contexts.partMode, 2, 'inter partition'))
  ) {
    // Four equal NxN prediction units.
    return { horizontal: false, firstSize: 0 }
  }
  const asymmetric =
    !minimum &&
    sps.adaptiveMotionPrediction &&
    !cabac.decodeDecision(contexts.context(contexts.partMode, 3, 'asymmetric partition'))
  const firstSize = asymmetric ? (cabac.decodeBypass() ? 3 : 1) * (size >> 2) : size >> 1
  return { horizontal, firstSize }
}

const mergeIndex = (
  cabac: HevcCabacDecoder,
  contexts: HevcCabacContexts,
  maximum: number,
): number => {
  if (
    maximum <= 1 ||
    !cabac.decodeDecision(contexts.context(contexts.mergeIndex, 0, 'merge index'))
  )
    return 0
  let index = 1
  while (index + 1 < maximum && cabac.decodeBypass()) index++
  return index
}

// abs_mvd_minus2 uses order-1 Exp-Golomb bypass bins.
const signedDifference = (cabac: HevcCabacDecoder, level: number): number => {
  if (level === 0) return 0
  let magnitude = level
  if (level === 2) {
    let order = 1
    while (cabac.decodeBypass()) {
      if (order >= 15) throw invalidInput('HEVC motion vector difference exceeds 16 bits')
      magnitude += 1 << order
      order++
    }
    magnitude += cabac.decodeBypassBits(order)
  }
  const value = cabac.decodeBypass() ? -magnitude : magnitude
  if (value > 32767 || value < -32768)
    throw invalidInput('HEVC motion vector difference is out of range')
  return value
}

export type HevcInterMode = 'intra' | 'prediction' | 'residual' | 'split-residual'

export const decodeHevcInterUnit = (
  cabac: HevcCabacDecoder,
  contexts: HevcCabacContexts,
  motion: HevcMotionPredictor,
  edges: HevcDeblockInter,
  skip: Uint8Array,
  sps: HevcSpsInspection,
  maxMergeCandidates: number,
  x: number,
  y: number,
  size: number,
): HevcInterMode => {
  const width = Math.ceil(sps.codedWidth / 4)
  const start = (y >> 2) * width + (x >> 2)
  const perRow = size >> 2
  const skippedNeighbors =
    (x > 0 ? (skip[start - 1] ?? 0) : 0) + (y > 0 ? (skip[start - width] ?? 0) : 0)
  const skipped =
    cabac.decodeDecision(contexts.context(contexts.skip, skippedNeighbors, 'CU skip')) === 1
  if (skipped) {
    for (let row = 0; row < perRow; row++) {
      const offset = start + row * width
      skip.fill(1, offset, offset + perRow)
    }
  } else if (
    cabac.decodeDecision(contexts.context(contexts.predictionMode, 0, 'prediction mode'))
  ) {
    return 'intra'
  }
  const { horizontal, firstSize } = skipped
    ? { horizontal: false, firstSize: size }
    : partition(cabac, contexts, sps, size)
  const count = firstSize === size ? 1 : firstSize === 0 ? 4 : 2
  let merged = false
  for (let part = 0; part < count; part++) {
    const extent = part === 0 ? firstSize : size - firstSize
    const half = size >> 1
    const px = count === 4 ? x + (part & 1) * half : !horizontal && part === 1 ? x + firstSize : x
    const py = count === 4 ? y + (part >> 1) * half : horizontal && part === 1 ? y + firstSize : y
    const w = count === 4 ? half : horizontal ? size : extent
    const h = count === 4 ? half : horizontal ? extent : size
    merged =
      skipped || cabac.decodeDecision(contexts.context(contexts.mergeFlag, 0, 'merge flag')) === 1
    if (merged) {
      motion.predict(
        px,
        py,
        w,
        h,
        x,
        y,
        size,
        part,
        mergeIndex(cabac, contexts, maxMergeCandidates),
        0,
        0,
        0,
      )
    } else {
      // One active list-0 reference implies ref_idx_l0 = 0. Both greater-zero
      // flags precede both greater-one flags, then the two signed suffixes.
      const nonzero = contexts.context(contexts.mvd, 0, 'motion difference')
      const greater = contexts.context(contexts.mvd, 1, 'motion difference')
      const dx = cabac.decodeDecision(nonzero)
      const dy = cabac.decodeDecision(nonzero)
      const ax = dx ? 1 + cabac.decodeDecision(greater) : 0
      const ay = dy ? 1 + cabac.decodeDecision(greater) : 0
      const mvdX = signedDifference(cabac, ax)
      const mvdY = signedDifference(cabac, ay)
      const mvp = cabac.decodeDecision(contexts.context(contexts.mvp, 0, 'motion predictor'))
      motion.predict(px, py, w, h, x, y, size, part, undefined, mvdX, mvdY, mvp)
    }
    const offset = (py >> 2) * width + (px >> 2)
    edges.predictionHorizontal.fill(1, offset, offset + (w >> 2))
    for (let i = 0; i < h >> 2; i++) edges.predictionVertical[offset + i * width] = 1
  }
  if (skipped) return 'prediction'
  // A merged 2Nx2N unit with zero residual would have been coded as skip.
  if (
    (count !== 1 || !merged) &&
    !cabac.decodeDecision(contexts.context(contexts.rootCbf, 0, 'root coded block'))
  ) {
    return 'prediction'
  }
  return count === 1 ? 'residual' : 'split-residual'
}

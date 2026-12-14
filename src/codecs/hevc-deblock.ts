import { invalidInput } from '../errors.ts'
import type { HevcMotionField } from './hevc-motion.ts'

const BETA = [
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18,
  20, 22, 24, 26, 28, 30, 32, 34, 36, 38, 40, 42, 44, 46, 48, 50, 52, 54, 56, 58, 60, 62, 64,
] as const

const TC = [
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3,
  3, 3, 4, 4, 4, 5, 5, 6, 6, 7, 8, 9, 10, 11, 13, 14, 16, 18, 20, 22, 24,
] as const

// P pictures have separate transform and prediction boundaries. All maps
// address the same 4x4 luma grid, including the intra blocks of a P slice.
export interface HevcDeblockInter extends Pick<HevcMotionField, 'mvX' | 'mvY' | 'referenceIndex'> {
  readonly lumaCbf: Uint8Array
  readonly predictionHorizontal: Uint8Array
  readonly predictionVertical: Uint8Array
}

export interface HevcDeblockEdges {
  readonly heightIn4x4: number
  readonly horizontal: Uint8Array
  readonly inter?: HevcDeblockInter
  readonly qpMap?: { readonly data: Int8Array; readonly width: number; readonly log2Size: number }
  readonly vertical: Uint8Array
  readonly widthIn4x4: number
}

export interface HevcDeblockOptions {
  readonly betaOffset: number
  readonly bitDepth: 8 | 10
  readonly cbQpOffset: number
  readonly crQpOffset: number
  readonly qp: number
  readonly tcOffset: number
}

const clip = (value: number, minimum: number, maximum: number): number =>
  Math.max(minimum, Math.min(maximum, value))

const planeSample = (plane: Uint16Array, index: number): number => {
  const value = plane[index]
  if (value === undefined) throw invalidInput('HEVC deblocking sample is unavailable')
  return value
}

const CHROMA_QP = [29, 30, 31, 32, 33, 33, 34, 34, 35, 35, 36, 36, 37, 37] as const

const chromaQp = (input: number): number => {
  if (input < 30) return input
  if (input <= 43) return CHROMA_QP[input - 30] ?? input
  return input - 6
}

const pSliceStrength = (
  inter: HevcDeblockInter,
  p: number,
  q: number,
  transformBoundary: boolean,
): 0 | 1 | 2 => {
  const refP = inter.referenceIndex[p]
  const refQ = inter.referenceIndex[q]
  if (refP === -1 || refQ === -1) return 2
  if (transformBoundary && (inter.lumaCbf[p] || inter.lumaCbf[q])) return 1
  // Motion vectors use quarter-luma units. A difference of one full
  // sample in either component is sufficient, regardless of sign.
  if (
    refP !== refQ ||
    Math.abs((inter.mvX[p] ?? 0) - (inter.mvX[q] ?? 0)) >= 4 ||
    Math.abs((inter.mvY[p] ?? 0) - (inter.mvY[q] ?? 0)) >= 4
  )
    return 1
  return 0
}

type Direction = 'horizontal' | 'vertical'

const secondDifference = (plane: Uint16Array, start: number, step: number): number =>
  Math.abs(
    planeSample(plane, start + 2 * step) -
      2 * planeSample(plane, start + step) +
      planeSample(plane, start),
  )

const strongFilterAllowed = (
  plane: Uint16Array,
  index: number,
  step: number,
  dpq: number,
  beta: number,
  tc: number,
): boolean =>
  2 * dpq < beta >> 2 &&
  Math.abs(planeSample(plane, index - 4 * step) - planeSample(plane, index - step)) +
    Math.abs(planeSample(plane, index) - planeSample(plane, index + 3 * step)) <
    beta >> 3 &&
  Math.abs(planeSample(plane, index - step) - planeSample(plane, index)) < (5 * tc + 1) >> 1

const strongSample = (value: number, center: number, tc: number, maximum: number): number =>
  clip(value, Math.max(0, center - 2 * tc), Math.min(maximum, center + 2 * tc))

const filterLumaEdge = (
  plane: Uint16Array,
  width: number,
  edgeX: number,
  edgeY: number,
  direction: Direction,
  beta: number,
  tc: number,
  maximum: number,
): void => {
  // Index q0 directly. The other samples are at fixed offsets across the edge.
  const step = direction === 'vertical' ? 1 : width
  const stride = direction === 'vertical' ? width : 1
  const start = edgeY * width + edgeX
  const end = start + 3 * stride
  const dp0 = secondDifference(plane, start - step, -step)
  const dp3 = secondDifference(plane, end - step, -step)
  const dq0 = secondDifference(plane, start, step)
  const dq3 = secondDifference(plane, end, step)
  const dpq0 = dp0 + dq0
  const dpq3 = dp3 + dq3
  if (dpq0 + dpq3 >= beta) return
  const strong =
    strongFilterAllowed(plane, start, step, dpq0, beta, tc) &&
    strongFilterAllowed(plane, end, step, dpq3, beta, tc)
  const filterP1 = dp0 + dp3 < (beta + (beta >> 1)) >> 3
  const filterQ1 = dq0 + dq3 < (beta + (beta >> 1)) >> 3

  for (let along = 0; along < 4; along += 1) {
    const index = start + stride * along
    const p0 = planeSample(plane, index - step)
    const p1 = planeSample(plane, index - 2 * step)
    const p2 = planeSample(plane, index - 3 * step)
    const q0 = planeSample(plane, index)
    const q1 = planeSample(plane, index + step)
    const q2 = planeSample(plane, index + 2 * step)
    if (strong) {
      const p3 = planeSample(plane, index - 4 * step)
      const q3 = planeSample(plane, index + 3 * step)
      plane[index - step] = strongSample(
        (p2 + 2 * p1 + 2 * p0 + 2 * q0 + q1 + 4) >> 3,
        p0,
        tc,
        maximum,
      )
      plane[index - 2 * step] = strongSample((p2 + p1 + p0 + q0 + 2) >> 2, p1, tc, maximum)
      plane[index - 3 * step] = strongSample(
        (2 * p3 + 3 * p2 + p1 + p0 + q0 + 4) >> 3,
        p2,
        tc,
        maximum,
      )
      plane[index] = strongSample((p1 + 2 * p0 + 2 * q0 + 2 * q1 + q2 + 4) >> 3, q0, tc, maximum)
      plane[index + step] = strongSample((p0 + q0 + q1 + q2 + 2) >> 2, q1, tc, maximum)
      plane[index + 2 * step] = strongSample(
        (p0 + q0 + q1 + 3 * q2 + 2 * q3 + 4) >> 3,
        q2,
        tc,
        maximum,
      )
    } else {
      let delta = (9 * (q0 - p0) - 3 * (q1 - p1) + 8) >> 4
      if (Math.abs(delta) >= tc * 10) continue
      delta = clip(delta, -tc, tc)
      plane[index - step] = clip(p0 + delta, 0, maximum)
      plane[index] = clip(q0 - delta, 0, maximum)
      if (filterP1) {
        const deltaP = clip((((p2 + p0 + 1) >> 1) - p1 + delta) >> 1, -(tc >> 1), tc >> 1)
        plane[index - 2 * step] = clip(p1 + deltaP, 0, maximum)
      }
      if (filterQ1) {
        const deltaQ = clip((((q2 + q0 + 1) >> 1) - q1 - delta) >> 1, -(tc >> 1), tc >> 1)
        plane[index + step] = clip(q1 + deltaQ, 0, maximum)
      }
    }
  }
}

const filterChromaEdge = (
  plane: Uint16Array,
  width: number,
  edgeX: number,
  edgeY: number,
  direction: Direction,
  tc: number,
  maximum: number,
): void => {
  const step = direction === 'vertical' ? 1 : width
  const stride = direction === 'vertical' ? width : 1
  const start = edgeY * width + edgeX
  for (let along = 0; along < 4; along += 1) {
    const index = start + stride * along
    const p0 = planeSample(plane, index - step)
    const p1 = planeSample(plane, index - 2 * step)
    const q0 = planeSample(plane, index)
    const q1 = planeSample(plane, index + step)
    const delta = clip((((q0 - p0) << 2) + p1 - q1 + 4) >> 3, -tc, tc)
    plane[index - step] = clip(p0 + delta, 0, maximum)
    plane[index] = clip(q0 - delta, 0, maximum)
  }
}

export const applyHevcDeblocking = (
  yPlane: Uint16Array,
  uPlane: Uint16Array,
  vPlane: Uint16Array,
  width: number,
  height: number,
  edges: HevcDeblockEdges,
  options: HevcDeblockOptions,
): void => {
  const monochrome = uPlane.length === 0 && vPlane.length === 0
  const fourFourFour = uPlane.length === width * height && vPlane.length === width * height
  const chromaWidth = monochrome ? 0 : fourFourFour ? width : Math.ceil(width / 2)
  const chromaHeight = fourFourFour ? height : Math.ceil(height / 2)
  const inter = edges.inter
  const qpMap = edges.qpMap
  const qpShift = qpMap ? qpMap.log2Size - 2 : 0
  if (
    yPlane.length !== width * height ||
    uPlane.length !== chromaWidth * chromaHeight ||
    vPlane.length !== chromaWidth * chromaHeight ||
    edges.widthIn4x4 !== Math.ceil(width / 4) ||
    edges.heightIn4x4 !== Math.ceil(height / 4) ||
    edges.vertical.length !== edges.widthIn4x4 * edges.heightIn4x4 ||
    edges.horizontal.length !== edges.vertical.length ||
    (qpMap &&
      (qpShift < 1 ||
        qpShift > 4 ||
        qpMap.width !== Math.ceil(width / (1 << qpMap.log2Size)) ||
        qpMap.data.length !== qpMap.width * Math.ceil(height / (1 << qpMap.log2Size)))) ||
    (inter &&
      [
        inter.predictionVertical,
        inter.predictionHorizontal,
        inter.lumaCbf,
        inter.referenceIndex,
        inter.mvX,
        inter.mvY,
      ].some((map) => map.length !== edges.vertical.length))
  ) {
    throw invalidInput('HEVC deblocking geometry is invalid')
  }
  const maximum = (1 << options.bitDepth) - 1
  const shift = options.bitDepth - 8
  const betaFor = (qp: number): number =>
    (BETA[clip(qp + options.betaOffset * 2, 0, 51)] ?? 0) << shift
  const tcFor = (qp: number, strength: 1 | 2): number =>
    (TC[clip(qp + (strength - 1 + options.tcOffset) * 2, 0, 53)] ?? 0) << shift
  const chromaTc = (qp: number, offset: number): number =>
    tcFor(chromaQp(clip(qp + offset, 0, 57)), 2)
  const beta = betaFor(options.qp)
  const tc = tcFor(options.qp, 2)
  const tcCb = chromaTc(options.qp, options.cbQpOffset)
  const tcCr = chromaTc(options.qp, options.crQpOffset)
  const applyDirection = (direction: Direction): void => {
    const map = direction === 'vertical' ? edges.vertical : edges.horizontal
    const prediction =
      direction === 'vertical' ? inter?.predictionVertical : inter?.predictionHorizontal
    const step = direction === 'vertical' ? 1 : edges.widthIn4x4
    const outerLimit = direction === 'vertical' ? width : height
    const innerLimit = direction === 'vertical' ? height : width
    for (let edge = 8; edge < outerLimit; edge += 8) {
      for (let along = 0; along + 3 < innerLimit; along += 4) {
        const unitX = direction === 'vertical' ? edge >>> 2 : along >>> 2
        const unitY = direction === 'vertical' ? along >>> 2 : edge >>> 2
        const q = unitY * edges.widthIn4x4 + unitX
        const transformBoundary = map[q] === 1
        if (!transformBoundary && !prediction?.[q]) continue
        const p = q - step
        const strength = inter ? pSliceStrength(inter, p, q, transformBoundary) : 2
        if (strength === 0) continue
        let qp = options.qp
        if (qpMap) {
          const qIndex = (unitY >> qpShift) * qpMap.width + (unitX >> qpShift)
          const pX = direction === 'vertical' ? unitX - 1 : unitX
          const pY = direction === 'vertical' ? unitY : unitY - 1
          const pIndex = (pY >> qpShift) * qpMap.width + (pX >> qpShift)
          qp = ((qpMap.data[pIndex] ?? 0) + (qpMap.data[qIndex] ?? 0) + 1) >> 1
        }
        const edgeX = direction === 'vertical' ? edge : along
        const edgeY = direction === 'vertical' ? along : edge
        if (
          (direction === 'vertical' && edge + 3 < width) ||
          (direction === 'horizontal' && edge + 3 < height)
        ) {
          const edgeBeta = qpMap ? betaFor(qp) : beta
          const edgeTc = qpMap || inter ? tcFor(qp, strength) : tc
          if (edgeTc && edgeBeta) {
            filterLumaEdge(yPlane, width, edgeX, edgeY, direction, edgeBeta, edgeTc, maximum)
          }
        }
        if (strength !== 2 || monochrome || (edge & 15) !== 0 || (along & 7) !== 0) continue
        const chromaEdgeX = fourFourFour ? edgeX : edgeX >> 1
        const chromaEdgeY = fourFourFour ? edgeY : edgeY >> 1
        const cb = qpMap ? chromaTc(qp, options.cbQpOffset) : tcCb
        const cr = qpMap ? chromaTc(qp, options.crQpOffset) : tcCr
        filterChromaEdge(uPlane, chromaWidth, chromaEdgeX, chromaEdgeY, direction, cb, maximum)
        filterChromaEdge(vPlane, chromaWidth, chromaEdgeX, chromaEdgeY, direction, cr, maximum)
      }
    }
  }
  applyDirection('vertical')
  applyDirection('horizontal')
}

import { invalidInput } from '../errors.ts'
import type { Av1MotionField } from './av1-inter.ts'
import type { Av1AnimationReference, Av1DecodedFrame } from './av1-intra.ts'
import type { Av1FilterPlane } from './av1-post-filter.ts'

// AV1 "Block inter prediction process", Subpel_Filters[6][16][8].
// Every tap is even, so store half the coefficient and subtract one
// rounding bit per pass. Each phase sums to 64.
const filters = Int8Array.from([
  // Regular
  0, 0, 0, 64, 0, 0, 0, 0, 0, 1, -3, 63, 4, -1, 0, 0, 0, 1, -5, 61, 9, -2, 0, 0, 0, 1, -6, 58, 14,
  -4, 1, 0, 0, 1, -7, 55, 19, -5, 1, 0, 0, 1, -7, 51, 24, -6, 1, 0, 0, 1, -8, 47, 29, -6, 1, 0, 0,
  1, -7, 42, 33, -6, 1, 0, 0, 1, -7, 38, 38, -7, 1, 0, 0, 1, -6, 33, 42, -7, 1, 0, 0, 1, -6, 29, 47,
  -8, 1, 0, 0, 1, -6, 24, 51, -7, 1, 0, 0, 1, -5, 19, 55, -7, 1, 0, 0, 1, -4, 14, 58, -6, 1, 0, 0,
  0, -2, 9, 61, -5, 1, 0, 0, 0, -1, 4, 63, -3, 1, 0,
  // Smooth
  0, 0, 0, 64, 0, 0, 0, 0, 0, 1, 14, 31, 17, 1, 0, 0, 0, 0, 13, 31, 18, 2, 0, 0, 0, 0, 11, 31, 20,
  2, 0, 0, 0, 0, 10, 30, 21, 3, 0, 0, 0, 0, 9, 29, 22, 4, 0, 0, 0, 0, 8, 28, 23, 5, 0, 0, 0, -1, 8,
  27, 24, 6, 0, 0, 0, -1, 7, 26, 26, 7, -1, 0, 0, 0, 6, 24, 27, 8, -1, 0, 0, 0, 5, 23, 28, 8, 0, 0,
  0, 0, 4, 22, 29, 9, 0, 0, 0, 0, 3, 21, 30, 10, 0, 0, 0, 0, 2, 20, 31, 11, 0, 0, 0, 0, 2, 18, 31,
  13, 0, 0, 0, 0, 1, 17, 31, 14, 1, 0,
  // Sharp
  0, 0, 0, 64, 0, 0, 0, 0, -1, 1, -3, 63, 4, -1, 1, 0, -1, 3, -6, 62, 8, -3, 2, -1, -1, 4, -9, 60,
  13, -5, 3, -1, -2, 5, -11, 58, 19, -7, 3, -1, -2, 5, -11, 54, 24, -9, 4, -1, -2, 5, -12, 50, 30,
  -10, 4, -1, -2, 5, -12, 45, 35, -11, 5, -1, -2, 6, -12, 40, 40, -12, 6, -2, -1, 5, -11, 35, 45,
  -12, 5, -2, -1, 4, -10, 30, 50, -12, 5, -2, -1, 4, -9, 24, 54, -11, 5, -2, -1, 3, -7, 19, 58, -11,
  5, -2, -1, 3, -5, 13, 60, -9, 4, -1, -1, 2, -3, 8, 62, -6, 3, -1, 0, 1, -1, 4, 63, -3, 1, -1,
  // Bilinear
  0, 0, 0, 64, 0, 0, 0, 0, 0, 0, 0, 60, 4, 0, 0, 0, 0, 0, 0, 56, 8, 0, 0, 0, 0, 0, 0, 52, 12, 0, 0,
  0, 0, 0, 0, 48, 16, 0, 0, 0, 0, 0, 0, 44, 20, 0, 0, 0, 0, 0, 0, 40, 24, 0, 0, 0, 0, 0, 0, 36, 28,
  0, 0, 0, 0, 0, 0, 32, 32, 0, 0, 0, 0, 0, 0, 28, 36, 0, 0, 0, 0, 0, 0, 24, 40, 0, 0, 0, 0, 0, 0,
  20, 44, 0, 0, 0, 0, 0, 0, 16, 48, 0, 0, 0, 0, 0, 0, 12, 52, 0, 0, 0, 0, 0, 0, 8, 56, 0, 0, 0, 0,
  0, 0, 4, 60, 0, 0, 0,
  // Small regular and sharp
  0, 0, 0, 64, 0, 0, 0, 0, 0, 0, -2, 63, 4, -1, 0, 0, 0, 0, -4, 61, 9, -2, 0, 0, 0, 0, -5, 58, 14,
  -3, 0, 0, 0, 0, -6, 55, 19, -4, 0, 0, 0, 0, -6, 51, 24, -5, 0, 0, 0, 0, -7, 47, 29, -5, 0, 0, 0,
  0, -6, 42, 33, -5, 0, 0, 0, 0, -6, 38, 38, -6, 0, 0, 0, 0, -5, 33, 42, -6, 0, 0, 0, 0, -5, 29, 47,
  -7, 0, 0, 0, 0, -5, 24, 51, -6, 0, 0, 0, 0, -4, 19, 55, -6, 0, 0, 0, 0, -3, 14, 58, -5, 0, 0, 0,
  0, -2, 9, 61, -4, 0, 0, 0, 0, -1, 4, 63, -2, 0, 0,
  // Small smooth
  0, 0, 0, 64, 0, 0, 0, 0, 0, 0, 15, 31, 17, 1, 0, 0, 0, 0, 13, 31, 18, 2, 0, 0, 0, 0, 11, 31, 20,
  2, 0, 0, 0, 0, 10, 30, 21, 3, 0, 0, 0, 0, 9, 29, 22, 4, 0, 0, 0, 0, 8, 28, 23, 5, 0, 0, 0, 0, 7,
  27, 24, 6, 0, 0, 0, 0, 6, 26, 26, 6, 0, 0, 0, 0, 6, 24, 27, 7, 0, 0, 0, 0, 5, 23, 28, 8, 0, 0, 0,
  0, 4, 22, 29, 9, 0, 0, 0, 0, 3, 21, 30, 10, 0, 0, 0, 0, 2, 20, 31, 11, 0, 0, 0, 0, 2, 18, 31, 13,
  0, 0, 0, 0, 1, 17, 31, 15, 0, 0,
])

const filterOffset = (family: number, phase: number, size: number): number => {
  if (!phase) return 0
  if (!Number.isInteger(family) || family < 0 || family > 3)
    throw invalidInput('AV1 interpolation filter is invalid')
  const index = size <= 4 && family !== 3 ? (family === 1 ? 5 : 4) : family
  return (index * 16 + phase) * 8
}

// Translation needs eight rows of up to 128 samples, warping needs 15
// rows of eight. Both kernels consume this scratch synchronously.
const horizontal = new Int16Array(128 * 8)

const validateBlock = (
  dest: Av1FilterPlane,
  reference: Uint8Array | Uint16Array,
  stride: number,
  width: number,
  height: number,
  x: number,
  y: number,
  w: number,
  h: number,
): void => {
  if (
    w < 1 ||
    h < 1 ||
    w > 128 ||
    h > 128 ||
    x < 0 ||
    y < 0 ||
    width < 1 ||
    height < 1 ||
    stride < width ||
    dest.stride < dest.width ||
    (dest.height - 1) * dest.stride + dest.width > dest.data.length ||
    (height - 1) * stride + width > reference.length
  )
    throw invalidInput('Invalid AV1 inter prediction plane or block dimensions')
}

export const predictAv1InterPlane = (
  dest: Av1FilterPlane,
  reference: Uint8Array | Uint16Array,
  stride: number,
  width: number,
  height: number,
  x: number,
  y: number,
  w: number,
  h: number,
  motionX: number,
  motionY: number,
  shiftX: number,
  shiftY: number,
  filterX: number,
  filterY: number,
  bitDepth: number,
  local = false,
  first?: Int32Array,
  weight = 0,
  mask?: Uint8Array,
  differenceSign = -1,
): void => {
  validateBlock(dest, reference, stride, width, height, x, y, w, h)
  // Motion is measured in eighths of a luma sample. The low four
  // bits give the plane phase, including for negative displacements.
  const dx = motionX << (1 - shiftX)
  const dy = motionY << (1 - shiftY)
  const left = x + (dx >> 4)
  const top = y + (dy >> 4)
  const phaseX = dx & 15
  const phaseY = dy & 15
  const outX = local ? 0 : x
  const outY = local ? 0 : y
  const columns = Math.min(w, dest.width - outX)
  const rows = Math.min(h, dest.height - outY)
  const lastX = width - 1
  const lastY = height - 1
  if (!phaseX && !phaseY && !first) {
    for (let row = 0; row < rows; row++) {
      const src = Math.max(0, Math.min(lastY, top + row)) * stride
      const out = (outY + row) * dest.stride + outX
      for (let col = 0; col < columns; col++) {
        dest.data[out + col] = reference[src + Math.max(0, Math.min(lastX, left + col))] ?? 0
      }
    }
    return
  }
  const fx = filterOffset(filterX, phaseX, w)
  const fy = filterOffset(filterY, phaseY, h)
  const roundX = bitDepth === 12 ? 4 : 2
  // Compound predictors preserve four fractional bits (two at 12bpc)
  // and negative filter overshoot through the final weighted rounding.
  const roundY = first ? 6 : 12 - roundX
  const postRound = 12 - roundX - roundY
  const differenceShift = bitDepth - 8 + postRound
  const differenceBias = 1 << Math.max(0, differenceShift - 1)
  const finalShift = 6 + postRound
  const finalBias = 1 << (finalShift - 1)
  const biasX = 1 << (roundX - 1)
  const biasY = 1 << (roundY - 1)
  const maxSample = (1 << bitDepth) - 1
  // An integer axis has a single nonzero tap at index 3. Keep its
  // rounding step, since each pass rounds independently.
  const xFirst = phaseX ? 0 : 3
  const xEnd = phaseX ? 8 : 4
  const yFirst = phaseY ? 0 : 3
  const yEnd = phaseY ? 8 : 4
  for (let line = yFirst; line < rows + yEnd - 1; line++) {
    const src = Math.max(0, Math.min(lastY, top + line - 3)) * stride
    const slot = (line & 7) * 128
    for (let col = 0; col < columns; col++) {
      const origin = left + col - 3
      let sum = biasX
      for (let tap = xFirst; tap < xEnd; tap++) {
        const sample = reference[src + Math.max(0, Math.min(lastX, origin + tap))] ?? 0
        sum += sample * (filters[fx + tap] ?? 0)
      }
      horizontal[slot + col] = sum >> roundX
    }
    const row = line - (yEnd - 1)
    if (row < 0) continue
    const out = (outY + row) * dest.stride + outX
    for (let col = 0; col < columns; col++) {
      let sum = biasY
      for (let tap = yFirst; tap < yEnd; tap++) {
        const sample = horizontal[((row + tap) & 7) * 128 + col] ?? 0
        sum += sample * (filters[fy + tap] ?? 0)
      }
      let value = sum >> roundY
      if (first) {
        const idx = row * 128 + col
        if (weight === 0) {
          first[idx] = value
          continue
        }
        const a = first[idx] ?? 0
        let m = weight * 4
        if (mask) {
          if (differenceSign !== -1) {
            const diff = (Math.abs(a - value) + differenceBias) >> differenceShift
            const raw = Math.min(64, 38 + (diff >> 4))
            m = differenceSign ? 64 - raw : raw
            mask[idx] = m
          } else {
            const pos = (row << shiftY) * 128 + (col << shiftX)
            m = mask[pos] ?? 0
            if (shiftX) {
              m += mask[pos + 1] ?? 0
              if (shiftY) m = (m + (mask[pos + 128] ?? 0) + (mask[pos + 129] ?? 0) + 2) >> 2
              else m = (m + 1) >> 1
            }
          }
        }
        value = (a * m + value * (64 - m) + finalBias) >> finalShift
      }
      dest.data[out + col] = Math.max(0, Math.min(maxSample, value))
    }
  }
}

// AV1 section 7.11.3.5, Warped_Filters. The outer phases cover the
// extra sample either side of an 8x8 section introduced by shear.
const warpedFilters = Int8Array.from([
  // Phases 0 through 63
  0, 0, 127, 1, 0, 0, 0, 0, 0, -1, 127, 2, 0, 0, 0, 0, 1, -3, 127, 4, -1, 0, 0, 0, 1, -4, 126, 6,
  -2, 1, 0, 0, 1, -5, 126, 8, -3, 1, 0, 0, 1, -6, 125, 11, -4, 1, 0, 0, 1, -7, 124, 13, -4, 1, 0, 0,
  2, -8, 123, 15, -5, 1, 0, 0, 2, -9, 122, 18, -6, 1, 0, 0, 2, -10, 121, 20, -6, 1, 0, 0, 2, -11,
  120, 22, -7, 2, 0, 0, 2, -12, 119, 25, -8, 2, 0, 0, 3, -13, 117, 27, -8, 2, 0, 0, 3, -13, 116, 29,
  -9, 2, 0, 0, 3, -14, 114, 32, -10, 3, 0, 0, 3, -15, 113, 35, -10, 2, 0, 0, 3, -15, 111, 37, -11,
  3, 0, 0, 3, -16, 109, 40, -11, 3, 0, 0, 3, -16, 108, 42, -12, 3, 0, 0, 4, -17, 106, 45, -13, 3, 0,
  0, 4, -17, 104, 47, -13, 3, 0, 0, 4, -17, 102, 50, -14, 3, 0, 0, 4, -17, 100, 52, -14, 3, 0, 0, 4,
  -18, 98, 55, -15, 4, 0, 0, 4, -18, 96, 58, -15, 3, 0, 0, 4, -18, 94, 60, -16, 4, 0, 0, 4, -18, 91,
  63, -16, 4, 0, 0, 4, -18, 89, 65, -16, 4, 0, 0, 4, -18, 87, 68, -17, 4, 0, 0, 4, -18, 85, 70, -17,
  4, 0, 0, 4, -18, 82, 73, -17, 4, 0, 0, 4, -18, 80, 75, -17, 4, 0, 0, 4, -18, 78, 78, -18, 4, 0, 0,
  4, -17, 75, 80, -18, 4, 0, 0, 4, -17, 73, 82, -18, 4, 0, 0, 4, -17, 70, 85, -18, 4, 0, 0, 4, -17,
  68, 87, -18, 4, 0, 0, 4, -16, 65, 89, -18, 4, 0, 0, 4, -16, 63, 91, -18, 4, 0, 0, 4, -16, 60, 94,
  -18, 4, 0, 0, 3, -15, 58, 96, -18, 4, 0, 0, 4, -15, 55, 98, -18, 4, 0, 0, 3, -14, 52, 100, -17, 4,
  0, 0, 3, -14, 50, 102, -17, 4, 0, 0, 3, -13, 47, 104, -17, 4, 0, 0, 3, -13, 45, 106, -17, 4, 0, 0,
  3, -12, 42, 108, -16, 3, 0, 0, 3, -11, 40, 109, -16, 3, 0, 0, 3, -11, 37, 111, -15, 3, 0, 0, 2,
  -10, 35, 113, -15, 3, 0, 0, 3, -10, 32, 114, -14, 3, 0, 0, 2, -9, 29, 116, -13, 3, 0, 0, 2, -8,
  27, 117, -13, 3, 0, 0, 2, -8, 25, 119, -12, 2, 0, 0, 2, -7, 22, 120, -11, 2, 0, 0, 1, -6, 20, 121,
  -10, 2, 0, 0, 1, -6, 18, 122, -9, 2, 0, 0, 1, -5, 15, 123, -8, 2, 0, 0, 1, -4, 13, 124, -7, 1, 0,
  0, 1, -4, 11, 125, -6, 1, 0, 0, 1, -3, 8, 126, -5, 1, 0, 0, 1, -2, 6, 126, -4, 1, 0, 0, 0, -1, 4,
  127, -3, 1, 0, 0, 0, 0, 2, 127, -1, 0, 0, 0,
  // Phases 64 through 127
  0, 0, 0, 127, 1, 0, 0, 0, 0, 0, -1, 127, 2, 0, 0, 0, 0, 1, -3, 127, 4, -2, 1, 0, 0, 1, -5, 127, 6,
  -2, 1, 0, 0, 2, -6, 126, 8, -3, 1, 0, -1, 2, -7, 126, 11, -4, 2, -1, -1, 3, -8, 125, 13, -5, 2,
  -1, -1, 3, -10, 124, 16, -6, 3, -1, -1, 4, -11, 123, 18, -7, 3, -1, -1, 4, -12, 122, 20, -7, 3,
  -1, -1, 4, -13, 121, 23, -8, 3, -1, -2, 5, -14, 120, 25, -9, 4, -1, -1, 5, -15, 119, 27, -10, 4,
  -1, -1, 5, -16, 118, 30, -11, 4, -1, -2, 6, -17, 116, 33, -12, 5, -1, -2, 6, -17, 114, 35, -12, 5,
  -1, -2, 6, -18, 113, 38, -13, 5, -1, -2, 7, -19, 111, 41, -14, 6, -2, -2, 7, -19, 110, 43, -15, 6,
  -2, -2, 7, -20, 108, 46, -15, 6, -2, -2, 7, -20, 106, 49, -16, 6, -2, -2, 7, -21, 104, 51, -16, 7,
  -2, -2, 7, -21, 102, 54, -17, 7, -2, -2, 8, -21, 100, 56, -18, 7, -2, -2, 8, -22, 98, 59, -18, 7,
  -2, -2, 8, -22, 96, 62, -19, 7, -2, -2, 8, -22, 94, 64, -19, 7, -2, -2, 8, -22, 91, 67, -20, 8,
  -2, -2, 8, -22, 89, 69, -20, 8, -2, -2, 8, -22, 87, 72, -21, 8, -2, -2, 8, -21, 84, 74, -21, 8,
  -2, -2, 8, -22, 82, 77, -21, 8, -2, -2, 8, -21, 79, 79, -21, 8, -2, -2, 8, -21, 77, 82, -22, 8,
  -2, -2, 8, -21, 74, 84, -21, 8, -2, -2, 8, -21, 72, 87, -22, 8, -2, -2, 8, -20, 69, 89, -22, 8,
  -2, -2, 8, -20, 67, 91, -22, 8, -2, -2, 7, -19, 64, 94, -22, 8, -2, -2, 7, -19, 62, 96, -22, 8,
  -2, -2, 7, -18, 59, 98, -22, 8, -2, -2, 7, -18, 56, 100, -21, 8, -2, -2, 7, -17, 54, 102, -21, 7,
  -2, -2, 7, -16, 51, 104, -21, 7, -2, -2, 6, -16, 49, 106, -20, 7, -2, -2, 6, -15, 46, 108, -20, 7,
  -2, -2, 6, -15, 43, 110, -19, 7, -2, -2, 6, -14, 41, 111, -19, 7, -2, -1, 5, -13, 38, 113, -18, 6,
  -2, -1, 5, -12, 35, 114, -17, 6, -2, -1, 5, -12, 33, 116, -17, 6, -2, -1, 4, -11, 30, 118, -16, 5,
  -1, -1, 4, -10, 27, 119, -15, 5, -1, -1, 4, -9, 25, 120, -14, 5, -2, -1, 3, -8, 23, 121, -13, 4,
  -1, -1, 3, -7, 20, 122, -12, 4, -1, -1, 3, -7, 18, 123, -11, 4, -1, -1, 3, -6, 16, 124, -10, 3,
  -1, -1, 2, -5, 13, 125, -8, 3, -1, -1, 2, -4, 11, 126, -7, 2, -1, 0, 1, -3, 8, 126, -6, 2, 0, 0,
  1, -2, 6, 127, -5, 1, 0, 0, 1, -2, 4, 127, -3, 1, 0, 0, 0, 0, 2, 127, -1, 0, 0,
  // Phases 128 through 192
  0, 0, 0, 1, 127, 0, 0, 0, 0, 0, 0, -1, 127, 2, 0, 0, 0, 0, 1, -3, 127, 4, -1, 0, 0, 0, 1, -4, 126,
  6, -2, 1, 0, 0, 1, -5, 126, 8, -3, 1, 0, 0, 1, -6, 125, 11, -4, 1, 0, 0, 1, -7, 124, 13, -4, 1, 0,
  0, 2, -8, 123, 15, -5, 1, 0, 0, 2, -9, 122, 18, -6, 1, 0, 0, 2, -10, 121, 20, -6, 1, 0, 0, 2, -11,
  120, 22, -7, 2, 0, 0, 2, -12, 119, 25, -8, 2, 0, 0, 3, -13, 117, 27, -8, 2, 0, 0, 3, -13, 116, 29,
  -9, 2, 0, 0, 3, -14, 114, 32, -10, 3, 0, 0, 3, -15, 113, 35, -10, 2, 0, 0, 3, -15, 111, 37, -11,
  3, 0, 0, 3, -16, 109, 40, -11, 3, 0, 0, 3, -16, 108, 42, -12, 3, 0, 0, 4, -17, 106, 45, -13, 3, 0,
  0, 4, -17, 104, 47, -13, 3, 0, 0, 4, -17, 102, 50, -14, 3, 0, 0, 4, -17, 100, 52, -14, 3, 0, 0, 4,
  -18, 98, 55, -15, 4, 0, 0, 4, -18, 96, 58, -15, 3, 0, 0, 4, -18, 94, 60, -16, 4, 0, 0, 4, -18, 91,
  63, -16, 4, 0, 0, 4, -18, 89, 65, -16, 4, 0, 0, 4, -18, 87, 68, -17, 4, 0, 0, 4, -18, 85, 70, -17,
  4, 0, 0, 4, -18, 82, 73, -17, 4, 0, 0, 4, -18, 80, 75, -17, 4, 0, 0, 4, -18, 78, 78, -18, 4, 0, 0,
  4, -17, 75, 80, -18, 4, 0, 0, 4, -17, 73, 82, -18, 4, 0, 0, 4, -17, 70, 85, -18, 4, 0, 0, 4, -17,
  68, 87, -18, 4, 0, 0, 4, -16, 65, 89, -18, 4, 0, 0, 4, -16, 63, 91, -18, 4, 0, 0, 4, -16, 60, 94,
  -18, 4, 0, 0, 3, -15, 58, 96, -18, 4, 0, 0, 4, -15, 55, 98, -18, 4, 0, 0, 3, -14, 52, 100, -17, 4,
  0, 0, 3, -14, 50, 102, -17, 4, 0, 0, 3, -13, 47, 104, -17, 4, 0, 0, 3, -13, 45, 106, -17, 4, 0, 0,
  3, -12, 42, 108, -16, 3, 0, 0, 3, -11, 40, 109, -16, 3, 0, 0, 3, -11, 37, 111, -15, 3, 0, 0, 2,
  -10, 35, 113, -15, 3, 0, 0, 3, -10, 32, 114, -14, 3, 0, 0, 2, -9, 29, 116, -13, 3, 0, 0, 2, -8,
  27, 117, -13, 3, 0, 0, 2, -8, 25, 119, -12, 2, 0, 0, 2, -7, 22, 120, -11, 2, 0, 0, 1, -6, 20, 121,
  -10, 2, 0, 0, 1, -6, 18, 122, -9, 2, 0, 0, 1, -5, 15, 123, -8, 2, 0, 0, 1, -4, 13, 124, -7, 1, 0,
  0, 1, -4, 11, 125, -6, 1, 0, 0, 1, -3, 8, 126, -5, 1, 0, 0, 1, -2, 6, 126, -4, 1, 0, 0, 0, -1, 4,
  127, -3, 1, 0, 0, 0, 0, 2, 127, -1, 0, 0, 0, 0, 0, 2, 127, -1, 0,
])

export interface Av1Warp {
  readonly params: Int32Array
  readonly alpha: number
  readonly beta: number
  readonly gamma: number
  readonly delta: number
}

export const predictAv1WarpPlane = (
  dest: Av1FilterPlane,
  reference: Uint8Array | Uint16Array,
  stride: number,
  width: number,
  height: number,
  x: number,
  y: number,
  w: number,
  h: number,
  shiftX: number,
  shiftY: number,
  bitDepth: number,
  warp: Av1Warp,
): void => {
  validateBlock(dest, reference, stride, width, height, x, y, w, h)
  const { params, alpha, beta, gamma, delta } = warp
  if (
    params.length < 6 ||
    4 * Math.abs(alpha) + 7 * Math.abs(beta) >= 65536 ||
    4 * Math.abs(gamma) + 4 * Math.abs(delta) >= 65536
  )
    throw invalidInput('AV1 affine shear is out of range')
  const roundX = bitDepth === 12 ? 5 : 3
  const roundY = 14 - roundX
  const biasX = 1 << (roundX - 1)
  const biasY = 1 << (roundY - 1)
  const maximum = (1 << bitDepth) - 1
  const right = Math.min(dest.width, x + w)
  const bottom = Math.min(dest.height, y + h)
  for (let by = y; by < bottom; by += 8) {
    for (let bx = x; bx < right; bx += 8) {
      // Project each section's center into the reference in Q16 luma
      // coordinates. A legal frame position can exceed a signed 32-bit shift.
      const cx = (bx + 4) << shiftX
      const cy = (by + 4) << shiftY
      const dx = Math.floor(
        ((params[2] ?? 0) * cx + (params[3] ?? 0) * cy + (params[0] ?? 0)) / (1 << shiftX),
      )
      const dy = Math.floor(
        ((params[4] ?? 0) * cx + (params[5] ?? 0) * cy + (params[1] ?? 0)) / (1 << shiftY),
      )
      const centerX = Math.floor(dx / 65536)
      const centerY = Math.floor(dy / 65536)
      const phaseX = dx & 65535
      const phaseY = dy & 65535
      const columns = Math.min(8, right - bx)
      const rows = Math.min(8, bottom - by)
      // The horizontal scratch holds at most fifteen rows of eight samples.
      for (let row = 0; row < rows + 7; row++) {
        const src = Math.max(0, Math.min(height - 1, centerY + row - 7)) * stride
        const rowPhase = phaseX + beta * (row - 7)
        for (let col = 0; col < columns; col++) {
          const phase = 64 + ((rowPhase + alpha * (col - 4) + 512) >> 10)
          const origin = centerX + col - 7
          let sum = biasX
          for (let tap = 0; tap < 8; tap++) {
            const sample = reference[src + Math.max(0, Math.min(width - 1, origin + tap))] ?? 0
            sum += sample * (warpedFilters[phase * 8 + tap] ?? 0)
          }
          horizontal[row * 8 + col] = sum >> roundX
        }
      }
      for (let row = 0; row < rows; row++) {
        const out = (by + row) * dest.stride + bx
        const rowPhase = phaseY + delta * (row - 4)
        for (let col = 0; col < columns; col++) {
          const phase = 64 + ((rowPhase + gamma * (col - 4) + 512) >> 10)
          let sum = biasY
          for (let tap = 0; tap < 8; tap++) {
            const sample = horizontal[(row + tap) * 8 + col] ?? 0
            sum += sample * (warpedFilters[phase * 8 + tap] ?? 0)
          }
          dest.data[out + col] = Math.max(0, Math.min(maximum, sum >> roundY))
        }
      }
    }
  }
}

// Both sub-8x8 chroma and overlap strips reuse the neighbor's first
// motion vector and interpolation filters. Its reference may have a
// different resolution than the current block's reference.
export const predictAv1Neighbor = (
  dest: Av1FilterPlane,
  plane: number,
  frame: Av1DecodedFrame,
  frameWidth: number,
  frameHeight: number,
  x: number,
  y: number,
  w: number,
  h: number,
  motionX: number,
  motionY: number,
  shiftX: number,
  shiftY: number,
  info: number,
  bitDepth: number,
  local = false,
): void => {
  const src = plane === 0 ? frame.y : plane === 1 ? frame.u : frame.v
  const stride = plane ? frame.chromaStride : frame.yStride
  const width = plane ? frame.chromaWidth : frame.width
  const height = plane ? frame.chromaHeight : frame.height
  const filterX = (info >> 12) & 3,
    filterY = (info >> 10) & 3
  if (frame.width !== frameWidth || frame.height !== frameHeight) {
    predictAv1ScaledPlane(
      dest,
      src,
      stride,
      width,
      height,
      x,
      y,
      w,
      h,
      motionX,
      motionY,
      shiftX,
      shiftY,
      filterX,
      filterY,
      bitDepth,
      frame.width,
      frame.height,
      frameWidth,
      frameHeight,
      local,
    )
  } else {
    predictAv1InterPlane(
      dest,
      src,
      stride,
      width,
      height,
      x,
      y,
      w,
      h,
      motionX,
      motionY,
      shiftX,
      shiftY,
      filterX,
      filterY,
      bitDepth,
      local,
    )
  }
}

// AV1 7.11.3.9. Each neighbor contributes at most a 64x32 or 32x64
// strip. The two passes share the same synchronous prediction scratch.
const overlapData = new Uint16Array(64 * 32)
const overlapTop = { data: overlapData, width: 64, height: 32, stride: 64 }
const overlapLeft = { data: overlapData, width: 32, height: 64, stride: 32 }
const overlapMasks = [
  Uint8Array.of(45, 64),
  Uint8Array.of(39, 50, 59, 64),
  Uint8Array.of(36, 42, 48, 53, 57, 61, 64, 64),
  Uint8Array.of(34, 37, 40, 43, 46, 49, 52, 54, 56, 58, 60, 61, 64, 64, 64, 64),
  Uint8Array.from([
    33, 35, 36, 38, 40, 41, 43, 44, 45, 47, 48, 50, 51, 52, 53, 55, 56, 57, 58, 59, 60, 60, 61, 62,
    64, 64, 64, 64, 64, 64, 64, 64,
  ]),
]

export const blendAv1Overlap = (
  dest: Av1FilterPlane,
  plane: number,
  motion: Av1MotionField,
  slots: readonly number[],
  references: readonly (Av1AnimationReference | undefined)[],
  x: number,
  y: number,
  w: number,
  h: number,
  shiftX: number,
  shiftY: number,
  bitDepth: number,
  frameWidth: number,
  frameHeight: number,
): void => {
  const cx = (x << shiftX) >> 3
  const cy = (y << shiftY) >> 3
  for (let pass = 0; pass < 2; pass++) {
    const above = pass === 0
    // The three plane sizes below BLOCK_8X8 (4x4, 4x8, 8x4)
    // only blend from the left.
    if (above ? cy === 0 || w * h < 64 : cx === 0) continue
    const scratch = above ? overlapTop : overlapLeft
    const length = above ? w << shiftX : h << shiftY
    const limit = Math.min(4, Math.log2(length) - 2)
    const depth = above ? Math.min(h >> 1, 32 >> shiftY) : Math.min(w >> 1, 32 >> shiftX)
    const mask = overlapMasks[Math.log2(depth) - 1]
    if (!mask) throw invalidInput('Invalid AV1 overlap depth')
    let count = 0
    let offset = 0
    while (count < limit && offset < length) {
      const col = cx + (above ? offset >> 3 : -1)
      const row = cy + (above ? -1 : offset >> 3)
      const index = row * motion.stride + col
      if (col >= motion.stride || index >= motion.cells.length) break
      const info = motion.cells[index] ?? 0
      const ref = info & 7
      const step = Math.max(8, Math.min(64, 4 << ((info >> (above ? 4 : 7)) & 7)))
      const px = x + (above ? offset >> shiftX : 0)
      const py = y + (above ? 0 : offset >> shiftY)
      offset += step
      if (!ref) continue
      count++
      const slot = slots[ref - 1]
      const frame = slot === undefined ? undefined : references[slot]?.decoded
      if (!frame) throw invalidInput('Missing AV1 overlap reference')
      const width = above ? Math.min(w, step >> shiftX) : depth
      const height = above ? depth : Math.min(h, step >> shiftY)
      predictAv1Neighbor(
        scratch,
        plane,
        frame,
        frameWidth,
        frameHeight,
        px,
        py,
        width,
        height,
        motion.x[index] ?? 0,
        motion.y[index] ?? 0,
        shiftX,
        shiftY,
        info,
        bitDepth,
        true,
      )
      const rows = Math.min(height, dest.height - py),
        columns = Math.min(width, dest.width - px)
      for (let r = 0; r < rows; r++) {
        const out = (py + r) * dest.stride + px
        for (let c = 0; c < columns; c++) {
          const weight = mask[above ? r : c] ?? 64
          dest.data[out + c] =
            (weight * (dest.data[out + c] ?? 0) +
              (64 - weight) * (overlapData[r * scratch.stride + c] ?? 0) +
              32) >>
            6
        }
      }
    }
  }
}

// AV1 section 7.11.3.3. Scale the center of the first sample in Q18,
// then round to Q10 with a half-phase offset for filter selection.
// The product can exceed 32 bits even at ordinary image dimensions.
const scaledStart = (position: number, motion: number, shift: number, scale: number): number => {
  const origin = position * 16 + (motion << (1 - shift)) + 8
  const projected = origin * scale - 8 * 16384
  return Math.sign(projected) * Math.round(Math.abs(projected) / 256) + 32
}

const scaledColumns = new Int32Array(128)
const scaledFilters = new Uint16Array(128)

export const predictAv1ScaledPlane = (
  dest: Av1FilterPlane,
  reference: Uint8Array | Uint16Array,
  stride: number,
  width: number,
  height: number,
  x: number,
  y: number,
  w: number,
  h: number,
  motionX: number,
  motionY: number,
  shiftX: number,
  shiftY: number,
  filterX: number,
  filterY: number,
  bitDepth: number,
  referenceWidth: number,
  referenceHeight: number,
  frameWidth: number,
  frameHeight: number,
  local = false,
): void => {
  validateBlock(dest, reference, stride, width, height, x, y, w, h)
  const scaleX = Math.round((referenceWidth * 16384) / frameWidth)
  const scaleY = Math.round((referenceHeight * 16384) / frameHeight)
  const startX = scaledStart(x, motionX, shiftX, scaleX)
  const startY = scaledStart(y, motionY, shiftY, scaleY)
  const stepX = (scaleX + 8) >> 4
  const stepY = (scaleY + 8) >> 4
  const dx = local ? 0 : x,
    dy = local ? 0 : y
  const columns = Math.min(w, dest.width - dx)
  const rows = Math.min(h, dest.height - dy)
  const roundX = bitDepth === 12 ? 4 : 2
  const roundY = 12 - roundX
  const biasX = 1 << (roundX - 1)
  const biasY = 1 << (roundY - 1)
  const maxSample = (1 << bitDepth) - 1
  for (let col = 0; col < columns; col++) {
    const position = startX + col * stepX
    scaledColumns[col] = (position >> 10) - 3
    scaledFilters[col] = filterOffset(filterX, (position >> 6) & 15, w)
  }
  // Reuse the translation ring. A magnified reference often advances
  // by less than one source row per output row.
  let next = startY >> 10
  for (let row = 0; row < rows; row++) {
    const position = startY + row * stepY
    const top = position >> 10
    const fy = filterOffset(filterY, (position >> 6) & 15, h)
    for (; next < top + 8; next++) {
      const src = Math.max(0, Math.min(height - 1, next - 3)) * stride
      const slot = (next & 7) * 128
      for (let col = 0; col < columns; col++) {
        const origin = scaledColumns[col] ?? 0
        const fx = scaledFilters[col] ?? 0
        let sum = biasX
        for (let tap = 0; tap < 8; tap++) {
          const sample = reference[src + Math.max(0, Math.min(width - 1, origin + tap))] ?? 0
          sum += sample * (filters[fx + tap] ?? 0)
        }
        horizontal[slot + col] = sum >> roundX
      }
    }
    const out = (dy + row) * dest.stride + dx
    for (let col = 0; col < columns; col++) {
      let sum = biasY
      for (let tap = 0; tap < 8; tap++) {
        const sample = horizontal[((top + tap) & 7) * 128 + col] ?? 0
        sum += sample * (filters[fy + tap] ?? 0)
      }
      dest.data[out + col] = Math.max(0, Math.min(maxSample, sum >> roundY))
    }
  }
}

// AV1 intra mode variant mask. A block is at most 32 samples wide or
// high, so only every fourth entry of Ii_Weights_1d can be used.
const interIntraWeights = Uint8Array.from([
  60, 52, 45, 39, 34, 30, 26, 22, 19, 17, 15, 13, 11, 10, 8, 7, 6, 6, 5, 4, 4, 3, 3, 2, 2, 2, 2, 1,
  1, 1, 1, 1,
])

// Inter prediction is already rounded and clipped. Wedges use the same
// subsampled luma mask as compound motion. Directional masks are generated
// at the current plane's own resolution.
export const blendAv1InterIntra = (
  plane: Av1FilterPlane,
  x: number,
  y: number,
  width: number,
  height: number,
  shiftX: number,
  shiftY: number,
  mode: number,
  inter: Uint16Array,
  wedge: Uint8Array | undefined,
): void => {
  const step = 32 / Math.max(width, height)
  const rows = Math.min(height, plane.height - y)
  const columns = Math.min(width, plane.width - x)
  for (let r = 0; r < rows; r++) {
    const start = (y + r) * plane.stride + x
    for (let c = 0; c < columns; c++) {
      let weight = 32
      if (wedge) {
        const pos = (r << shiftY) * 128 + (c << shiftX)
        weight = wedge[pos] ?? 0
        if (shiftX) {
          weight += wedge[pos + 1] ?? 0
          weight = shiftY
            ? (weight + (wedge[pos + 128] ?? 0) + (wedge[pos + 129] ?? 0) + 2) >> 2
            : (weight + 1) >> 1
        }
      } else if (mode !== 0) {
        const distance = mode === 1 ? r : mode === 2 ? c : Math.min(r, c)
        weight = interIntraWeights[distance * step] ?? 0
      }
      const predicted = inter[r * width + c] ?? 0
      const intra = plane.data[start + c] ?? 0
      plane.data[start + c] = (weight * intra + (64 - weight) * predicted + 32) >> 6
    }
  }
}

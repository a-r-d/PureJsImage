import { throwIfAborted } from '../../abort.ts'
import { invalidInput } from '../../errors.ts'

// Pack a line's even samples before its odd samples. Undo this in reverse order so
// one half-line of scratch suffices even for rectangular images with odd edges.
const reorder = (
  data: Float64Array,
  scratch: Float64Array,
  start: number,
  stride: number,
  length: number,
  inverse: boolean,
): void => {
  const split = Math.ceil(length / 2)
  const pairs = length - split
  if (inverse) {
    for (let i = 0; i < pairs; i++) scratch[i] = data[start + (split + i) * stride] ?? 0
    for (let i = split - 1; i >= 0; i--) {
      const index = start + 2 * i * stride
      data[index] = data[start + i * stride] ?? 0
      if (i < pairs) data[index + stride] = scratch[i] ?? 0
    }
  } else {
    for (let i = 0; i < pairs; i++) scratch[i] = data[start + (2 * i + 1) * stride] ?? 0
    for (let i = 1; i < split; i++) data[start + i * stride] = data[start + 2 * i * stride] ?? 0
    for (let i = 0; i < pairs; i++) data[start + (split + i) * stride] = scratch[i] ?? 0
  }
}

// Keep ties away from zero in the integer H-transform. These roundings discard
// redundant parity bits, not sample precision.
const nearest = (n: number, step: number): number =>
  Math.sign(n) * Math.floor((Math.abs(n) + step / 2) / step) * step

const reduce = (
  data: Float64Array,
  stride: number,
  width: number,
  height: number,
  scale: number,
): void => {
  // Normalize to original pixel units before each reduction. An odd edge is the
  // same as duplicating its outermost sample and omitting the zero differences.
  const unit = scale === 1 ? 1 : 2 * scale
  for (let y = 0; y < height; y += 2) {
    const below = y + 1 < height
    for (let x = 0; x < width; x += 2) {
      const right = x + 1 < width
      const i = y * stride + x
      const j = below ? i + stride : i
      const a = (data[i] ?? 0) / unit
      const b = right ? (data[i + 1] ?? 0) / unit : a
      const c = (data[j] ?? 0) / unit
      const d = right ? (data[j + 1] ?? 0) / unit : c
      data[i] = nearest(a + b + c + d, 4) * scale
      if (right) data[i + 1] = nearest(b + d - a - c, 2) * scale
      if (below) data[j] = nearest(c + d - a - b, 2) * scale
      if (below && right) data[j + 1] = (a + d - b - c) * scale
    }
  }
}

const expand = (
  data: Float64Array,
  stride: number,
  width: number,
  height: number,
  scale: number,
): void => {
  const factor = scale === 1 ? 0.25 : scale / 2
  for (let y = 0; y < height; y += 2) {
    const below = y + 1 < height
    for (let x = 0; x < width; x += 2) {
      const right = x + 1 < width
      const i = y * stride + x
      const sum = (data[i] ?? 0) / scale
      let dx = right ? (data[i + 1] ?? 0) / scale : 0
      let dy = below ? (data[i + stride] ?? 0) / scale : 0
      const diagonal = below && right ? (data[i + stride + 1] ?? 0) / scale : 0
      // Each coefficient combines at most four normalized signed int32 samples.
      if (
        sum % 4 ||
        dx % 2 ||
        dy % 2 ||
        !Number.isInteger(diagonal) ||
        Math.max(Math.abs(sum), Math.abs(dx), Math.abs(dy), Math.abs(diagonal)) > 2 ** 33
      )
        throw invalidInput('Invalid lossless FITS HCOMPRESS coefficient')

      // The two unrounded differences have the diagonal's parity. The sum
      // satisfies sum - dx - dy + diagonal = 4a, so its two missing bits follow
      // from the other three terms. Only residue 2 depends on the sign.
      if (diagonal & 1) {
        if (dx === 0 || dy === 0) throw invalidInput('Inconsistent FITS HCOMPRESS parity')
        dx -= Math.sign(dx)
        dy -= Math.sign(dy)
      }
      const residue = (dx + dy - diagonal) & 3
      if (sum === 0 && residue === 2) throw invalidInput('Inconsistent FITS HCOMPRESS sum')
      const unrounded = sum + residue - (residue === 3 || (residue === 2 && sum > 0) ? 4 : 0)
      data[i] = (unrounded - dx - dy + diagonal) * factor
      if (right) data[i + 1] = (unrounded + dx - dy - diagonal) * factor
      if (below) data[i + stride] = (unrounded - dx + dy - diagonal) * factor
      if (below && right) data[i + stride + 1] = (unrounded + dx + dy + diagonal) * factor
    }
  }
}

/** Multiscale integer Haar transform from FITS 4.0 §10.4.4, lossless case. */
export const transformFitsHcompress = (
  data: Float64Array,
  width: number,
  height: number,
  inverse: boolean,
  signal?: AbortSignal,
): void => {
  const side = Math.max(width, height)
  const levels = Math.ceil(Math.log2(side))
  const scratch = new Float64Array(Math.floor(side / 2))
  for (let pass = 0; pass < levels; pass++) {
    throwIfAborted(signal)
    const scale = 2 ** (inverse ? levels - pass - 1 : pass)
    const columns = Math.ceil(width / scale)
    const rows = Math.ceil(height / scale)
    if (!inverse) reduce(data, width, columns, rows, scale)
    for (let y = 0; y < rows; y++) reorder(data, scratch, y * width, 1, columns, inverse)
    for (let x = 0; x < columns; x++) reorder(data, scratch, x, width, rows, inverse)
    if (inverse) expand(data, width, columns, rows, scale)
  }
}

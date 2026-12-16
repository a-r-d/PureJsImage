import type { Av1MotionField } from './av1-inter.ts'
import { av1MotionAt } from './av1-motion-detail.ts'

// The 257 entries of AV1's Div_Lut are reciprocal estimates rounded
// to 14 fractional bits. The remaining scale is always a power of two.
const reciprocal = (value: number) => {
  const scale = 2 ** Math.floor(Math.log2(Math.abs(value)))
  const index = Math.round(((Math.abs(value) - scale) * 256) / scale)
  return (Math.sign(value) * Math.round(4194304 / (256 + index))) / (scale * 16384)
}

const signedRound = (value: number) => Math.sign(value) * Math.round(Math.abs(value))
const shear = (value: number) => signedRound(Math.max(-32768, Math.min(32767, value)) / 64) * 64
const affine = (value: number, center: number) =>
  Math.max(center - 8191, Math.min(center + 8191, signedRound(value)))
const translation = (value: number) => Math.max(-8388608, Math.min(8388607, value))
const product = (a: number, b: number) => ((a * b) >> 2) + a + b

// AV1 sections 7.10.4 and 7.11.3.8. Fit the displacement of neighboring
// block centers relative to this block. Reuse the eight sample slots and
// the resulting affine matrix across all the blocks of the tile.
export class Av1WarpEstimator {
  readonly params = new Int32Array(6)
  alpha = 0
  beta = 0
  gamma = 0
  delta = 0

  readonly #samples = new Int32Array(32)
  #count = 0
  #scanned = 0
  #midX = 0
  #midY = 0
  #dx = 0
  #dy = 0
  #threshold = 0

  #consider(field: Av1MotionField, x: number, y: number, ref: number, across: boolean) {
    if (x < 0 || y < 0 || x >= 2 * field.stride) return 1
    const index = (y >> 1) * field.stride + (x >> 1)
    const info = av1MotionAt(field, x, y)
    const w = 1 << ((info >> 4) & 7),
      h = 1 << ((info >> 7) & 7)
    if ((info & 7) === ref && !field.second?.cells[index] && this.#scanned < 8) {
      const dx = av1MotionAt(field, x, y, 1) - this.#dx
      const dy = av1MotionAt(field, x, y, 2) - this.#dy
      const valid = Math.abs(dx) + Math.abs(dy) <= this.#threshold
      // If all vectors exceed the threshold the first one is retained.
      if (valid || !this.#scanned) {
        const pos = this.#count * 4
        this.#samples[pos] = ((x & -w) * 4 + w * 2 - 1 - this.#midX) * 8
        this.#samples[pos + 1] = ((y & -h) * 4 + h * 2 - 1 - this.#midY) * 8
        this.#samples[pos + 2] = dx
        this.#samples[pos + 3] = dy
        if (valid) this.#count++
      }
      this.#scanned++
    }
    return across ? w : h
  }

  collect(
    field: Av1MotionField,
    x: number,
    y: number,
    w: number,
    h: number,
    ref: number,
    dx: number,
    dy: number,
    aboveWidth: number,
    leftHeight: number,
  ) {
    this.#count = this.#scanned = 0
    this.#midX = x * 4 + w * 2 - 1
    this.#midY = y * 4 + h * 2 - 1
    this.#dx = dx
    this.#dy = dy
    this.#threshold = Math.min(112, Math.max(16, 4 * w, 4 * h))
    for (let i = 0; i < w; ) i += this.#consider(field, x + i, y - 1, ref, true)
    for (let j = 0; j < h; ) j += this.#consider(field, x - 1, y + j, ref, false)
    const offsetX = aboveWidth >= w * 4 ? (x * 4) & (aboveWidth - 1) : 0
    const offsetY = leftHeight >= h * 4 ? (y * 4) & (leftHeight - 1) : 0
    if (!offsetX && !offsetY) this.#consider(field, x - 1, y - 1, ref, true)
    if (aboveWidth - offsetX <= w * 4 && Math.max(w, h) <= 16)
      this.#consider(field, x + w, y - 1, ref, true)
    if (!this.#count && this.#scanned) this.#count = 1
    return this.#count > 0
  }

  estimate() {
    let xx = 0,
      xy = 0,
      yy = 0,
      bxx = 0,
      bxy = 0,
      byx = 0,
      byy = 0
    for (let i = 0; i < 4 * this.#count; i += 4) {
      const sx = this.#samples[i] ?? 0,
        sy = this.#samples[i + 1] ?? 0
      const dx = sx + (this.#samples[i + 2] ?? 0),
        dy = sy + (this.#samples[i + 3] ?? 0)
      if (Math.abs(sx - dx) >= 256 || Math.abs(sy - dy) >= 256) continue
      xx += product(sx, sx) + 8
      xy += product(sx, sy) + 4
      yy += product(sy, sy) + 8
      bxx += product(sx, dx) + 8
      bxy += product(sy, dx) + 4
      byx += product(sx, dy) + 4
      byy += product(sy, dy) + 8
    }
    const determinant = xx * yy - xy * xy
    if (!determinant) return false
    const scale = 65536 * reciprocal(determinant)
    const a = affine((yy * bxx - xy * bxy) * scale, 65536)
    const b = affine((xx * bxy - xy * bxx) * scale, 0)
    const c = affine((yy * byx - xy * byy) * scale, 0)
    const d = affine((xx * byy - xy * byx) * scale, 65536)
    this.params[0] = translation(this.#dx * 8192 - this.#midX * (a - 65536) - this.#midY * b)
    this.params[1] = translation(this.#dy * 8192 - this.#midX * c - this.#midY * (d - 65536))
    this.params[2] = a
    this.params[3] = b
    this.params[4] = c
    this.params[5] = d
    const inverse = reciprocal(a)
    this.alpha = shear(a - 65536)
    this.beta = shear(b)
    this.gamma = shear(signedRound(c * 65536 * inverse))
    this.delta = shear(d - signedRound(b * c * inverse) - 65536)
    return (
      4 * Math.abs(this.alpha) + 7 * Math.abs(this.beta) < 65536 &&
      4 * Math.abs(this.gamma) + 4 * Math.abs(this.delta) < 65536
    )
  }
}

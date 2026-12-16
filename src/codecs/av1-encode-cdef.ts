import { type Av1FilterPlane, cdefDirection, cdefDirections } from './av1-post-filter.ts'

export const candidatePrimary = [0, 2, 5, 9, 14] as const
export const candidateSecondary = [0, 1, 2, 2, 4] as const

// Each direction has four primary taps, followed by eight secondary taps.
const neighborX = new Int8Array(8 * 12)
const neighborY = new Int8Array(8 * 12)
for (let direction = 0; direction < 8; direction++) {
  for (let tap = 0; tap < 12; tap++) {
    const sampleDirection = (direction + (tap < 4 ? 0 : tap < 8 ? -2 : 2) + 8) & 7
    const index = sampleDirection * 4 + (tap & 2)
    const sign = tap & 1 ? 1 : -1
    neighborX[direction * 12 + tap] = sign * (cdefDirections[index + 1] ?? 0)
    neighborY[direction * 12 + tap] = sign * (cdefDirections[index] ?? 0)
  }
}

// Four strengths share each neighborhood. Store two weighted contributions per
// word. All twelve taps sum to less than 512 in either signed ten-bit lane.
const weightedTaps = (scale: number, uv: boolean, damping: number): Int32Array => {
  const table = new Int32Array(4 * 256 * 2)
  for (let tap = 0; tap < 4; tap++) {
    for (let c = 0; c < 4; c++) {
      const primary = candidatePrimary[c + 1] ?? 0
      const strength = uv ? primary : (primary * scale + 8) >> 4
      const threshold = tap < 2 ? strength : (candidateSecondary[c + 1] ?? 0)
      if (threshold === 0) continue
      const shift = Math.max(0, damping - (31 - Math.clz32(threshold)))
      const weight = tap < 2 ? (strength & 1 ? 3 : tap === 0 ? 4 : 2) : tap === 2 ? 2 : 1
      const factor = weight * (c & 1 ? 1024 : 1)
      for (let d = 1; d < threshold << shift; d++) {
        const value = factor * Math.min(d, threshold - (d >> shift))
        const midpoint = (tap * 256 + 128) * 2 + (c >> 1)
        const plus = midpoint + d * 2,
          minus = midpoint - d * 2
        table[plus] = (table[plus] ?? 0) + value
        table[minus] = (table[minus] ?? 0) - value
      }
    }
  }
  return table
}

/** Scores four filter strengths against the same deblocked neighborhood. Only
 * visible error is needed, so the encoder need not materialize filtered planes. */
export class Av1CdefScores {
  readonly #tables: (Int32Array | undefined)[] = []
  readonly #damping: number
  readonly #partial = new Int32Array(120)
  readonly #costs = new Float64Array(8)
  readonly #sums = new Int32Array(4)

  constructor(damping: number) {
    this.#damping = damping
  }

  accumulate(
    planes: readonly [Av1FilterPlane, Av1FilterPlane, Av1FilterPlane],
    source: readonly Uint8Array[],
    width: number,
    height: number,
    lumaScores: Float64Array,
    chromaScores: Float64Array,
    slot: number,
    chromaShift: 0 | 1 = 1,
  ): void {
    for (let y = 0; y < height; y += 8)
      for (let x = 0; x < width; x += 8) {
        const [direction, variance] = cdefDirection(planes[0], x, y, this.#partial, this.#costs, 0)
        const scaled = Math.floor(variance / 64)
        const scale = variance > 0 ? 4 + (scaled ? Math.min(31 - Math.clz32(scaled), 12) : 0) : 0
        for (let plane = 0; plane < 3; plane++) {
          const picture = planes[plane],
            target = source[plane]
          if (!picture || !target || !picture.stride || !picture.width) continue
          const uv = plane === 0 ? 0 : 1
          const scores = uv ? chromaScores : lumaScores
          const key = uv ? 17 : scale
          let lut = this.#tables[key]
          if (!lut) {
            lut = weightedTaps(scale, uv !== 0, this.#damping - uv)
            this.#tables[key] = lut
          }
          const shift = uv ? chromaShift : 0
          const left = x >> shift,
            top = y >> shift
          const endX = Math.min(left + (8 >> shift), (width + shift) >> shift)
          const endY = Math.min(top + (8 >> shift), (height + shift) >> shift)
          for (let py = top; py < endY; py++)
            for (let px = left; px < endX; px++) {
              const index = py * picture.stride + px,
                center = picture.data[index] ?? 0,
                ref = target[index] ?? 0
              let minimum = center,
                maximum = center
              let pair01 = 0,
                pair23 = 0
              scores[slot] = (scores[slot] ?? 0) + (center - ref) ** 2
              for (let t = 0; t < 12; t++) {
                const nx = px + (neighborX[direction * 12 + t] ?? 0),
                  ny = py + (neighborY[direction * 12 + t] ?? 0)
                if (nx < 0 || ny < 0 || nx >= picture.width || ny >= picture.height) continue
                const sample = picture.data[ny * picture.stride + nx] ?? 0
                if (sample === center) continue
                minimum = Math.min(minimum, sample)
                maximum = Math.max(maximum, sample)
                const difference = sample - center
                // At the largest allowed damping all constraints vanish by 128.
                if (difference <= -128 || difference >= 128) continue
                const kind = t < 4 ? t >> 1 : 2 + ((t >> 1) & 1)
                const p = (kind * 256 + 128 + difference) * 2
                pair01 += lut[p] ?? 0
                pair23 += lut[p + 1] ?? 0
              }
              const first = (pair01 << 22) >> 22,
                third = (pair23 << 22) >> 22
              this.#sums[0] = first
              this.#sums[1] = (pair01 - first) >> 10
              this.#sums[2] = third
              this.#sums[3] = (pair23 - third) >> 10
              for (let c = 0; c < 4; c++) {
                const sum = this.#sums[c] ?? 0
                const filtered = Math.min(
                  maximum,
                  Math.max(minimum, center + ((sum + 8 - Number(sum < 0)) >> 4)),
                )
                scores[slot + 1 + c] = (scores[slot + 1 + c] ?? 0) + (filtered - ref) ** 2
              }
            }
        }
      }
  }
}

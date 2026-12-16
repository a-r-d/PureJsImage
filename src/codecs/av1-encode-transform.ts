import { av1InverseQuantizationMatrix } from './av1-qmatrix.ts'
import { av1AcQuantizers, av1DcQuantizers } from './av1-quant.ts'

// A near-flat matrix retains fine detail. With four luma samples
// per chroma sample, a finer chroma step reduces the color error
// shared by each group. AV1 signals a signed seven-bit delta.
export const av1EncoderMatrixLevel = (balanced: boolean): number => (balanced ? 14 : 2)
export const partitionRateWeight = 0.16
export const chromaQuantizerDelta = (q: number, balanced: boolean): number =>
  -Math.min(64, Math.round(q * (balanced ? 0.5 : 0.22)))

export type Av1SquareSize = 4 | 8 | 16 | 32

// Orthonormal forward basis. Across AV1 square sizes the row shift and
// dequantization divisor give the same 8x scale for quantized coefficients.
const cosineBasis = (size: number): Float64Array =>
  Float64Array.from({ length: size * size }, (_, i) => {
    const frequency = Math.floor(i / size)
    const sample = i % size
    return (
      Math.sqrt((frequency === 0 ? 1 : 2) / size) *
      Math.cos((Math.PI / size) * (sample + 0.5) * frequency)
    )
  })
const dctBases = [4, 8, 16, 32].map(cosineBasis)

const adstBases = [4, 8, 16].map((size) =>
  Float64Array.from({ length: size * size }, (_, i) => {
    const k = Math.floor(i / size),
      x = i % size
    return size === 4
      ? Math.sqrt(4 / 9) * Math.sin((Math.PI * (2 * k + 1) * (x + 1)) / 9)
      : Math.sqrt(2 / size) * Math.sin((Math.PI * (2 * k + 1) * (2 * x + 1)) / (4 * size))
  }),
)

// Even DCT frequencies are symmetric and odd frequencies antisymmetric.
// Fold opposite samples once per row before the matrix products. Transpose
// into the destination so both separable passes read contiguous rows.
const forwardPass = (
  input: Float64Array,
  output: Float64Array,
  size: number,
  basis: Float64Array,
  dct: boolean,
  sums: Float64Array,
  differences: Float64Array,
): void => {
  const half = size >> 1
  for (let row = 0; row < size; row++) {
    const start = row * size
    if (dct) {
      for (let i = 0; i < half; i++) {
        const a = input[start + i] ?? 0,
          b = input[start + size - 1 - i] ?? 0
        sums[i] = a + b
        differences[i] = a - b
      }
      // All supported sizes are multiples of four. Reuse each sample pair
      // across four frequencies, preserving the accumulation order.
      for (let k = 0; k < size; k += 4) {
        let a = 0,
          b = 0,
          c = 0,
          d = 0
        const first = k * size,
          second = first + size,
          third = second + size,
          fourth = third + size
        for (let i = 0; i < half; i++) {
          const sum = sums[i] ?? 0,
            difference = differences[i] ?? 0
          a += sum * (basis[first + i] ?? 0)
          b += difference * (basis[second + i] ?? 0)
          c += sum * (basis[third + i] ?? 0)
          d += difference * (basis[fourth + i] ?? 0)
        }
        output[first + row] = a
        output[second + row] = b
        output[third + row] = c
        output[fourth + row] = d
      }
    } else {
      for (let k = 0; k < size; k++) {
        const startK = k * size
        let sum = 0
        for (let i = 0; i < size; i++) sum += (input[start + i] ?? 0) * (basis[startK + i] ?? 0)
        output[startK + row] = sum
      }
    }
  }
}

export class Av1ForwardTransform {
  readonly #frequency = new Float64Array(1024)
  readonly #sums = new Float64Array(16)
  readonly #differences = new Float64Array(16)
  readonly #intermediate = new Float64Array(1024)
  #dcScale = 0
  #acScale = 0
  readonly #dc: Uint16Array
  readonly #ac: Uint16Array
  readonly #chromaDelta: number
  readonly #matrixLevel: number
  readonly #scales: Float64Array[][]
  readonly #identity = new Int32Array(256)
  cost = 0
  readonly coefficients = new Int32Array(1024)

  constructor(quantizer: number, chromaShift: 0 | 1, bitDepth: 8 | 10 | 12 = 8, balanced = false) {
    // AV1 has separate step tables. In particular the finest steps at
    // higher depths are smaller than a scaled eight-bit quantizer.
    const depthIndex = bitDepth === 8 ? 0 : bitDepth === 10 ? 1 : 2
    this.#dc = av1DcQuantizers[depthIndex]
    this.#ac = av1AcQuantizers[depthIndex]
    this.#scales = ([0, 1] as const).map((plane) =>
      (plane && chromaShift ? [4, 8, 16] : [4, 8, 16, 32]).map(
        (size) => new Float64Array(size * size),
      ),
    )
    this.#chromaDelta = chromaQuantizerDelta(quantizer, balanced)
    this.#matrixLevel = av1EncoderMatrixLevel(balanced)
    this.setQuantizer(quantizer)
  }

  setQuantizer(quantizer: number): void {
    this.#dcScale = 8 / (this.#dc[quantizer] ?? 4)
    this.#acScale = 8 / (this.#ac[quantizer] ?? 4)
    for (const plane of [0, 1] as const) {
      const q = plane ? Math.max(0, Math.min(255, quantizer + this.#chromaDelta)) : quantizer
      const dc = this.#dc[q] ?? 4
      const ac = this.#ac[q] ?? 4
      for (const size of [4, 8, 16, 32] as const) {
        const scales = this.#scales[plane]?.[29 - Math.clz32(size)]
        if (!scales) continue
        const weights = av1InverseQuantizationMatrix(this.#matrixLevel, plane, size, size)
        for (let y = 0; y < size; y++)
          for (let x = 0; x < size; x++) {
            const i = y * size + x
            const step = ((i ? ac : dc) * (weights?.[x * size + y] ?? 32) + 16) >> 5
            scales[i] = 8 / step
          }
      }
    }
  }

  /** Returns active rows. Cost estimates return zero and leave the previous coefficients intact. */
  quantize(
    residual: Float64Array,
    size: Av1SquareSize,
    type: number,
    estimate = false,
    plane: 0 | 1 | 2 = 0,
  ): number {
    const index = 29 - Math.clz32(size)
    const scales = this.#scales[plane === 0 ? 0 : 1]?.[index]
    if (!scales) throw new Error('Missing AV1 coefficient scales')
    const horizontal = (type === 2 || type === 3 ? adstBases : dctBases)[index]
    const vertical = (type === 1 || type === 3 ? adstBases : dctBases)[index]
    if (!horizontal || !vertical) throw new Error('Missing AV1 forward transform')
    forwardPass(
      residual,
      this.#intermediate,
      size,
      horizontal,
      type !== 2 && type !== 3,
      this.#sums,
      this.#differences,
    )
    forwardPass(
      this.#intermediate,
      this.#frequency,
      size,
      vertical,
      type !== 1 && type !== 3,
      this.#sums,
      this.#differences,
    )
    let rows = 0,
      distortion = 0,
      magnitudeBits = 0,
      nonzeros = 0
    for (let k = 0; k < size; k++) {
      for (let x = 0; x < size; x++) {
        const index = k * size + x
        const sum = this.#frequency[index] ?? 0
        const scaled = sum * (scales[index] ?? 0)
        const magnitude = Math.abs(scaled)
        const level = Math.floor(magnitude + (index === 0 ? 0.5 : 0.38))
        if (!estimate) {
          this.coefficients[index] = Math.sign(scaled) * level
          if (level !== 0) rows = k + 1
        } else {
          // Cost depends only on magnitude and squared error.
          const error = (magnitude - level) * (index === 0 ? this.#acScale / this.#dcScale : 1)
          distortion += error * error
          if (level) {
            nonzeros++
            magnitudeBits += 1 + (31 - Math.clz32(level)) * 1.6
          }
        }
      }
    }
    if (estimate) {
      const count = size * size
      const positions = nonzeros ? nonzeros * (1.2 + Math.log2(count / nonzeros)) * 0.8 : 0
      this.cost = distortion + partitionRateWeight * (4 + magnitudeBits + positions)
    }
    return rows
  }

  scaledTargets(size: Av1SquareSize, plane: 0 | 1 | 2): Float64Array {
    const scales = this.#scales[plane ? 1 : 0]?.[29 - Math.clz32(size)]
    if (!scales) throw new Error('Missing AV1 quantization scales')
    for (let i = 0; i < size * size; i++)
      this.#frequency[i] = (this.#frequency[i] ?? 0) * (scales[i] ?? 0)
    return this.#frequency
  }
  /** IDTX encodes isolated prediction errors without spreading them over the block. */
  chooseIdentity(residual: Float64Array, reconstructed: Int32Array, size: Av1SquareSize): boolean {
    let existingError = 0,
      identityError = 0,
      existingRate = 0,
      identityRate = 0,
      existingCount = 0,
      identityCount = 0
    const count = size * size
    for (let i = 0; i < count; i++) {
      const value = residual[i] ?? 0
      const scaled = value * (i === 0 ? this.#dcScale : this.#acScale)
      const level = Math.sign(value) * Math.floor(Math.abs(scaled) + 0.4)
      this.#identity[i] = level
      const error = (value - level / (i === 0 ? this.#dcScale : this.#acScale)) * this.#acScale
      identityError += error * error
      existingError += ((value - (reconstructed[i] ?? 0)) * this.#acScale) ** 2
      if (level) {
        identityCount++
        identityRate += 2 + (31 - Math.clz32(Math.abs(level)))
      }
      const existing = this.coefficients[i] ?? 0
      if (existing) {
        existingCount++
        existingRate += 2 + (31 - Math.clz32(Math.abs(existing)))
      }
    }
    if (identityCount === 0) return false
    identityRate += identityCount * Math.log2(count / identityCount)
    if (existingCount) existingRate += existingCount * Math.log2(count / existingCount)
    if (identityError + 0.45 * (identityRate + 3) >= existingError + 0.45 * existingRate)
      return false
    this.coefficients.set(this.#identity.subarray(0, count))
    return true
  }
}

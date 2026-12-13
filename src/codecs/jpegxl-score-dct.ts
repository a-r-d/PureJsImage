import { forward8, inverse8 } from './jpegxl-score-dct8.ts'

// Lee's DCT-II factorization, with a factored eight-point base case.
// For θ=(2j+1)π/(2N), cos((2k+1)θ) = (cos(2kθ)+cos((2k+2)θ))/(2cos θ).
// Two levels at most, using 32+16 entries in the writer's 64-value pair buffer.
const factors = new Float64Array(32)
for (const n of [16, 32])
  for (let i = 0; i < n / 2; i++)
    factors[n / 2 + i] = 0.5 / Math.cos(((2 * i + 1) * Math.PI) / (2 * n))

function forward(
  n: number,
  x: Float32Array | Float64Array,
  base: number,
  stride: number,
  y: Float64Array,
  out: number,
  step: number,
  work: Float64Array,
  start: number,
): void {
  if (n === 8) {
    forward8(x, base, stride, y, out, step)
    return
  }
  const half = n / 2
  for (let i = 0; i < half; i++) {
    const a = x[base + i * stride] ?? 0,
      b = x[base + (n - 1 - i) * stride] ?? 0
    work[start + i] = (a + b) * 0.5
    work[start + half + i] = (a - b) * 0.5 * (factors[half + i] ?? 0)
  }
  forward(half, work, start, 1, y, out, step * 2, work, start + n)
  forward(half, work, start + half, 1, y, out + step, step * 2, work, start + n)
  // The first term in the odd branch came from a child DC (1/N rather than √2/N).
  y[out + step] = (y[out + step] ?? 0) * Math.SQRT2
  for (let i = 1; i < n - 1; i += 2) {
    const k = out + i * step
    y[k] = (y[k] ?? 0) + (y[k + 2 * step] ?? 0)
  }
}

// Transpose the odd-frequency sum, then the mirrored input split. Each
// inverse child already includes its normalization, so omit the forward 1/2.
function inverse(
  n: number,
  x: Float64Array,
  base: number,
  stride: number,
  y: Float32Array | Float64Array,
  out: number,
  step: number,
  work: Float64Array,
  start: number,
): void {
  if (n === 8) {
    inverse8(x, base, stride, y, out, step)
    return
  }
  const half = n / 2
  const odd = start + half
  inverse(half, x, base, 2 * stride, work, start, 1, work, start + n)
  work[odd] = (x[base + stride] ?? 0) * Math.SQRT2
  for (let i = 1; i < half; i++) {
    const k = base + (2 * i + 1) * stride
    work[odd + i] = (x[k] ?? 0) + (x[k - 2 * stride] ?? 0)
  }
  inverse(half, work, odd, 1, work, odd, 1, work, start + n)
  for (let i = 0; i < half; i++) {
    const a = work[start + i] ?? 0,
      b = (work[odd + i] ?? 0) * (factors[half + i] ?? 0)
    y[out + i * step] = a + b
    y[out + (n - 1 - i) * step] = a - b
  }
}

// The long frequency axis is contiguous. Squares use transposed layout.
// These normalized transforms only score candidates. The coefficient writer
// keeps its original summation order.
export function forwardScoreDct(
  w: number,
  h: number,
  x: Float32Array,
  t: Float64Array,
  y: Float64Array,
  work: Float64Array,
): void {
  for (let i = 0; i < w * h; i += w) forward(w, x, i, 1, t, i, 1, work, 0)
  for (let i = 0; i < w; i++) forward(h, t, i, w, y, h >= w ? i * h : i, h >= w ? 1 : w, work, 0)
}

export function inverseScoreDct(
  w: number,
  h: number,
  x: Float64Array,
  t: Float64Array,
  y: Float32Array,
  work: Float64Array,
): void {
  for (let i = 0; i < h; i++)
    inverse(w, x, h >= w ? i : i * w, h >= w ? h : 1, t, i * w, 1, work, 0)
  for (let i = 0; i < w; i++) inverse(h, t, i, w, y, i, w, work, 0)
}

import type { AstroFrame } from './frame.ts'

const cubic = (t: number): number => {
  const d = Math.abs(t)
  return d < 1 ? 1 + d * d * (1.5 * d - 2.5) : d < 2 ? -0.5 * (d - 1) * (d - 2) * (d - 2) : 0
}

export const interpolate = (
  frame: AstroFrame,
  x: number,
  y: number,
  method: 'nearest' | 'bilinear' | 'bicubic',
  result: { value: number; footprint: number },
): void => {
  result.footprint = 0
  if (method === 'nearest') {
    const index = Math.floor(y + 0.5) * frame.width + Math.floor(x + 0.5)
    const value = frame.data[index] ?? NaN
    if (frame.mask?.[index] !== 0 && Number.isFinite(value)) {
      result.value = value
      result.footprint = 1
    }
    return
  }
  const high = method === 'bicubic'
  const first = high ? -1 : 0
  const last = high ? 2 : 1
  const left = Math.floor(x)
  const top = Math.floor(y)
  const dx = x - left
  const dy = y - top
  let sum = 0
  let support = 0
  for (let j = first; j <= last; j++) {
    const wy = high ? cubic(dy - j) : j === 0 ? 1 - dy : dy
    if (wy === 0) continue
    const row = Math.max(0, Math.min(frame.height - 1, top + j)) * frame.width
    for (let i = first; i <= last; i++) {
      const w = wy * (high ? cubic(dx - i) : i === 0 ? 1 - dx : dx)
      if (w === 0) continue
      const index = row + Math.max(0, Math.min(frame.width - 1, left + i))
      const value = frame.data[index] ?? NaN
      if (frame.mask?.[index] === 0 || !Number.isFinite(value)) {
        // Negative cubic lobes make renormalizing around gaps unstable.
        if (high) return
        continue
      }
      sum += w * value
      support += w
    }
  }
  if (support > 0) {
    result.value = sum / support
    result.footprint = high ? 1 : Math.min(1, support)
  }
}

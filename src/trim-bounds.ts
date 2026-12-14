// Compare channel × alpha products before division by 255 to keep sub-byte differences.
export const differs = (a: Uint8Array, i: number, b: Uint8Array, j: number, tolerance: number) => {
  const alphaA = a[i + 3] ?? 0
  const alphaB = b[j + 3] ?? 0
  const limit = tolerance * 255
  return (
    Math.abs(alphaA - alphaB) > tolerance ||
    Math.abs((a[i] ?? 0) * alphaA - (b[j] ?? 0) * alphaB) > limit ||
    Math.abs((a[i + 1] ?? 0) * alphaA - (b[j + 1] ?? 0) * alphaB) > limit ||
    Math.abs((a[i + 2] ?? 0) * alphaA - (b[j + 2] ?? 0) * alphaB) > limit
  )
}

/** The first pixel is copied before returning a borrowed block to the decoder. */
export function trimScanner(
  width: number,
  height: number,
  step: 1 | 3 | 4,
  tolerance: number,
  padding: number,
  background?: Uint8Array,
) {
  let border = background
  let left = width
  let right = 0
  let top = height
  let bottom = 0

  function row(data: Uint8Array, start: number, y: number) {
    if (!border) {
      const r = Number(data[start])
      border = Uint8Array.of(
        r,
        step === 1 ? r : Number(data[start + 1]),
        step === 1 ? r : Number(data[start + 2]),
        step === 4 ? Number(data[start + 3]) : 255,
      )
    }
    let first = 0
    while (first < width && !different(data, start + first * step, border)) first++
    if (first === width) return
    let last = width - 1
    while (last > first && !different(data, start + last * step, border)) last--
    left = Math.min(left, first)
    right = Math.max(right, last + 1)
    top = Math.min(top, y)
    bottom = y + 1
  }

  function different(data: Uint8Array, i: number, color: Uint8Array): boolean {
    if (step === 4) return differs(data, i, color, 0, tolerance)
    const alpha = Number(color[3])
    const limit = tolerance * 255
    if (255 - alpha > tolerance) return true
    for (let c = 0; c < 3; c++)
      if (Math.abs(Number(data[i + (step === 1 ? 0 : c)]) * 255 - Number(color[c]) * alpha) > limit)
        return true
    return false
  }
  function result() {
    if (right === 0) return { region: { x: 0, y: 0, width, height }, empty: true }
    const x = Math.max(0, left - padding)
    const y = Math.max(0, top - padding)
    return {
      region: {
        x,
        y,
        width: Math.min(width, right + padding) - x,
        height: Math.min(height, bottom + padding) - y,
      },
      empty: false,
    }
  }

  return { row, result }
}

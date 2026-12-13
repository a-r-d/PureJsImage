// RGB is composited on neutral gray. Half alpha approximates the average
// squared error on black and white. Keep the original evaluation order.
const distance = (centers: Float64Array, j: number, r: number, g: number, b: number, a: number) => {
  const dr = r - (centers[j] ?? 0),
    dg = g - (centers[j + 1] ?? 0),
    db = b - (centers[j + 2] ?? 0),
    da = a - (centers[j + 3] ?? 0)
  return 0.299 * dr * dr + 0.587 * dg * dg + 0.114 * db * db + 0.25 * da * da
}

// Keep the full scan inline for the three palette refinement passes.
export const nearest = (
  centers: Float64Array,
  start: number,
  r: number,
  g: number,
  b: number,
  a: number,
) => {
  let best = Infinity,
    index = start
  for (let j = start * 4; j < centers.length; j += 4) {
    const dr = r - (centers[j] ?? 0),
      dg = g - (centers[j + 1] ?? 0),
      db = b - (centers[j + 2] ?? 0),
      da = a - (centers[j + 3] ?? 0)
    const error = 0.299 * dr * dr + 0.587 * dg * dg + 0.114 * db * db + 0.25 * da * da
    if (error < best) {
      best = error
      index = j >> 2
    }
  }
  return index
}

const cells = 8 * 16 * 8 * 4

// Reuse the histogram lookup table as an append-only pool. Dithering
// never reads the bin assignments and APNG frames share one palette.
export const ditherSearch = (
  centers: Float64Array,
  start: number,
  pool: Uint8Array,
  pixels: number,
  available: number,
) => {
  const size = centers.length / 4
  if (pixels < 8192 || size - start < 32 || available < cells * 4 + size * 8) return
  const offsets = new Uint16Array(cells)
  const lengths = new Uint16Array(cells)
  const errors = new Float64Array(size)
  let used = 0

  const prepare = (key: number) => {
    // Reserve for the worst case before writing even one candidate.
    if (pool.length - used < size - start) return 0
    const r = 16 + 32 * ((key >> 7) & 7),
      g = 8 + 16 * ((key >> 3) & 15),
      b = 16 + 32 * (key & 7),
      a = 32 + 64 * (key >> 10)
    let best = Infinity,
      u = start * 4
    for (let j = start * 4; j < centers.length; j += 4) {
      const error = distance(centers, j, r, g, b, a)
      errors[j >> 2] = error
      if (error < best) {
        best = error
        u = j
      }
    }
    // D(x,v) - D(x,u) is affine: the squared query terms cancel.
    // From the midpoint it can fall by at most the sum of each cell
    // width times its weight times |v_i - u_i|. Keep ties and a margin
    // for binary64 rounding. Only the actual query decides the winner.
    const offset = used
    for (let j = start * 4; j < centers.length; j += 4) {
      const drop =
        32 * 0.299 * Math.abs((centers[j] ?? 0) - (centers[u] ?? 0)) +
        16 * 0.587 * Math.abs((centers[j + 1] ?? 0) - (centers[u + 1] ?? 0)) +
        32 * 0.114 * Math.abs((centers[j + 2] ?? 0) - (centers[u + 2] ?? 0)) +
        64 * 0.25 * Math.abs((centers[j + 3] ?? 0) - (centers[u + 3] ?? 0))
      if ((errors[j >> 2] ?? 0) - best <= drop + 1e-7) pool[used++] = j >> 2
    }
    offsets[key] = offset
    lengths[key] = used - offset
    return used - offset
  }

  return (r: number, g: number, b: number, a: number) => {
    if (!(r >= 0 && r < 256 && g >= 0 && g < 256 && b >= 0 && b < 256 && a >= 0 && a < 256))
      return nearest(centers, start, r, g, b, a)
    const key = ((a >> 6) << 10) | ((r >> 5) << 7) | ((g >> 4) << 3) | (b >> 5)
    const length = lengths[key] || prepare(key)
    if (!length) return nearest(centers, start, r, g, b, a)
    const offset = offsets[key] ?? 0
    if (length === 1) return pool[offset] ?? start
    let best = Infinity,
      index = start
    for (let i = offset; i < offset + length; i++) {
      const candidate = pool[i] ?? start
      const error = distance(centers, candidate * 4, r, g, b, a)
      if (error < best) {
        best = error
        index = candidate
      }
    }
    return index
  }
}

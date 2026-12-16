import type { Av1MotionField } from './av1-inter.ts'

// Only bottom-right 4x4 motion within an 8x8 cell survives to the
// next frame. Store the other three positions for spatial lookup only,
// lazily allocating one 64x64 region at a time.
const page = (field: Av1MotionField, x: number, y: number) =>
  (y >> 4) * Math.ceil(field.stride / 8) + (x >> 4)
const offset = (x: number, y: number) =>
  (((y & 14) * 4 + ((x & 14) >> 1)) * 3 + 2 * (y & 1) + (x & 1)) * 3

export const av1MotionAt = (
  field: Av1MotionField,
  x: number,
  y: number,
  component: 0 | 1 | 2 = 0,
) => {
  if (x < 0 || y < 0 || x >= field.stride * 2) return 0
  const idx = (y >> 1) * field.stride + (x >> 1)
  const info = field.cells[idx] ?? 0
  if (field.details && !(x & y & 1) && (!(info & 112) || !(info & 896))) {
    const value = field.details[page(field, x, y)]?.[offset(x, y) + component] ?? 0
    return component ? value : value & 65535
  }
  if (component) return (component === 1 ? field.x[idx] : field.y[idx]) ?? 0
  return info | ((field.second?.cells[idx] ?? 0) << 16)
}

export const storeAv1SmallMotion = (
  field: Av1MotionField,
  x: number,
  y: number,
  w: number,
  h: number,
  info: number,
  dx: number,
  dy: number,
) => {
  field.details ??= []
  for (let row = y; row < y + h; row++) {
    for (let col = x; col < x + w; col++) {
      if (col >= field.stride * 2) break
      const idx = (row >> 1) * field.stride + (col >> 1)
      if (idx >= field.cells.length) break
      if (row & col & 1) {
        field.cells[idx] = info
        field.x[idx] = dx
        field.y[idx] = dy
      } else {
        const index = page(field, col, row)
        field.details[index] ??= new Int16Array(64 * 3 * 3)
        const tile = field.details[index]
        const start = offset(col, row)
        tile[start] = info
        tile[start + 1] = dx
        tile[start + 2] = dy
      }
    }
  }
}

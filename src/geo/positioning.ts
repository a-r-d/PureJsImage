import { invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'

type XY = readonly [number, number]

function pair(x: number, y: number): XY {
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw invalidInput('Expected finite coordinates')
  return [x, y]
}

// RPC00B in the original GeoTIFF tag order. L is longitude, P is latitude.
function polynomial(c: Float64Array, i: number, l: number, p: number, h: number) {
  const ll = l * l,
    pp = p * p,
    hh = h * h
  return (
    (c[i] ?? 0) +
    (c[i + 1] ?? 0) * l +
    (c[i + 2] ?? 0) * p +
    (c[i + 3] ?? 0) * h +
    (c[i + 4] ?? 0) * l * p +
    (c[i + 5] ?? 0) * l * h +
    (c[i + 6] ?? 0) * p * h +
    (c[i + 7] ?? 0) * ll +
    (c[i + 8] ?? 0) * pp +
    (c[i + 9] ?? 0) * hh +
    (c[i + 10] ?? 0) * l * p * h +
    (c[i + 11] ?? 0) * ll * l +
    (c[i + 12] ?? 0) * l * pp +
    (c[i + 13] ?? 0) * l * hh +
    (c[i + 14] ?? 0) * ll * p +
    (c[i + 15] ?? 0) * pp * p +
    (c[i + 16] ?? 0) * p * hh +
    (c[i + 17] ?? 0) * ll * h +
    (c[i + 18] ?? 0) * pp * h +
    (c[i + 19] ?? 0) * hh * h
  )
}

function longitude(degrees: number) {
  return degrees > 180 ? degrees - 360 : degrees < -180 ? degrees + 360 : degrees
}

/** RPC00B camera. Heights are ellipsoidal metres. Pixel (0.5, 0.5) is the first center. */
export function createGeoRpcTransform(tag: readonly number[]) {
  if (!Array.isArray(tag) || tag.length !== 92) throw invalidInput('Expected 92 RPC doubles')
  for (const n of tag) if (!Number.isFinite(n)) throw invalidInput('Non-finite RPC coefficient')
  const c = Float64Array.from(tag)
  const [
    ,
    ,
    line = 0,
    sample = 0,
    lat = 0,
    lon = 0,
    alt = 0,
    dy = 0,
    dx = 0,
    dp = 0,
    dl = 0,
    dh = 0,
  ] = c
  if (
    Math.abs(lat) > 90 ||
    Math.abs(lon) > 180 ||
    Math.min(dx, dy, dp, dl, dh) <= 0 ||
    dp > 90 ||
    dl > 180 ||
    !c[32] ||
    !c[72]
  )
    throw invalidInput('Invalid RPC normalization or denominator')
  function project(l: number, p: number, h: number): XY {
    const a = polynomial(c, 32, l, p, h),
      b = polynomial(c, 72, l, p, h)
    if (Math.abs(a) < 1e-12 || Math.abs(b) < 1e-12) throw invalidInput('Singular RPC denominator')
    return pair(
      sample + 0.5 + (dx * polynomial(c, 52, l, p, h)) / b,
      line + 0.5 + (dy * polynomial(c, 12, l, p, h)) / a,
    )
  }
  function groundToPixel(longitudeDegrees: number, latitudeDegrees: number, height: number): XY {
    if (
      !Number.isFinite(longitudeDegrees) ||
      !Number.isFinite(latitudeDegrees) ||
      !Number.isFinite(height) ||
      Math.abs(latitudeDegrees) > 90 ||
      Math.abs(longitudeDegrees) > 180
    )
      throw invalidInput('RPC coordinates outside geographic bounds')
    return project(
      longitude(longitudeDegrees - lon) / dl,
      (latitudeDegrees - lat) / dp,
      (height - alt) / dh,
    )
  }
  function pixelToGround(column: number, row: number, height: number): XY {
    pair(column, row)
    if (!Number.isFinite(height)) throw invalidInput('Expected a finite RPC height')
    const h = (height - alt) / dh
    let l = 0,
      p = 0
    // Newton iteration in normalized coordinates. Check both axes at the requested height.
    const step = 1e-6
    for (let i = 0; i < 30; i++) {
      const [x, y] = project(l, p, h)
      const [x1, y1] = project(l + step, p, h),
        [x2, y2] = project(l, p + step, h)
      const a = x1 - x,
        b = x2 - x,
        d = y1 - y,
        e = y2 - y
      const det = a * e - b * d
      if (!Number.isFinite(det) || Math.abs(det) <= 1e-12 * Math.hypot(a, d) * Math.hypot(b, e))
        throw unsupportedOperation('Singular RPC inverse')
      const u = column - x,
        v = row - y
      if (Math.max(Math.abs(u), Math.abs(v)) <= 1e-8) {
        const result = pair(longitude(lon + l * dl), lat + p * dp)
        const check = groundToPixel(result[0], result[1], height)
        if (Math.max(Math.abs(check[0] - column), Math.abs(check[1] - row)) > 1e-6) break
        return result
      }
      l += (step * (e * u - b * v)) / det
      p += (step * (a * v - d * u)) / det
    }
    throw unsupportedOperation('RPC inverse did not converge at this height')
  }
  return Object.freeze({ groundToPixel, pixelToGround })
}

export interface GeoControlPoint {
  readonly raster: { readonly x: number; readonly y: number }
  readonly model: { readonly x: number; readonly y: number }
}

function terms(x: number, y: number, order: 1 | 2 | 3): number[] {
  const t = [1, x, y]
  if (order >= 2) t.push(x * x, x * y, y * y)
  if (order === 3) t.push(x * x * x, x * x * y, x * y * y, y * y * y)
  return t
}

function dot(a: Float64Array, b: Float64Array) {
  let sum = 0
  for (let i = 0; i < a.length; i++) sum += (a[i] ?? 0) * (b[i] ?? 0)
  return sum
}

// Fit each direction separately, as GDAL's polynomial transformer does.
// Normalize input coordinates and reorthogonalize the short basis to avoid normal equations.
function fitPolynomial(input: readonly XY[], output: readonly XY[], order: 1 | 2 | 3) {
  const n = input.length
  let ox = 0,
    oy = 0
  for (const [x, y] of input) {
    ox += x / n
    oy += y / n
  }
  let sx = 0,
    sy = 0
  for (const [x, y] of input) {
    sx = Math.max(sx, Math.abs(x - ox))
    sy = Math.max(sy, Math.abs(y - oy))
  }
  if (!sx || !sy) throw invalidInput('Degenerate control point coordinates')
  const basis = (x: number, y: number) => terms((x - ox) / sx, (y - oy) / sy, order)
  const rows = input.map(([x, y]) => basis(x, y))
  const m = terms(0, 0, order).length
  const q: Float64Array[] = []
  const r = new Float64Array(m * m)
  for (let j = 0; j < m; j++) {
    const v = Float64Array.from(rows, (row) => row[j] ?? 0)
    for (let pass = 0; pass < 2; pass++)
      for (const [i, col] of q.entries()) {
        const k = dot(v, col)
        r[i * m + j] = (r[i * m + j] ?? 0) + k
        for (let t = 0; t < n; t++) v[t] = (v[t] ?? 0) - k * (col[t] ?? 0)
      }
    const norm = Math.sqrt(dot(v, v))
    if (!Number.isFinite(norm) || norm <= 1e-10 * Math.sqrt(n))
      throw invalidInput('Rank-deficient control points')
    r[j * m + j] = norm
    for (let t = 0; t < n; t++) v[t] = (v[t] ?? 0) / norm
    q.push(v)
  }
  function solve(axis: 0 | 1) {
    const target = Float64Array.from(output, (p) => p[axis])
    const coeff = Float64Array.from(q, (v) => dot(v, target))
    for (let i = m - 1; i >= 0; i--) {
      let value = coeff[i] ?? 0
      for (let j = i + 1; j < m; j++) value -= (r[i * m + j] ?? 0) * (coeff[j] ?? 0)
      coeff[i] = value / (r[i * m + i] ?? 0)
    }
    return coeff
  }
  const a = solve(0),
    b = solve(1)
  return (x: number, y: number): XY => {
    pair(x, y)
    const v = basis(x, y)
    let u = 0,
      w = 0
    for (let i = 0; i < m; i++) {
      u += (v[i] ?? 0) * (a[i] ?? 0)
      w += (v[i] ?? 0) * (b[i] ?? 0)
    }
    return pair(u, w)
  }
}

/** Explicit least-squares 2D fit in native model units. The reverse fit is approximate. */
export function createGeoGcpTransform(points: readonly GeoControlPoint[], order: 1 | 2 | 3 = 1) {
  if (order !== 1 && order !== 2 && order !== 3)
    throw unsupportedOperation('Expected control point order 1, 2 or 3')
  if (!Array.isArray(points) || points.length < terms(0, 0, order).length)
    throw invalidInput('Too few control points')
  if (points.length > 16384) throw limitExceeded('Too many control points')
  const pixels: XY[] = [],
    world: XY[] = []
  for (const point of points) {
    if (!point?.raster || !point.model) throw invalidInput('Invalid control point')
    pixels.push(pair(point.raster.x, point.raster.y))
    world.push(pair(point.model.x, point.model.y))
  }
  const pixelToWorld = fitPolynomial(pixels, world, order),
    worldToPixel = fitPolynomial(world, pixels, order)
  let maxWorldResidual = 0,
    maxPixelResidual = 0
  for (const { raster, model } of points) {
    const [u, v] = pixelToWorld(raster.x, raster.y),
      [x, y] = worldToPixel(model.x, model.y)
    maxWorldResidual = Math.max(maxWorldResidual, Math.hypot(u - model.x, v - model.y))
    maxPixelResidual = Math.max(maxPixelResidual, Math.hypot(x - raster.x, y - raster.y))
  }
  return Object.freeze({ order, pixelToWorld, worldToPixel, maxWorldResidual, maxPixelResidual })
}

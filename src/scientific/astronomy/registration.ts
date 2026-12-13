import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput } from '../../errors.ts'
import { positiveInteger, positiveValue } from './stack-common.ts'

export { alignedSource } from './registration-resample.ts'

export interface StarPosition {
  readonly x: number
  readonly y: number
}

/** Moving pixel centers to reference centers. x' = ax + by + tx, y' = cx + dy + ty. */
export interface StarTransform {
  readonly a: number
  readonly b: number
  readonly c: number
  readonly d: number
  readonly tx: number
  readonly ty: number
}

type Model = 'translation' | 'similarity' | 'affine'
export interface RegistrationOptions extends AbortOptions {
  readonly model?: Model
  /** Maximum inlier distance in reference pixels. Default 1.5. */
  readonly tolerance?: number
  /** Minimum number of consistent matches, including seed stars. */
  readonly minInliers?: number
}

export interface StarRegistration {
  readonly transform: StarTransform
  readonly inliers: number
  readonly rms: number
  /** Indices in each input catalog and residual in reference pixels. */
  readonly matches: readonly {
    readonly moving: number
    readonly reference: number
    readonly distance: number
  }[]
}

// Solve the 2D centered least squares problem. Centroid subtraction removes
// the translation column, and the similarity solution has c=-b, d=a.
function fitTransform(
  model: Model,
  moving: readonly StarPosition[],
  reference: readonly StarPosition[],
): StarTransform | undefined {
  let x = 0,
    y = 0,
    u = 0,
    v = 0
  const n = moving.length
  for (const p of moving) {
    x += p.x
    y += p.y
  }
  for (const q of reference) {
    u += q.x
    v += q.y
  }
  x /= n
  y /= n
  u /= n
  v /= n
  if (model === 'translation') return { a: 1, b: 0, c: 0, d: 1, tx: u - x, ty: v - y }
  let xx = 0,
    xy = 0,
    yy = 0,
    xu = 0,
    yu = 0,
    xv = 0,
    yv = 0
  for (let i = 0; i < n; i++) {
    const p = moving[i],
      q = reference[i]
    if (!p || !q) throw invalidInput('Unpaired stars')
    const dx = p.x - x,
      dy = p.y - y,
      du = q.x - u,
      dv = q.y - v
    xx += dx * dx
    xy += dx * dy
    yy += dy * dy
    xu += dx * du
    yu += dy * du
    xv += dx * dv
    yv += dy * dv
  }
  const norm = xx + yy
  if (!norm) return
  let a: number, b: number, c: number, d: number
  if (model === 'similarity') {
    a = (xu + yv) / norm
    b = (yu - xv) / norm
    c = -b
    d = a
  } else {
    const det = xx * yy - xy * xy
    if (det <= 1e-12 * norm * norm) return
    a = (yy * xu - xy * yu) / det
    b = (xx * yu - xy * xu) / det
    c = (yy * xv - xy * yv) / det
    d = (xx * yv - xy * xv) / det
  }
  if (Math.abs(a * d - b * c) <= 1e-12 * (a * a + b * b + c * c + d * d)) return
  return { a, b, c, d, tx: u - a * x - b * y, ty: v - c * x - d * y }
}

interface Pattern {
  readonly points: StarPosition[]
  readonly u: number
  readonly v: number
  readonly w: number
}
const distance = (p: StarPosition, q: StarPosition) => Math.hypot(p.x - q.x, p.y - q.y)
const area = (p: StarPosition, q: StarPosition, r: StarPosition) =>
  Math.abs((p.x - r.x) * (q.y - r.y) - (q.x - r.x) * (p.y - r.y))

// A triangle's opposite lengths share the similarity scale. For affine
// transforms the four opposite triangle areas share |det A| instead.
function patterns(points: readonly StarPosition[], affine: boolean): Pattern[] {
  const result: Pattern[] = []
  const add = (vertices: { point: StarPosition; size: number }[]) => {
    vertices.sort((p, q) => q.size - p.size)
    const scale = vertices[0]?.size ?? 0
    const smallest = vertices.at(-1)?.size ?? 0
    if (!scale || smallest < scale * 0.01) return
    result.push({
      points: vertices.map((row) => row.point),
      u: (vertices[1]?.size ?? 0) / scale,
      v: (vertices[2]?.size ?? 0) / scale,
      w: (vertices[3]?.size ?? 0) / scale,
    })
  }
  const n = Math.min(points.length, 16)
  for (let i = 0; i < n; i++) {
    const p = points[i]
    if (!p) continue
    for (let j = 0; j < i; j++) {
      const q = points[j]
      if (!q) continue
      for (let k = 0; k < j; k++) {
        const r = points[k]
        if (!r) continue
        if (!affine) {
          add([
            { point: p, size: distance(q, r) },
            { point: q, size: distance(p, r) },
            { point: r, size: distance(p, q) },
          ])
          continue
        }
        for (let l = 0; l < k; l++) {
          const s = points[l]
          if (s)
            add([
              { point: p, size: area(q, r, s) },
              { point: q, size: area(p, r, s) },
              { point: r, size: area(p, q, s) },
              { point: s, size: area(p, q, r) },
            ])
        }
      }
    }
  }
  return result
}

function* candidates(
  model: Model,
  moving: readonly StarPosition[],
  reference: readonly StarPosition[],
) {
  if (model === 'translation') {
    for (const p of moving.slice(0, 32)) {
      for (const q of reference.slice(0, 32))
        yield { a: 1, b: 0, c: 0, d: 1, tx: q.x - p.x, ty: q.y - p.y }
    }
    return
  }
  const refs = patterns(reference, model === 'affine').sort((a, b) => a.u - b.u)
  for (const source of patterns(moving, model === 'affine')) {
    let closest: Pattern | undefined
    let score = 0.025 ** 2
    for (const target of refs) {
      if (target.u < source.u - 0.025) continue
      if (target.u > source.u + 0.025) break
      const delta =
        (source.u - target.u) ** 2 + (source.v - target.v) ** 2 + (source.w - target.w) ** 2
      if (delta < score) {
        score = delta
        closest = target
      }
    }
    if (closest) {
      const t = fitTransform(model, source.points, closest.points)
      if (t) yield t
    }
  }
}

const cellKey = (x: number, y: number) => Math.imul(x, 73856093) ^ Math.imul(y, 19349663)

// Spatial hash collisions cost more candidate checks but never accept a
// match outside tolerance. Resolve collisions between stars in flux order.
function buildMatcher(
  moving: readonly StarPosition[],
  reference: readonly StarPosition[],
  radius: number,
) {
  const cells = new Map<number, number[]>()
  for (let i = 0; i < reference.length; i++) {
    const p = reference[i]
    if (!p) continue
    const key = cellKey(Math.floor(p.x / radius), Math.floor(p.y / radius))
    const bucket = cells.get(key)
    if (bucket) bucket.push(i)
    else cells.set(key, [i])
  }
  const used = new Uint8Array(reference.length)
  const nearest = new Int32Array(moving.length)
  return (t: StarTransform) => {
    let n = 0,
      squared = 0
    used.fill(0)
    nearest.fill(-1)
    for (let i = 0; i < moving.length; i++) {
      const p = moving[i]
      if (!p) continue
      const x = t.a * p.x + t.b * p.y + t.tx,
        y = t.c * p.x + t.d * p.y + t.ty
      const cx = Math.floor(x / radius),
        cy = Math.floor(y / radius)
      let best = -1,
        minimum = radius * radius
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const bucket = cells.get(cellKey(cx + dx, cy + dy))
          if (!bucket) continue
          for (const j of bucket) {
            const q = reference[j]
            if (!q || used[j]) continue
            const distance = (x - q.x) ** 2 + (y - q.y) ** 2
            if (distance <= minimum) {
              best = j
              minimum = distance
            }
          }
        }
      }
      if (best >= 0) {
        nearest[i] = best
        used[best] = 1
        n++
        squared += minimum
      }
    }
    return { n, squared, nearest }
  }
}

/** Deterministic consensus search on two catalogs sorted by decreasing brightness.
 * Seeds use the first 16 stars (32 for translation). Score and refine on up to 128.
 */
export function registerStars(
  movingCatalog: readonly StarPosition[],
  referenceCatalog: readonly StarPosition[],
  options: RegistrationOptions = {},
): StarRegistration {
  throwIfAborted(options.signal)
  const moving = movingCatalog.slice(0, 128),
    reference = referenceCatalog.slice(0, 128)
  const model = options.model ?? 'similarity'
  if (!['translation', 'similarity', 'affine'].includes(model))
    throw invalidInput('Unknown star registration model')
  for (const catalog of [moving, reference])
    for (const p of catalog) {
      if (
        !p ||
        !Number.isFinite(p.x) ||
        !Number.isFinite(p.y) ||
        Math.max(Math.abs(p.x), Math.abs(p.y)) > 1e12
      )
        throw invalidInput('Invalid star coordinates')
    }
  const required = model === 'translation' ? 3 : model === 'similarity' ? 4 : 5
  const min = positiveInteger(
    options.minInliers ??
      Math.max(required, Math.ceil(0.2 * Math.min(moving.length, reference.length))),
    'Inlier threshold',
    128,
  )
  if (min < required || moving.length < min || reference.length < min)
    throw invalidInput('Insufficient stars for independent registration checks')
  const tolerance = positiveValue(options.tolerance ?? 1.5, 'Registration tolerance')
  if (tolerance < 1e-8 || tolerance > 1e6)
    throw invalidInput('Registration tolerance is outside supported range')
  const match = buildMatcher(moving, reference, tolerance)
  let best: StarTransform | undefined
  let count = 0,
    squared = Infinity
  for (const transform of candidates(model, moving, reference)) {
    const score = match(transform)
    if (score.n > count || (score.n === count && score.squared < squared)) {
      best = transform
      count = score.n
      squared = score.squared
    }
  }
  if (!best || count < min) throw invalidInput('No consistent star registration found')
  for (let pass = 0; pass < 5; pass++) {
    const { nearest } = match(best)
    const from: StarPosition[] = [],
      to: StarPosition[] = []
    for (let i = 0; i < moving.length; i++) {
      const p = moving[i],
        q = reference[nearest[i] ?? -1]
      if (p && q) {
        from.push(p)
        to.push(q)
      }
    }
    const updated = fitTransform(model, from, to)
    if (!updated) throw invalidInput('Degenerate star configuration')
    const score = match(updated)
    if (score.n < count || (score.n === count && score.squared >= squared)) break
    count = score.n
    squared = score.squared
    best = updated
  }
  const { nearest } = match(best)
  const matches = []
  for (let i = 0; i < moving.length; i++) {
    const j = nearest[i] ?? -1
    const p = moving[i],
      q = reference[j]
    if (p && q) {
      const x = best.a * p.x + best.b * p.y + best.tx,
        y = best.c * p.x + best.d * p.y + best.ty
      matches.push({ moving: i, reference: j, distance: Math.hypot(x - q.x, y - q.y) })
    }
  }
  return { transform: best, inliers: count, rms: Math.sqrt(squared / count), matches }
}

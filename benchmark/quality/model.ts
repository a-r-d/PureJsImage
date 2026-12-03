export const formats = ['jpeg', 'webp', 'avif', 'jxl'] as const
export type Format = (typeof formats)[number]
export const targets = [50, 70, 90] as const

export interface Point {
  /** null means the encoder was called without a quality or mode setting. */
  setting: number | null
  bytes: number
  ssimulacra2: number
  butteraugli: number
  psnr: number | 'Infinity'
  encodedSha256: string
}

export interface Series {
  encoder: string
  parameter: 'quality' | 'Q' | 'distance'
  points: Point[]
  matchedBytes: (number | null)[]
}

export const chartScores = { min: 20, max: 95 } as const

export function chartLogSizeRange(points: readonly Pick<Point, 'bytes' | 'ssimulacra2'>[]) {
  const sizes = points
    .filter((p) => p.ssimulacra2 >= chartScores.min && p.ssimulacra2 <= chartScores.max)
    .map((p) => Math.log10(p.bytes / 1024))
  if (!sizes.length) return undefined
  return { min: Math.min(...sizes) - 0.055, max: Math.max(...sizes) + 0.055 }
}

// Defaults are separate markers. Only a fixed-setting encoder has no sweep.
export function encodedSweepKey(points: readonly Pick<Point, 'setting' | 'encodedSha256'>[]) {
  const sweep = points.filter((p) => p.setting !== null)
  return JSON.stringify((sweep.length ? sweep : points).map((p) => [p.setting, p.encodedSha256]))
}

// Intersect the target with each adjacent pair in setting order. Multiple
// crossings can occur on graphics. Use the cheapest crossing on the plotted
// log-byte axis. A stand-alone default can match exactly but forms no segment.
export function matchedBytes(
  points: readonly Pick<Point, 'setting' | 'bytes' | 'ssimulacra2'>[],
  target: number,
): number | null {
  let best = Infinity
  let previous: (typeof points)[number] | undefined
  for (const point of points) {
    const score = point.ssimulacra2
    if (score === target) best = Math.min(best, point.bytes)
    if (point.setting === null) continue
    if (previous && (previous.ssimulacra2 - target) * (score - target) < 0) {
      const t = (target - previous.ssimulacra2) / (score - previous.ssimulacra2)
      best = Math.min(best, previous.bytes * (point.bytes / previous.bytes) ** t)
    }
    previous = point
  }
  return Number.isFinite(best) ? Math.round(best) : null
}

import { expect, it } from 'vitest'
import { parsePath } from '../src/svg/path.ts'

const parse = (d: string, scale = 1) => parsePath(d, { remaining: 1024 }, scale)

it('parses implicit line pairs, compact decimal numbers, signs and repeated axis coordinates', () => {
  expect(parse(' \tm1e1,-2.5E+1 .25.75 +3-2\r\nh-2,4V0 1z ')).toEqual([
    [
      { x: 10, y: -25 },
      { x: 10.25, y: -24.25 },
      { x: 13.25, y: -26.25 },
      { x: 11.25, y: -26.25 },
      { x: 15.25, y: -26.25 },
      { x: 15.25, y: 0 },
      { x: 15.25, y: 1 },
    ],
  ])
  expect(parse('  ')).toEqual([])
})

it('preserves contour winding and restarts drawing at the initial point after close', () => {
  expect(parse('M2 3 12 3V13H2Z m2 2v6h6v-6z l1 2 3 4')).toEqual([
    [
      { x: 2, y: 3 },
      { x: 12, y: 3 },
      { x: 12, y: 13 },
      { x: 2, y: 13 },
    ],
    [
      { x: 4, y: 5 },
      { x: 4, y: 11 },
      { x: 10, y: 11 },
      { x: 10, y: 5 },
    ],
    [
      { x: 4, y: 5 },
      { x: 5, y: 7 },
      { x: 8, y: 11 },
    ],
  ])
})

it('resolves all relative Bézier controls from the start of each segment', () => {
  expect(parse('M1 2c2 6 4-6 6 0 2 6 4-6 6 0q3 8 6 0 3 8 6 0')).toEqual(
    parse('M1 2C3 8 5-4 7 2C9 8 11-4 13 2Q16 10 19 2Q22 10 25 2'),
  )
})

it('reflects the previous control only for successive curves of the same kind', () => {
  expect(parse('M1 2C3 4 5 8 7 2s4-6 6 0 4 6 6 0')).toEqual(
    parse('M1 2C3 4 5 8 7 2C9-4 11-4 13 2C15 8 17 8 19 2'),
  )
  expect(parse('M1 2q3 8 6 0T13 2 19 2')).toEqual(parse('M1 2Q4 10 7 2Q10-6 13 2Q16 10 19 2'))
  expect(parse('M2 3Q4 5 6 7S8 9 10 11t4 5Zt1 1')).toEqual(
    parse('M2 3Q4 5 6 7C6 7 8 9 10 11Q10 11 14 16ZQ2 3 3 4'),
  )
})

it('accepts packed arc flags, relative repeats, corrected radii and degenerate arcs', () => {
  expect(parse('M2 1a-2 2 0 016 0 0 3 0 10-4 1')).toEqual(parse('M2 1A3 3 0 0 1 8 1L4 2'))
  expect(parse('M2 3a4 4 45 0 0 0 0a2 0 0 01.5-1')).toEqual(parse('M2 3L2.5 2'))
})

it('bounds chord error on a magnified, counterclockwise large arc', () => {
  const scale = 16
  const [points] = parse('M10 0A10 10 0 1 0 0 10', scale)
  if (!points) throw new Error('Missing arc')
  expect(points.at(-1)).toEqual({ x: 0, y: 10 })
  expect(points.some(({ x }) => x < -9)).toBe(true)
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1],
      b = points[i]
    if (!a || !b) throw new Error('Missing segment')
    const radius = Math.hypot((a.x + b.x) / 2, (a.y + b.y) / 2)
    expect(Math.abs(10 - radius) * scale).toBeLessThanOrEqual(0.125)
  }
})

it.each(['Q15 60 30 0', 'C10 60 20 -60 30 0'])(
  'tracks %s within an eighth of an output pixel after magnification',
  (command) => {
    const scale = 8
    const [points] = parse(`M0 0${command}`, scale)
    if (!points) throw new Error('Missing contour')
    expect(points.at(-1)).toEqual({ x: 30, y: 0 })
    // Both curves have x(t) = 30t. Compare the line segments against their
    // analytic heights at the same x, independent of the subdivision pattern.
    let maximum = 0
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1]
      const b = points[i]
      if (!a || !b || a.x >= b.x) throw new Error('Invalid segment')
      for (let j = 0; j <= 16; j++) {
        const t = (a.x + (b.x - a.x) * (j / 16)) / 30
        const y = t * (1 - t) * (command.startsWith('Q') ? 120 : 180 * (1 - 2 * t))
        maximum = Math.max(maximum, Math.abs(y - (a.y + (b.y - a.y) * (j / 16))) * scale)
      }
    }
    expect(maximum).toBeLessThanOrEqual(0.125)
  },
)

it('bounds cumulative vertices including moves and rejects over-budget curves before expansion', () => {
  const budget = { remaining: 5 }
  parsePath('M0 0h1v1z', budget)
  parsePath('M1 1M2 2', budget)
  expect(budget.remaining).toBe(0)
  expect(() => parsePath('M0 0', budget)).toThrow(
    expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
  )
  expect(() => parse('M0 0C1e40 1 2 3 4 5')).toThrow(
    expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
  )
  expect(() => parse('M0 0A1e40 1e40 0 1 1 2 2')).toThrow(
    expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
  )
})

it('rejects unknown commands, invalid flags and malformed or nonfinite coordinates', () => {
  const invalid = expect.objectContaining({ code: 'INVALID_INPUT' })
  for (const path of [
    '0 0',
    'L1 2',
    'M',
    'M,1 1',
    'M1,,1',
    'M0 0,',
    'M0 0,L1 1',
    'M0 0Z1 2',
    'M0 0L1',
    'M0 0Q1 2 3',
    'M0 0c1 2 3 4 5',
    'M0 0S1 2 3',
    'M0 0t3',
    'M0 0a1 2 30 1 0',
    'M0 0A1 1 0 2 1 5 0',
    'M0 0A1 1 0 0 -1 5 0',
    'M0 0A1 1 0 0,,1 5 0',
    'M0 0A1e-320 1 0 1 1 5 0',
    'M0 0X1 2',
    'M0 0e+',
    'M1e999 0',
    'M1e308 0h1e308',
  ])
    expect(() => parse(path)).toThrow(invalid)
  for (const scale of [0, -1, NaN, Infinity]) expect(() => parse('M0 0', scale)).toThrow(invalid)
  expect(() => parse('M1e308 0', 10)).toThrow(invalid)
})

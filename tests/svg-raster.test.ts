import { describe, expect, it } from 'vitest'
import { createSvgRaster } from '../src/svg/raster.ts'

const red = [255, 0, 0, 255] as const
const rect = (x: number, y: number, width: number, height: number) => [
  { x, y },
  { x: x + width, y },
  { x: x + width, y: y + height },
  { x, y: y + height },
]

describe('filled SVG paths', () => {
  it('clips off-canvas contours and preserves an oppositely wound hole', () => {
    const pixels = new Uint8Array(3 * 3 * 4)
    const paint = createSvgRaster(pixels, 3, 3)
    const outer = rect(-1, -1, 5, 5)
    const inner = rect(1, 1, 1, 1)
    paint([outer, inner.toReversed()], red)
    expect(pixels.filter((_, i) => i % 4 === 3)).toEqual(
      Uint8Array.of(255, 255, 255, 255, 0, 255, 255, 255, 255),
    )
    paint([outer, inner], red)
    expect([...pixels.subarray(16, 20)]).toEqual(red)
  })

  it('uses fractional coverage at nonzero offsets and closes open contours', () => {
    const pixels = new Uint8Array(4 * 2 * 4)
    const paint = createSvgRaster(pixels, 4, 2)
    paint([rect(1.25, 1, 1, 1)], red)
    paint(
      [
        [
          { x: 3, y: 0 },
          { x: 4, y: 0 },
          { x: 3, y: 1 },
        ],
      ],
      red,
    )
    expect(pixels.filter((_, i) => i % 4 === 3)).toEqual(Uint8Array.of(0, 0, 0, 128, 0, 191, 64, 0))
  })

  it('splits self-intersections within a single pixel', () => {
    const pixel = new Uint8Array(4)
    createSvgRaster(
      pixel,
      1,
      1,
    )(
      [
        [
          { x: 0, y: 0 },
          { x: 1, y: 1 },
          { x: 0, y: 1 },
          { x: 1, y: 0 },
        ],
      ],
      red,
    )
    expect([...pixel]).toEqual([255, 0, 0, 128])
  })

  it('composites straight alpha and leaves untouched transparent colors alone', () => {
    const pixels = Uint8Array.of(0, 0, 255, 128, 0, 0, 255, 255, 90, 80, 70, 0)
    const paint = createSvgRaster(pixels, 3, 1)
    paint([rect(0, 0, 1.5, 1)], [255, 0, 0, 128])
    paint([rect(0, 0, 3, 1)], [0, 255, 0, 0])
    paint([rect(2, 0, 0.01, 1)], [255, 0, 0, 3])
    paint(
      [
        [],
        [
          { x: 0, y: 0 },
          { x: 3, y: 1 },
        ],
        rect(-10, -10, 2, 2),
      ],
      red,
    )
    expect([...pixels]).toEqual([170, 0, 85, 192, 64, 0, 191, 255, 90, 80, 70, 0])
  })

  it('handles near-horizontal edges at extreme coordinates and rejects unsafe geometry', () => {
    const pixel = new Uint8Array(4)
    const paint = createSvgRaster(pixel, 1, 1)
    paint(
      [
        [
          { x: -1e7, y: 0 },
          { x: 1e7, y: Number.MIN_VALUE },
          { x: 1e7, y: 1 },
          { x: -1e7, y: 1 },
        ],
      ],
      red,
    )
    expect([...pixel]).toEqual(red)
    expect(() => paint([rect(NaN, 0, 1, 1)], red)).toThrow(/coordinate/)
    expect(() => paint([rect(1e8, 0, 1, 1)], red)).toThrow(/coordinate limit/)
    expect(() => createSvgRaster(pixel, 2, 1)).toThrow(/dimensions/)
  })

  it('charges overlapping edge work across shapes in the same document', () => {
    const paint = createSvgRaster(new Uint8Array(4), 1, 1)
    // Each path has 5,000 simultaneous edges, even though the result is tiny.
    const repeated = [Array.from({ length: 5000 }, (_, i) => ({ x: 0.5, y: i % 2 }))]
    paint(repeated, red)
    paint(repeated, red)
    expect(() => paint(repeated, red)).toThrow(/SVG raster work limit/)
  })
})

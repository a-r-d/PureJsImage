import { describe, expect, it } from 'vitest'
import { defaultImageLimits } from '../src/limits.ts'
import { rasterizeSvg } from '../src/svg/index.ts'
import { paintSvgLabel } from '../src/svg/label.ts'
import { createSvgWorkBudget } from '../src/svg/raster.ts'
import { loadFont } from '../src/text/index.ts'
import { textFontFixture } from './text-font-fixture.ts'

// In this font A fills an 8 × 8 square directly above the baseline at size 16.
const label = {
  font: loadFont(textFontFixture()),
  x: 4,
  y: 10,
  size: 16,
  value: 'A',
  color: [255, 0, 0, 128],
} as const

describe('SVG label coverage', () => {
  it('charges the clipped mask and blending work even when a glyph is cached', () => {
    const pixels = new Uint8Array(16 * 14 * 4)
    paintSvgLabel(pixels, 16, 14, defaultImageLimits, label)
    const budget = createSvgWorkBudget()
    // Just enough for the 8 × 8 mask and copying the cached glyph into it.
    budget.remaining = 2 * 8 * 8
    const before = pixels.slice()
    expect(() => paintSvgLabel(pixels, 16, 14, defaultImageLimits, label, budget)).toThrow(
      /SVG raster work limit/,
    )
    expect(pixels).toEqual(before)
  })

  it('bounds label count, text length, font size and cumulative area across groups', () => {
    const group = (text: string) => `<g><text font-size="1024">${text}</text></g>`
    for (const markup of [
      '<text/>'.repeat(129),
      `<text>${'A'.repeat(4097)}</text>`,
      '<text font-size="1025">A</text>',
      group('A'.repeat(16)) + group('B'),
      '<text transform="translate(10000001 0)">A</text>',
    ]) {
      expect(() =>
        rasterizeSvg(`<svg width="1" height="1">${markup}</svg>`, { font: label.font }),
      ).toThrow(expect.objectContaining({ code: 'LIMIT_EXCEEDED' }))
    }
  })

  it('rejects text transforms the supplied font cannot reproduce', () => {
    for (const transform of ['rotate(45)', 'scale(1 2)', 'scale(-1)']) {
      const input = `<svg width="16" height="16"><text transform="${transform}">A</text></svg>`
      expect(() => rasterizeSvg(input, { font: label.font })).toThrow(
        expect.objectContaining({ code: 'UNSUPPORTED_OPERATION' }),
      )
    }
  })

  it('places the alphabetic baseline and blends just the glyph into the target', () => {
    const pixels = new Uint8Array(16 * 14 * 4)
    for (let i = 0; i < pixels.length; i += 4) pixels.set([0, 0, 255, 255], i)
    paintSvgLabel(pixels, 16, 14, defaultImageLimits, label)
    for (let y = 0; y < 14; y++) {
      for (let x = 0; x < 16; x++) {
        const p = (16 * y + x) * 4
        const filled = y >= 2 && y < 10 && x >= 4 && x < 12
        expect([...pixels.subarray(p, p + 4)]).toEqual(
          filled ? [128, 0, 127, 255] : [0, 0, 255, 255],
        )
      }
    }
  })

  it('clips a cached glyph above and left of the viewport without touching adjacent bytes', () => {
    const pixels = new Uint8Array(24)
    paintSvgLabel(pixels.subarray(4, 20), 4, 1, defaultImageLimits, { ...label, x: -6, y: 1 })
    expect([...pixels]).toEqual([
      0, 0, 0, 0, 255, 0, 0, 128, 255, 0, 0, 128, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    ])
  })

  it('keeps fractional x positioning and respects mask limits', () => {
    const pixels = new Uint8Array(16 * 14 * 4)
    paintSvgLabel(pixels, 16, 14, defaultImageLimits, { ...label, x: 0.5, y: 8 })
    expect([...pixels.subarray(0, 8)]).toEqual([255, 0, 0, 64, 255, 0, 0, 128])
    expect(() =>
      paintSvgLabel(pixels, 16, 14, { ...defaultImageLimits, maxPixels: 63 }, label),
    ).toThrow(/mask exceeds/)
  })
})

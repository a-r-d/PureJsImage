import { PNG } from 'pngjs'
import { describe, expect, it } from 'vitest'
import { createImageLibrary as browserLibrary } from '../src/browser.ts'
import { netpbmCodec } from '../src/codec-entries/netpbm.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import { explainImage } from '../src/explain.ts'
import { createImageLibrary, ImageError, type TextOptions } from '../src/index.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { blendMode } from '../src/rgba.ts'
import { prepareText } from '../src/pipeline.ts'
import { loadFont, loadFontAsync, measureText, type TextFont } from '../src/text/index.ts'
import {
  attachedComposite,
  pairPositioningFixture,
  tableOffset,
  textFontFixture,
  woffFixture,
} from './text-font-fixture.ts'

const readPng = (bytes: Uint8Array) => PNG.sync.read(Buffer.from(bytes))
const font = loadFont(textFontFixture())
const base = (width = 32, height = 36, color = [0, 0, 0, 0]) => {
  const png = new PNG({ width, height })
  for (let p = 0; p < png.data.length; p += 4) png.data.set(color, p)
  return PNG.sync.write(png)
}
const images = createImageLibrary([pngCodec])
const image = async (text: string, options: Partial<TextOptions> = {}, bytes = base()) =>
  readPng(
    await (await images.open(bytes))
      .text(text, { font, size: 16, left: 0, top: 0, color: '#f06428', ...options })
      .png()
      .toUint8Array(),
  )
const pixel = (png: PNG, x: number, y: number) => [
  ...png.data.subarray((y * png.width + x) * 4, (y * png.width + x + 1) * 4),
]
const alpha = (png: PNG, x: number, y: number) => pixel(png, x, y)[3]
const error = (code: string) => expect.objectContaining({ name: 'ImageError', code })

describe('measureText', () => {
  const style = { font, size: 16 }

  it('uses the same advances, wrapping and line placement as text()', async () => {
    const options = { ...style, maxWidth: 19, lineHeight: 16, align: 'right' } as const
    const measured = measureText('A AB', options)
    expect(measured).toEqual({ width: 18, boxWidth: 19, height: 32, lineCount: 2 })
    const input = await images.open(base())
    const aligned = await input.text('A AB', options).toRaw()
    const placed = await input
      .text('A\nAB', { ...options, left: 32 - measured.boxWidth, top: 36 - measured.height })
      .toRaw()
    expect(aligned.data).toEqual(placed.data)
    expect(aligned.data[(8 * 32 + 22) * 4 + 3]).toBe(255)
    expect(aligned.data[(24 * 32 + 14) * 4 + 3]).toBe(255)
  })

  it('compares fractional advances before rounding and allows one oversized glyph per line', () => {
    const small = { font, size: 10, maxWidth: 12.5 }
    expect(measureText('AA', small)).toEqual({ width: 13, boxWidth: 13, height: 10, lineCount: 1 })
    expect(measureText('AA', { ...small, maxWidth: 12 })).toEqual({
      width: 7,
      boxWidth: 12,
      height: 22,
      lineCount: 2,
    })
    expect(measureText('C', { ...style, maxWidth: 10 })).toEqual({
      width: 14,
      boxWidth: 10,
      height: 16,
      lineCount: 1,
    })
  })

  it('counts blank lines, spacing and Unicode code points independent of paint', () => {
    expect(measureText('', { ...style, maxWidth: 80 })).toEqual({
      width: 0,
      boxWidth: 0,
      height: 0,
      lineCount: 0,
    })
    expect(measureText('😀?\r\n\n  \r', { ...style, color: 'transparent', left: -999 })).toEqual({
      width: 18,
      boxWidth: 18,
      height: 70,
      lineCount: 4,
    })
    expect(measureText('  ', style)).toEqual({ width: 8, boxWidth: 8, height: 16, lineCount: 1 })
  })

  it('uses GPOS kerning before deciding whether to wrap a pair', () => {
    const options = { ...style, maxWidth: 16 }
    const adjusted = loadFont(textFontFixture({ gpos: pairPositioningFixture(2, true) }))
    expect(measureText('AB', options).lineCount).toBe(2)
    expect(measureText('AB', { ...options, font: adjusted })).toEqual({
      width: 16,
      boxWidth: 16,
      height: 16,
      lineCount: 1,
    })
  })

  it('measures layouts larger than a mask and enforces text input limits', () => {
    const text = 'A'.repeat(16_384)
    expect(measureText(text, { font, size: 4096 })).toEqual({
      width: 41_943_040,
      boxWidth: 41_943_040,
      height: 4096,
      lineCount: 1,
    })
    expect(() => measureText(`${text}A`, style)).toThrow(error('LIMIT_EXCEEDED'))
    for (const options of [
      undefined,
      {},
      { font: {}, size: 16 },
      { ...style, maxWidth: 0 },
      { ...style, lineHeight: NaN },
      { ...style, size: 4097 },
    ]) {
      expect(() => Reflect.apply(measureText, undefined, ['A', options])).toThrow(
        error('INVALID_INPUT'),
      )
    }
    expect(() => Reflect.apply(measureText, undefined, [null, style])).toThrow(
      error('INVALID_INPUT'),
    )
  })

  it('leaves render-only font providers usable for drawing', async () => {
    const legacy: TextFont = {
      [prepareText](value, options) {
        return { type: 'text', render: font[prepareText](value, options).render }
      },
    }
    expect(() => measureText('A', { font: legacy, size: 16 })).toThrow(
      error('UNSUPPORTED_OPERATION'),
    )
    expect((await image('A', { font: legacy })).data).toEqual((await image('A')).data)
  })
})

describe('TrueType text in the image pipeline', () => {
  it.each([4, 12] as const)(
    'loads Unicode cmap %i, uses glyph zero, and owns its input',
    async (cmap) => {
      const bytes = textFontFixture({ cmap, longLoca: cmap === 12 })
      const padded = new Uint8Array(bytes.length + 10)
      padded.set(bytes, 5)
      const loaded = loadFont(cmap === 4 ? padded.subarray(5, -5) : bytes.buffer)
      padded.fill(0)
      bytes.fill(0)
      const png = await image('A?', { font: loaded })
      expect(alpha(png, 7, 4)).toBe(255)
      expect(alpha(png, 10, 10)).toBe(255)
      expect(alpha(png, 12, 10)).toBe(0)
      if (cmap === 12)
        expect((await image('😀', { font: loaded })).data).toEqual((await image('C')).data)
    },
  )

  it('rasterizes quadratic arcs, composite scales, holes, and overlapping contours', async () => {
    const c = await image('C')
    expect(alpha(c, 10, 8)).toBe(255)
    expect(alpha(c, 10, 7)).toBe(0)
    expect(alpha(c, 12, 8)).toBe(0)
    const d = await image('D')
    expect(alpha(d, 1, 7)).toBe(255)
    expect(alpha(d, 3, 7)).toBe(0)
    const e = await image('E')
    expect(alpha(e, 4, 8)).toBeGreaterThan(180)
    expect(alpha(e, 4, 7)).toBe(0)
    expect(alpha(e, 0, 8)).toBe(0)
    const f = await image('F')
    expect(f.data).toEqual((await image('A')).data)
  })

  it('decodes repeated flags and signed short deltas into the same outline', async () => {
    const packed = loadFont(textFontFixture({ compactSquare: true }))
    expect((await image('A', { font: packed })).data).toEqual((await image('A')).data)
  })

  it('inserts the implied midpoints of a contour made entirely of quadratic controls', async () => {
    const implicit = loadFont(
      textFontFixture({
        square: [
          [
            [0, 4, false],
            [4, 8, false],
            [8, 4, false],
            [4, 0, false],
          ],
        ],
      }),
    )
    const explicit = loadFont(
      textFontFixture({
        square: [
          [
            [2, 2],
            [0, 4, false],
            [2, 6],
            [4, 8, false],
            [6, 6],
            [8, 4, false],
            [6, 2],
            [4, 0, false],
          ],
        ],
      }),
    )
    const a = await image('A', { font: implicit })
    expect(alpha(a, 4, 8)).toBe(255)
    expect(a.data).toEqual((await image('A', { font: explicit })).data)
  })

  it('integrates crossing contours without cancelling opposite winding within a pixel', async () => {
    const f = loadFont(
      textFontFixture({
        square: [
          [
            [0, 0],
            [8, 8],
            [0, 8],
            [8, 0],
          ],
        ],
      }),
    )
    const png = await image('A', { font: f, size: 2 })
    expect(alpha(png, 0, 1)).toBe(128)
    expect(alpha(png, 1, 1)).toBe(0)
  })

  it('aligns component points and inherits the chosen component advance', async () => {
    const f = loadFont(textFontFixture({ composite: attachedComposite() }))
    const c = await image('C', { font: f })
    expect(alpha(c, 15, 6)).toBe(255)
    expect(alpha(c, 16, 6)).toBe(0)
    const cc = await image('CC', { font: f })
    expect(alpha(cc, 25, 6)).toBe(255)
    expect(alpha(cc, 26, 6)).toBe(0)
  })

  it('requires explicit conversion from high-precision base samples', async () => {
    const pgm = new Uint8Array([
      ...new TextEncoder().encode('P5\n2 2\n65535\n'),
      ...new Uint8Array(8),
    ])
    const raw = await createImageLibrary([netpbmCodec, pngCodec]).open(pgm)
    const opts = { font, size: 16, left: 0, top: -4, color: '#ff0000' } as const
    await expect(raw.text('A', opts).png().toUint8Array()).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
    const png = readPng(
      await raw.convertPixelFormat({ format: 'gray8' }).text('A', opts).png().toUint8Array(),
    )
    expect(pixel(png, 1, 1)).toEqual([54, 54, 54, 255])
  })

  it('integrates diagonal pixel coverage and blends straight source-over alpha', async () => {
    const b = await image('B')
    expect(pixel(b, 0, 4)).toEqual([240, 100, 40, 128])
    expect(pixel(b, 1, 4)).toEqual([0, 0, 0, 0])
    const bg = base(32, 36, [20, 40, 100, 128])
    const a = await image('A', { color: '#c8643280', opacity: 0.5 }, bg)
    expect(pixel(a, 0, 4)).toEqual([92, 64, 80, 160])
    expect(pixel(a, 8, 4)).toEqual([20, 40, 100, 128])
  })

  it('applies legacy pair kerning, word wrapping, fallback breaks and pixel line height', async () => {
    const ab = await image('AB')
    expect(alpha(ab, 8, 11)).toBe(255)
    const wrapped = await image('A AB', { maxWidth: 19, align: 'right', lineHeight: 16 })
    expect(alpha(wrapped, 9, 4)).toBe(255)
    expect(alpha(wrapped, 8, 4)).toBe(0)
    expect(alpha(wrapped, 1, 20)).toBe(255)
    expect(alpha(wrapped, 9, 27)).toBe(255)
    const broken = await image('AA', { maxWidth: 12, align: 'center', lineHeight: 10 })
    expect(alpha(broken, 1, 14)).toBe(255)
    expect(alpha(broken, 0, 14)).toBe(0)
    expect((await image('A\r\nA', { lineHeight: 10 })).data).toEqual(
      (await image('A\nA', { lineHeight: 10 })).data,
    )
  })

  it.each([1, 2] as const)(
    'uses GPOS pair format %i in preference to kern, including extension lookups',
    async (format) => {
      for (const extended of [false, true]) {
        const f = loadFont(textFontFixture({ gpos: pairPositioningFixture(format, extended) }))
        const ab = await image('AB', { font: f })
        expect(alpha(ab, 13, 11)).toBe(128)
        expect(alpha(ab, 14, 11)).toBe(0)
        // An uncovered left glyph has no adjustment.
        const ba = await image('BA', { font: f })
        expect(alpha(ba, 10, 4)).toBe(255)
        expect(alpha(ba, 9, 4)).toBe(0)
      }
    },
  )

  it('uses southeast gravity by default and offsets override one axis at a time', async () => {
    const input = await images.open(base(20, 20))
    const paint = async (options: Partial<TextOptions>) =>
      readPng(
        await input
          .text('A', { font, size: 16, ...options })
          .png()
          .toUint8Array(),
      )
    expect(alpha(await paint({}), 10, 8)).toBe(255)
    expect(alpha(await paint({ gravity: 'center' }), 5, 6)).toBe(255)
    expect(alpha(await paint({ left: 0 }), 0, 8)).toBe(255)
    expect(alpha(await paint({ top: 0 }), 10, 4)).toBe(255)
  })

  it('clips cached and uncached glyphs at every edge with identical coverage', async () => {
    const reference = await image('B')
    for (const [dx, dy] of [
      [-3, 0],
      [0, -7],
      [27, 0],
      [0, 27],
      [-100, -100],
    ] as const) {
      for (const loaded of [font, loadFont(textFontFixture())]) {
        const png = await image('B', { font: loaded, left: dx, top: dy })
        for (let y = 0; y < png.height; y++)
          for (let x = 0; x < png.width; x++) {
            const sx = x - dx,
              sy = y - dy
            expect(alpha(png, x, y)).toBe(
              sx >= 0 && sx < 32 && sy >= 0 && sy < 36 ? alpha(reference, sx, sy) : 0,
            )
          }
      }
    }
  })

  it('keeps empty, transparent, offscreen and whitespace-only overlays byte-identical', async () => {
    const input = await images.open(base())
    const original = await input.png().toUint8Array()
    for (const [value, options] of [
      ['', {}],
      ['A', { opacity: 0 }],
      ['A', { color: 'transparent' }],
      ['   ', {}],
      ['A', { left: -99 }],
    ] as const) {
      expect(
        await input
          .text(value, { font, size: 16, ...options })
          .png()
          .toUint8Array(),
      ).toEqual(original)
    }
  })

  it('shares Node and browser pixels, converts RGB text to gray and preserves operation order', async () => {
    const bytes = base(32, 32, [60, 60, 60, 255])
    const node = await images.open(bytes)
    const browser = await browserLibrary([pngCodec]).open(new Blob([Uint8Array.from(bytes)]))
    const options = { font, size: 16, left: 0, top: 0, color: '#ff0000' } as const
    const png = await node.resize({ width: 16 }).grayscale().text('A', options).png().toUint8Array()
    const browserBytes = await browser
      .resize({ width: 16 })
      .grayscale()
      .text('A', options)
      .png()
      .toUint8Array()
    expect(readPng(browserBytes).data).toEqual(readPng(png).data)
    expect(pixel(readPng(png), 7, 4)).toEqual([54, 54, 54, 255])
    const early = readPng(await node.text('A', options).resize({ width: 16 }).png().toUint8Array())
    expect(pixel(early, 7, 4)).toEqual([60, 60, 60, 255])
    const plan = await explainImage(node.text('A', options).png())
    expect(JSON.stringify(plan)).toContain('"text"')
  })

  it('validates public options when the operation is added and snapshots the style', async () => {
    const input = await images.open(base())
    for (const options of [
      undefined,
      {},
      null,
      { font: {}, size: 12 },
      { font, size: 0 },
      { font, size: Infinity },
      { font, size: 16, align: 'middle' },
      { font, size: 16, color: 'red' },
      { font, size: 16, left: 0.5 },
      { font, size: 16, opacity: 2 },
      { font, size: 16, lineHeight: 0 },
      { font, size: 16, maxWidth: NaN },
      { font, size: 16, gravity: 'bottom' },
    ]) {
      expect(() => Reflect.apply(input.text, input, ['A', options])).toThrow(error('INVALID_INPUT'))
    }
    expect(() => input.text('A'.repeat(16385), { font, size: 16 })).toThrow(error('LIMIT_EXCEEDED'))
    const style = { font, size: 16, left: 0, top: 0 }
    const saved = input.text('A', style)
    style.left = 30
    expect(alpha(readPng(await saved.png().toUint8Array()), 0, 4)).toBe(255)
  })
})

describe('font file limits', () => {
  it('rejects unsupported wrappers, truncated directories and out-of-range offsets with ImageError', () => {
    for (const tag of ['OTTO', 'wOFF', 'wOF2', 'ttcf']) {
      const input = textFontFixture()
      input.set(new TextEncoder().encode(tag))
      expect(() => loadFont(input)).toThrow(error('UNSUPPORTED_FORMAT'))
    }
    for (const length of [0, 8, 100, 300])
      expect(() => loadFont(textFontFixture().slice(0, length))).toThrow(ImageError)
    for (const [tag, offset, n] of [
      ['loca', 4, 65000],
      ['cmap', 2, 65000],
      ['head', 18, 0],
      ['maxp', 4, 0],
      ['hhea', 34, 500],
    ] as const) {
      const bytes = textFontFixture()
      new DataView(bytes.buffer).setUint16(tableOffset(bytes, tag) + offset, n)
      expect(() => loadFont(bytes)).toThrow(error('INVALID_INPUT'))
    }
  })

  it('bounds glyph-local reads and rejects cyclic and missing components', () => {
    for (const mutation of ['points', 'cycle', 'missing']) {
      const bytes = textFontFixture()
      const v = new DataView(bytes.buffer)
      const loca = tableOffset(bytes, 'loca')
      const glyph =
        tableOffset(bytes, 'glyf') + 2 * v.getUint16(loca + (mutation === 'points' ? 2 : 4) * 2)
      if (mutation === 'points') v.setUint16(glyph + 10, 100)
      else v.setUint16(glyph + 12, mutation === 'cycle' ? 4 : 999)
      expect(() => loadFont(bytes)).toThrow(error('INVALID_INPUT'))
    }
  })

  it('rejects out-of-table pair positions and glyph maps before use', () => {
    const gpos = textFontFixture({ gpos: pairPositioningFixture(2) })
    new DataView(gpos.buffer).setUint16(tableOffset(gpos, 'GPOS') + 8, 65535)
    expect(() => loadFont(gpos)).toThrow(error('INVALID_INPUT'))
    const cmap = textFontFixture({ cmap: 4 })
    // The first segment uses an indexed glyph array.
    new DataView(cmap.buffer).setUint16(tableOffset(cmap, 'cmap') + 12 + 34, 65000)
    expect(() => loadFont(cmap)).toThrow(error('INVALID_INPUT'))
  })

  it('clips before allocating oversized glyphs and honors the image byte limit', () => {
    const small = font[prepareText]('A', { font, size: 4096, left: 0, top: -2048 }).render(
      2,
      2,
      defaultImageLimits,
      'rgba8',
    )
    expect(small?.top).toBe(0)
    expect(small?.bottom).toBe(2)
    expect(() =>
      font[prepareText]('A', { font, size: 16 }).render(
        32,
        32,
        { ...defaultImageLimits, maxDecodedBytes: 32 },
        'rgba8',
      ),
    ).toThrow(error('LIMIT_EXCEEDED'))
  })
})

describe('OpenType CFF 1 text', () => {
  it('uses Type 2 masks, local and global subroutines, cubic outlines and accented endchar', async () => {
    const loaded = loadFont(textFontFixture({ cff: {} }))
    const square = await image('A', { font: loaded })
    expect(square.data).toEqual((await image('A')).data)
    const arch = await image('E', { font: loaded })
    expect(alpha(arch, 4, 5)).toBe(0)
    expect(alpha(arch, 4, 6)).toBeGreaterThan(200)
    expect(alpha(arch, 0, 6)).toBe(0)
    const accent = await image('C', { font: loaded })
    expect(alpha(accent, 2, 2)).toBe(255)
    expect(alpha(accent, 4, 2)).toBe(0)
    expect(alpha(accent, 0, 4)).toBe(255)
    const blank = await image(' ', { font: loaded })
    expect(blank.data.every((value) => value === 0)).toBe(true)
  })

  it.each([0, 3] as const)(
    'selects local subroutines through CID FDSelect format %i',
    async (cid) => {
      const loaded = loadFont(textFontFixture({ cff: { cid } }))
      expect((await image('A', { font: loaded })).data).toEqual((await image('A')).data)
      const small = await image('C', { font: loaded })
      expect(alpha(small, 3, 8)).toBe(255)
      expect(alpha(small, 4, 8)).toBe(0)
      expect(alpha(small, 3, 7)).toBe(0)
    },
  )

  it('reads multi-byte masks and shares the operand stack across a terminating subroutine', async () => {
    const num = (...args: number[]) => args.map((n) => n + 139)
    const charstring = [
      ...Array<number>(16).fill(139),
      18, // eight horizontal stems
      139,
      140,
      19,
      0x0e,
      0x0b, // one implicit vertical stem, two mask bytes
      139,
      139,
      21, // origin
      ...num(32, 4),
      12,
      12, // 32 / 4 = 8
      ...num(3),
      12,
      20, // transient[3] = 8
      ...num(0, 3),
      12,
      21, // dx = 0, dy = transient[3]
      33,
      10, // call the second local subroutine, which ends the entire glyph
    ]
    const localSubrs = [
      [...num(0, 8, 8, 0, 0, -8), 5, 11],
      [5, ...num(8, 0, 0, -8), 5, 14],
    ]
    const loaded = loadFont(textFontFixture({ cff: { charstring, localSubrs } }))
    expect((await image('A', { font: loaded })).data).toEqual((await image('A')).data)
  })

  it('rejects out-of-range CID dictionary indexes and incomplete glyph ranges', () => {
    for (const fdSelection of [
      [0, 0, 0, 0, 0, 0, 0, 0, 2], // FDArray contains only two dictionaries
      [3, 0, 1, 0, 1, 0, 0, 8], // missing glyph zero
      [3, 0, 1, 0, 0, 0, 0, 7], // short sentinel
      [3, 0, 2, 0, 0, 0, 0, 0, 1, 0, 8], // empty range
      [4], // CFF2-only format
    ])
      expect(() => loadFont(textFontFixture({ cff: { cid: 3, fdSelection } }))).toThrow(
        error('INVALID_INPUT'),
      )
  })

  it('renders compact line, curve and flex forms like their explicit relative paths', async () => {
    const nums = (...args: number[]) => args.map((n) => 139 + n)
    const render = async (ops: readonly number[]) =>
      (
        await image('A', {
          font: loadFont(textFontFixture({ cff: { charstring: [139, 139, 21, ...ops, 14] } })),
          size: 32,
        })
      ).data
    const cases = [
      [
        [...nums(4, 8, -4), 6],
        [...nums(4, 0, 0, 8, -4, 0), 5],
      ],
      [
        [...nums(8, 4, -8), 7],
        [...nums(0, 8, 4, 0, 0, -8), 5],
      ],
      [
        [...nums(1, 2, 3, 2, 3, 1, 1, -4, -1), 26],
        [...nums(1, 2, 3, 2, 0, 3, 0, 1, 1, -4, 0, -1), 8],
      ],
      [
        [...nums(1, 2, 3, 2, 3), 27],
        [...nums(2, 1, 3, 2, 3, 0), 8],
      ],
      [
        [...nums(3, 2, 1, 2, 2, 1, 2, 1, 1), 31],
        [...nums(3, 0, 2, 1, 0, 2, 0, 2, 1, 2, 1, 1), 8],
      ],
      [
        [...nums(3, 2, 1, 2, 1), 30],
        [...nums(0, 3, 2, 1, 2, 1), 8],
      ],
      [
        [...nums(1, 3, 3, 3, 2, 0, 0, -6), 24],
        [...nums(1, 3, 3, 3, 2, 0), 8, ...nums(0, -6), 5],
      ],
      [
        [...nums(0, 6, 1, 3, 3, -3, 2, -6), 25],
        [...nums(0, 6), 5, ...nums(1, 3, 3, -3, 2, -6), 8],
      ],
      [
        [...nums(2, 1, 3, 2, 1, 1, 2), 12, 34],
        [...nums(2, 0, 1, 3, 2, 0, 1, 0, 1, -3, 2, 0), 8],
      ],
      [
        [...nums(2, 1, 1, 3, 2, 1, 1, -1, 2), 12, 36],
        [...nums(2, 1, 1, 3, 2, 0, 1, 0, 1, -1, 2, -3), 8],
      ],
      [
        [...nums(1, 3, 1, 2, 2, 1, 1, -2, 1, -3, 2), 12, 37],
        [...nums(1, 3, 1, 2, 2, 1, 1, -2, 1, -3, 2, -1), 8],
      ],
      [
        [...nums(1, 3, 1, 2, 2, 1, 1, -2, 1, -3, 2, -1, 50), 12, 35],
        [...nums(1, 3, 1, 2, 2, 1, 1, -2, 1, -3, 2, -1), 8],
      ],
    ] as const
    for (const [compact, explicit] of cases)
      expect(await render(compact)).toEqual(await render(explicit))
  })

  it('rejects malformed operands, subroutine calls, hints, coordinates and expansion at load time', () => {
    const rejected = (charstring: number[], localSubrs?: number[][]) => () =>
      loadFont(textFontFixture({ cff: { charstring, ...(localSubrs && { localSubrs }) } }))
    for (const bytes of [
      [255, 0, 1],
      [28, 0],
      [247],
      [12],
      [0],
      [11],
      [139, 5],
      [139, 139, 21, 139, 8, 14],
      [139, 139, 1, 19],
      [139, 139, 21],
      [32, 12, 18, 10],
      [33, 10, 14],
      [139, 139, 21, 139, 139, 139, 139, 14],
      [139, 140, 12, 12, 139, 12, 12, 14],
      [139, 171, 12, 20, 14],
      [139, 139, 21, 12, 38, 14],
    ])
      expect(rejected(bytes)).toThrow(error('INVALID_INPUT'))
    expect(rejected([...Array<number>(49).fill(139), 14])).toThrow(error('LIMIT_EXCEEDED'))
    expect(rejected([32, 10, 14], [[32, 10, 11]])).toThrow(error('LIMIT_EXCEEDED'))
    const repeatCall = (n: number) => [...Array<number[]>(20).fill([n, 10]).flat(), 11]
    expect(
      rejected(
        [36, 10, 14],
        [[139, 12, 18, 11], repeatCall(32), repeatCall(33), repeatCall(34), repeatCall(35)],
      ),
    ).toThrow(error('LIMIT_EXCEEDED'))
    const hints = [...Array<number>(48).fill(139), 1]
    expect(rejected([...hints, ...hints, ...hints, ...hints, 139, 139, 3, 14])).toThrow(
      error('LIMIT_EXCEEDED'),
    )
  })

  it('rejects a missing CFF table, CFF2 and out-of-bounds CFF indexes', () => {
    const otto = textFontFixture({ cff: {} })
    const base = tableOffset(otto, 'CFF ')
    otto[base + 7] = 0xff // first Name INDEX offset
    expect(() => loadFont(otto)).toThrow(error('INVALID_INPUT'))
    const cff2 = textFontFixture({ cff: {} })
    const firstTable = tableOffset(cff2, 'CFF ')
    for (let i = 12; i < firstTable; i += 16)
      if (String.fromCharCode(...cff2.subarray(i, i + 4)) === 'CFF ') cff2[i + 3] = 50
    expect(() => loadFont(cff2)).toThrow(/CFF2/)
  })
})

describe('WOFF 1 fonts', () => {
  it.each([true, false])(
    'matches raw TrueType and raw CFF with compression enabled=%s',
    async (compress) => {
      for (const options of [{}, { cff: {} }, { cff: { cid: 3 as const } }]) {
        const sfnt = textFontFixture(options)
        const woff = await woffFixture(sfnt, compress)
        const padded = new Uint8Array(woff.length + 16)
        padded.set(woff, 8)
        const promise = loadFontAsync(padded.subarray(8, -8))
        padded.fill(0)
        const loaded = await promise
        const style = { size: 19, maxWidth: 28, align: 'right' } as const
        const actual = await image('AB CE', { ...style, font: loaded })
        expect(actual.data).toEqual(
          (await image('AB CE', { ...style, font: await loadFontAsync(sfnt) })).data,
        )
      }
    },
  )

  it('bounds the WOFF directory, compressed input and exact table expansion', async () => {
    const bytes = await woffFixture(textFontFixture())
    const reject = async (edit: (v: DataView) => void, code = 'INVALID_INPUT') => {
      const copy = bytes.slice()
      edit(new DataView(copy.buffer))
      await expect(loadFontAsync(copy)).rejects.toMatchObject({ code, name: 'ImageError' })
    }
    // OS/2 is the first table. It compresses to less than its declared 96 bytes.
    const entry = 44
    const v = new DataView(bytes.buffer)
    expect(v.getUint32(entry)).toBe(0x4f532f32)
    expect(v.getUint32(entry + 8)).toBeLessThan(95)
    await reject((v) => v.setUint32(8, bytes.length + 1))
    await reject((v) => v.setUint16(12, 0))
    await reject((v) => v.setUint16(12, 257), 'LIMIT_EXCEEDED')
    await reject((v) => v.setUint16(14, 1))
    await reject((v) => v.setUint32(16, 0xffffffff))
    await reject((v) => v.setUint32(entry + 12, 0xffffffff), 'LIMIT_EXCEEDED')
    await reject((v) => v.setUint32(entry + 8, 97))
    await reject((v) => v.setUint32(entry + 4, 0))
    await reject((v) => v.setUint32(entry + 4, bytes.length))
    await reject((v) => v.setUint32(entry + 20, v.getUint32(entry)))
    await reject((v) => v.setUint32(entry + 24, v.getUint32(entry + 4)))
    await reject((v) => v.setUint32(entry + 12, 95)) // long output, same padded total
    await reject((v) => {
      v.setUint32(entry + 12, 97)
      v.setUint32(16, v.getUint32(16) + 4)
    }) // short output
    await reject((v) => v.setUint8(v.getUint32(entry + 4), 0xff)) // invalid zlib header
    await reject((v) => v.setUint32(28, 99))
    await reject((v) => {
      v.setUint32(36, 44)
      v.setUint32(40, 8)
    })
    await expect(loadFontAsync(bytes.subarray(0, 43))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    const woff2 = bytes.slice()
    // WOFF2 has its own defined signature, wOF2.
    woff2.set(new TextEncoder().encode('wOF2'))
    await expect(loadFontAsync(woff2)).rejects.toThrow(/WOFF2/)
    expect(() => loadFont(bytes)).toThrow(/loadFontAsync/)
  })
})

describe('fractional horizontal glyph placement', () => {
  it('keeps all four quarter-pixel phases in a single font cache', async () => {
    for (const loaded of [font, loadFont(textFontFixture({ cff: {} }))]) {
      // At 10 px, A is 5 px wide and its advance is 6.25 px.
      const paint = (left: number) => image('AAAAA', { font: loaded, size: 10, left })
      const a = await paint(0)
      expect([0, 5, 6, 11, 12, 17, 18, 23, 24, 25].map((x) => alpha(a, x, 4))).toEqual([
        255, 0, 191, 64, 128, 128, 64, 191, 0, 255,
      ])
      const b = await paint(-7)
      for (let x = 0; x < 25; x++) expect(alpha(b, x, 4)).toBe(alpha(a, x + 7, 4))
      expect((await paint(0)).data).toEqual(a.data)
      const fresh = loadFont(textFontFixture())
      expect((await image('AAAAA', { font: fresh, size: 10, left: -7 })).data).toEqual(b.data)
    }
  })

  it('includes pair kerning before quantization and carries an unrounded pen', async () => {
    const bytes = textFontFixture()
    new DataView(bytes.buffer).setInt16(tableOffset(bytes, 'kern') + 22, -1)
    const kerned = await image('AB', { font: loadFont(bytes), size: 10 })
    // (10 - 1) * 10/16 = 5.625, rounded to 5.75. A ends at x=5.
    expect(alpha(kerned, 5, 7)).toBe(64)
    const long = await image('AAAAAAAAA', { size: 10.2 }, base(64, 18))
    // Ninth origin is exactly x=51 despite fractional intermediate advances.
    expect(alpha(long, 50, 5)).toBe(0)
    expect(alpha(long, 51, 5)).toBe(255)
  })
})

it('multiplies glyph colors against the background', async () => {
  const black = base(32, 36, [0, 0, 0, 255])
  expect((await image('A', {}, black)).data).not.toEqual(readPng(black).data)
  expect((await image('A', { blend: blendMode('multiply') }, black)).data).toEqual(
    readPng(black).data,
  )
})

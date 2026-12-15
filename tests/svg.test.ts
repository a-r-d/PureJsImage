import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { jpegCodec } from '../src/codec-entries/jpeg.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import { webpCodec } from '../src/codec-entries/webp.ts'
import { createImageLibrary } from '../src/index.ts'
import { rasterizeSvg } from '../src/svg/index.ts'
import { loadFont } from '../src/text/index.ts'
import { textFontFixture } from './text-font-fixture.ts'

const images = createImageLibrary([pngCodec, jpegCodec, webpCodec])
const source = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="24" viewBox="0 0 16 12">
  <rect width="16" height="12" fill="white"/>
  <g transform="translate(2,1)" fill="#333">
    <path d="M0 0 H4 V6 H0 Z"/>
    <rect x="6" y="2" width="4" height="6" fill="#999999"></rect>
    <polygon points="10 8, 12 8, 12 10, 10 10" />
  </g>
</svg>`

describe('static SVG', () => {
  it('accepts XML 1.0 with a BOM, XML whitespace and paired quote marks', () => {
    const declaration = `\uFEFF<?xml\nversion = '1.0' encoding\t= "Utf-8" standalone='yes' ?>`
    const input = `${declaration}\n<!-- icon -->${source}<!-- end -->\r\n`
    expect(rasterizeSvg(input)).toEqual(rasterizeSvg(source))
    for (const directive of [
      '<?xml version="1.1"?>',
      '<?xml version="1.0" encoding="utf-16"?>',
      '<?xml-stylesheet href="style.css"?>',
      '<?xml version="1.0"?><?xml version="1.0"?>',
    ]) {
      expect(() => rasterizeSvg(directive + source)).toThrowError(
        expect.objectContaining({ code: 'UNSUPPORTED_OPERATION' }),
      )
    }
  })

  it('infers a missing dimension and applies rotations, reflections and inherited paint', async () => {
    for (const dimension of ['width="32px"', 'height="24"']) {
      const input = `<svg ${dimension} viewBox="0 0 16 12">
        <g fill-opacity=".25" fill="red">
          <rect x="1" y="2" width="4" height="6" transform="rotate(90 8 8)"/>
          <rect x="4" y="3" width="4" height="4" transform="matrix(-1 0 0 1 10 0)"
                fill="#0f0" fill-opacity=".5" opacity=".5"/>
          <circle cx="2" cy="2" r="2" transform="scale(0)"/>
        </g></svg>`
      const expected = await sharp(Buffer.from(input)).ensureAlpha().raw().toBuffer()
      const rendered = rasterizeSvg(input)
      expect([rendered.width, rendered.height]).toEqual([32, 24])
      expect(Buffer.from(rendered.data)).toEqual(expected)
    }
  })

  it('keeps a fractional inferred dimension until rounding the output canvas', () => {
    const landscape =
      '<svg width="5" viewBox="0 0 3 2"><rect width="3" height="2" fill="white"/></svg>'
    const portrait =
      '<svg height="5" viewBox="0 0 2 3"><rect width="2" height="3" fill="white"/></svg>'
    const wide = rasterizeSvg(landscape, { width: 300 })
    const tall = rasterizeSvg(portrait, { height: 300 })
    expect([wide.width, wide.height]).toEqual([300, 200])
    expect([tall.width, tall.height]).toEqual([200, 300])
    for (const { data } of [wide, tall]) expect(data.every((byte) => byte === 255)).toBe(true)
    expect(rasterizeSvg('<svg width="1" viewBox="0 0 10 1"/>', { scale: 20 })).toMatchObject({
      width: 20,
      height: 2,
    })
    expect(rasterizeSvg('<svg width="7" viewBox="0 0 2 1"/>', { width: 61 }).height).toBe(31)
  })

  it('applies the root transform outside the viewBox and child transforms inside it', async () => {
    const svg = `<svg width="8" height="4" viewBox="0 0 4 2" transform="translate(1 0)">
      <rect width="1" height="1"/>
      <g transform="translate(1 1)"><rect width="1" height="1"/></g>
    </svg>`
    const { data } = rasterizeSvg(svg)
    expect(Buffer.from(data)).toEqual(await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer())
    const scaled = rasterizeSvg(svg, { scale: 2 })
    const row = (y: number) =>
      Array.from({ length: 12 }, (_, x) => scaled.data[y * scaled.stride + x * 4 + 3])
    expect(row(0)).toEqual([0, 0, 255, 255, 255, 255, 0, 0, 0, 0, 0, 0])
    expect(row(4)).toEqual([0, 0, 0, 0, 0, 0, 255, 255, 255, 255, 0, 0])
  })

  it('renders translucent lines and zero-width strokes without an extra layer', () => {
    const lines = Array.from({ length: 32 }, (_, i) => {
      const y = 1 + i * 32
      return `<line x2="1024" y1="${y}" y2="${y}" stroke="red" opacity=".5"/>`
    })
    const svg = `<svg width="1024" height="1024">${lines.join('')}
      <rect y="2" width="1" height="1" stroke="red" stroke-width="0" opacity=".5"/>
    </svg>`
    const { data, stride } = rasterizeSvg(svg, { limits: { maxDecodedBytes: 1024 * 1024 * 4 } })
    expect([...data.subarray(0, 4)]).toEqual([255, 0, 0, 64])
    expect(data[2 * stride + 3]).toBe(128)
    expect(data[993 * stride + 1023 * 4 + 3]).toBe(64)
  })

  it('uses the supplied radius for both axes of an ellipse unless the other is explicit', async () => {
    for (const radii of ['rx="6"', 'ry="6"', 'rx="6" ry="0"']) {
      const input = `<svg width="16" height="16"><ellipse cx="8" cy="8" ${radii}/></svg>`
      const expected = await sharp(Buffer.from(input)).ensureAlpha().raw().toBuffer()
      const { data } = rasterizeSvg(input)
      let error = 0
      for (let i = 3; i < data.length; i += 4)
        error += Math.abs((data[i] ?? 0) - (expected[i] ?? 0))
      expect(error / 256).toBeLessThan(2)
    }
  })

  it('agrees with an independent SVG renderer through the PNG, lossless WebP and JPEG pipelines', async () => {
    const raw = rasterizeSvg(source)
    const reference = await sharp(Buffer.from(source)).ensureAlpha().raw().toBuffer()
    expect(Buffer.from(raw.data)).toEqual(reference)
    const image = images.fromRaw(raw.data, raw)
    for (const output of [
      image.png(),
      image.webp({ lossless: true }),
      image.jpeg({ quality: 100 }),
    ]) {
      const pixels = await sharp(await output.toBuffer())
        .ensureAlpha()
        .raw()
        .toBuffer()
      expect(pixels.length).toBe(reference.length)
      let peak = 0
      for (let i = 0; i < pixels.length; i++)
        peak = Math.max(peak, Math.abs((pixels[i] ?? 0) - (reference[i] ?? 0)))
      expect(peak).toBeLessThanOrEqual(2)
    }
  })

  it('clips curved edges and preserves alpha with the default centered viewBox', async () => {
    const input =
      '<svg width="64" height="32" viewBox="-8 -8 16 16"><ellipse rx="6" ry="5" fill="blue" fill-opacity=".5"/><circle cx="4" r="2" fill="#00f" opacity=".75"/></svg>'
    const expected = await sharp(Buffer.from(input)).ensureAlpha().raw().toBuffer()
    const { data } = rasterizeSvg(input)
    let error = 0
    for (let i = 3; i < data.length; i += 4) error += Math.abs((data[i] ?? 0) - (expected[i] ?? 0))
    expect(error / (64 * 32)).toBeLessThan(1)
    expect(data[3]).toBe(0)
    expect(data[(16 * 64 + 32) * 4 + 3]).toBe(128)
  })

  it('paints a chart label with an explicit font on its baseline in document order', () => {
    const input = `<?xml version="1.0"?>
      <svg viewBox="0 0 16 16"><!-- chart --><g fill="red" transform="translate(1 2) scale(2)">
      <text font-size="8" x="1" y="5"> A </text></g><rect x="3" y="4" width="1" height="1"/></svg>`
    const { data } = rasterizeSvg(input, { font: loadFont(textFontFixture()) })
    const pixel = (x: number, y: number) => [
      ...data.subarray((y * 16 + x) * 4, (y * 16 + x + 1) * 4),
    ]
    expect(pixel(3, 4)).toEqual([0, 0, 0, 255])
    expect(pixel(4, 4)).toEqual([255, 0, 0, 255])
    expect(pixel(10, 11)).toEqual([255, 0, 0, 255])
    expect(pixel(10, 12)).toEqual([0, 0, 0, 0])
    expect(() => rasterizeSvg(input)).toThrowError(
      expect.objectContaining({ code: 'UNSUPPORTED_OPERATION' }),
    )
  })

  it('clips transformed groups, gradients and strokes in local user space', async () => {
    const xml = `<svg width="24" height="16" xmlns:xlink="http://www.w3.org/1999/xlink">
      <defs><clipPath id="frame"><path transform="translate(1,2)" d="M0 0H8V8H0Z"/></clipPath>
      <linearGradient id="paint"><stop stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient></defs>
      <g transform="translate(4,1)" clip-path="url(#frame)">
      <rect width="14" height="12" fill="url(#paint)"/>
      <path d="M0 6H12" stroke="white" stroke-width="2"/></g></svg>`
    const reference = await sharp(Buffer.from(xml)).ensureAlpha().raw().toBuffer()
    const { data } = rasterizeSvg(xml)
    for (const [i, v] of data.entries())
      expect(Math.abs(reference.readUInt8(i) - v)).toBeLessThanOrEqual(1)
  })

  it('clips to empty coverage and rejects external, recursive or unsupported clip paths', () => {
    const wrap = (clip: string, content: string) =>
      `<svg width="8" height="8"><defs><clipPath id="c">${clip}</clipPath></defs>${content}</svg>`
    const rect = '<rect width="8" height="8" clip-path="url(#c)"/>'
    expect(rasterizeSvg(wrap('<circle r="0"/>', rect)).data.some(Boolean)).toBe(false)
    for (const xml of [
      wrap(rect, rect),
      wrap('<g><rect/></g>', rect),
      wrap('<path/>', '<rect clip-path="url(https://example.org/c.svg#c)"/>'),
      wrap('<use href="#c"/>', rect),
    ])
      expect(() => rasterizeSvg(xml)).toThrowError(
        expect.objectContaining({ code: 'UNSUPPORTED_OPERATION' }),
      )
  })

  it('rejects active content and unsupported painting instead of silently ignoring it', () => {
    for (const item of [
      '<image href="https://example.org/pic.png"/>',
      '<script/>',
      '<g onclick="x()"/>',
      '<rect fill="url(#g)"/>',
      '<rect fill="url(https://example.org/paint.svg#paint)" opacity="0"/>',
      '<rect style="fill:url(https://example.org/paint.svg#paint)"/>',
      '<rect clip-path="url(#clip)"/>',
      '<path fill-rule="invalid"/>',
      '<text>&custom;</text>',
      '<text><tspan>nested</tspan></text>',
      '<style>@import "https://example.org/styles.css"</style>',
      '<svg/>',
      '<use/>',
      '<foreignObject/>',
    ]) {
      expect(() => rasterizeSvg(`<svg width="8" height="8">${item}</svg>`)).toThrowError(
        expect.objectContaining({ code: 'UNSUPPORTED_OPERATION' }),
      )
    }
    expect(() => rasterizeSvg(`<!DOCTYPE svg>${source}`)).toThrow(/directive/)
  })

  it('bounds input, canvas, transforms, nesting and element count', () => {
    for (const svg of [
      '<svg width="65537" height="1"/>',
      '<svg width="4097" height="4096"/>',
      '<svg width="1" viewBox="0 0 1 65537"/>',
      '<svg width="1" height="1"><rect x="1e8" width="2" height="2"/></svg>',
      '<svg width="1" height="1"><path d="M1e8 1 H0"/></svg>',
      '<svg width="1" height="1"><rect x="1e8" width="2" height="2" fill="none"/></svg>',
      `<svg width="1" height="1"><path d="M0 0${'H1'.repeat(65534)}"/><rect width="1" height="1"/></svg>`,
      `<svg ${Array.from({ length: 33 }, (_, i) => `x${i}=""`).join(' ')}/>`,
      `<svg width="1" height="1">${'<g>'.repeat(50)}${'</g>'.repeat(50)}</svg>`,
      `<svg width="1" height="1">${'<g/>'.repeat(4096)}</svg>`,
      `<svg width="1" height="1"><g transform="${'translate(1) '.repeat(33)}"/></svg>`,
    ]) {
      expect(() => rasterizeSvg(svg)).toThrowError(
        expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
      )
    }
    for (const limits of [{ maxPixels: 700 }, { maxDecodedBytes: 3000 }, { maxInputBytes: 100 }])
      expect(() => rasterizeSvg(source, { limits })).toThrowError(
        expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
      )
    const multibyte = `<!--é-->${source}`
    expect(() =>
      rasterizeSvg(multibyte, { limits: { maxInputBytes: multibyte.length } }),
    ).toThrowError(expect.objectContaining({ code: 'LIMIT_EXCEEDED' }))
  })

  it('validates the limits object at the JavaScript boundary', () => {
    for (const options of [null, [], { limits: null }, { limits: 1 }, { limits: [] }])
      expect(() => Reflect.apply(rasterizeSvg, undefined, [source, options])).toThrowError(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      )
  })

  it('rejects malformed or ambiguous markup', () => {
    for (const svg of [
      '<svg width="1" width="2" height="2"/>',
      `<?xml version="1.0'?>${source}`,
      `<?xml version='1.0' encoding='UTF-8"?>${source}`,
      `<?xml VERSION="1.0"?>${source}`,
      `<?xml version="1.0" standalone="maybe"?>${source}`,
      `\v${source}`,
      source.replace('<svg ', '<svg\u00a0'),
      `${source}<!-- broken -- comment -->`,
      '<svg width="1" height="1"><text>]]></text></svg>',
      '<svg width="1" height="1"><rect fill="none" opacity="bad"/></svg>',
      `<svg width="${'1'.repeat(100000)}x" height="1"/>`,
      source + source,
      source.slice(0, -6),
      source.replace('</g>', '</x>'),
      source.replace('width="32"', 'width="1e999"'),
      source.replace('translate(2,1)', 'translate(,)'),
    ]) {
      expect(() => rasterizeSvg(svg)).toThrowError(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      )
    }
  })
})

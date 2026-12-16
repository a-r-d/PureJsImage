import { Image as ImageScript } from 'imagescript'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { rasterizeSvg } from '../src/svg/index.ts'

const doc = (body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="12" height="8">${body}</svg>`
const canvas = '<rect width="12" height="8" fill="red"/>'
const unsupported = expect.objectContaining({ code: 'UNSUPPORTED_OPERATION' })

function row(xml: string, y: number) {
  const { data, stride } = rasterizeSvg(xml)
  return Array.from(data.subarray(y * stride, (y + 1) * stride)).filter((_, i) => i % 4 === 3)
}

describe('local SVG references and layers', () => {
  it('renders directly at the requested output size and charges only the resulting canvas', () => {
    const big = '<svg width="80000" height="40000"><path d="M0 0H40000V40000H0Z"/></svg>'
    const icon = rasterizeSvg(big, { width: 4, limits: { maxPixels: 8, maxDecodedBytes: 32 } })
    expect(icon).toMatchObject({ width: 4, height: 2, stride: 16 })
    expect(Array.from(icon.data.filter((_, i) => i % 4 === 3))).toEqual([
      255, 255, 0, 0, 255, 255, 0, 0,
    ])
    expect(rasterizeSvg(big, { height: 2 })).toEqual(icon)
    expect(rasterizeSvg(big, { scale: 0.00005 })).toEqual(icon)
    expect(() => rasterizeSvg(big, { width: 5, limits: { maxPixels: 8 } })).toThrowError(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    )
    for (const options of [
      { height: 1, width: 2 },
      { width: 1, scale: 2 },
      { scale: 0 },
      { width: NaN },
      { height: 0.5 },
      { scale: Infinity },
    ])
      expect(() => rasterizeSvg(big, options)).toThrowError(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      )
  })

  it('aligns, crops and stretches viewBox content as requested', () => {
    const xml = (aspect: string) => `<svg width="12" height="8" viewBox="0 0 2 2"
      preserveAspectRatio="${aspect}"><rect width="2" height="1"/></svg>`
    expect(row(xml('xMaxYMin meet'), 0)).toEqual([
      0, 0, 0, 0, 255, 255, 255, 255, 255, 255, 255, 255,
    ])
    expect(row(xml('xMinYMin slice'), 5)).toEqual(Array(12).fill(255))
    expect(row(xml('none'), 0)).toEqual(Array(12).fill(255))
    expect(row(xml('none'), 5).some(Boolean)).toBe(false)
    expect(() => rasterizeSvg(xml('left'))).toThrowError(unsupported)
  })

  it('clips symbols without a viewBox, including empty and partially visible viewports', () => {
    const tile = '<symbol id="s"><rect x="-1" width="20" height="8"/></symbol>'
    expect(row(doc(`${tile}<use href="#s" x="4" width="3" height="2"/>`), 1)).toEqual([
      0, 0, 0, 0, 255, 255, 255, 0, 0, 0, 0, 0,
    ])
    expect(row(doc(`${tile}<use href="#s" width="0"/>`), 0).some(Boolean)).toBe(false)
    expect(row(doc(`${tile}<use href="#s" x="-2" width="4" height="3"/>`), 1)).toEqual([
      255, 255, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    ])
    expect(() => rasterizeSvg(doc(`${tile}<use href="#s" width="-1"/>`))).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    )
  })

  it('sizes symbols from the closest viewport in user coordinates', () => {
    const xml = doc(`<symbol id="tile" viewBox="0 0 3 2"><rect width="3" height="2"/></symbol>
      <symbol id="board" viewBox="0 0 6 4"><use href="#tile"/></symbol>
      <use href="#board"/>`)
    expect(row(xml, 7)).toEqual(Array(12).fill(255))
  })

  it('scopes effects on a use element to its translated position', async () => {
    const xml = doc(`<defs>
      <clipPath id="clip"><rect width="3" height="3"/></clipPath>
      <rect id="tile" width="5" height="5" fill="blue"/>
      </defs><use href="#tile" x="4" y="2" clip-path="url(#clip)"/>`)
    const expected = await sharp(Buffer.from(xml)).ensureAlpha().raw().toBuffer()
    expect(Buffer.from(rasterizeSvg(xml).data)).toEqual(expected)
    expect(row(xml, 3)).toEqual([0, 0, 0, 0, 255, 255, 255, 0, 0, 0, 0, 0])
  })

  it('keeps small repeated symbols within their own layer budget', () => {
    const uses = Array.from(
      { length: 64 },
      (_, i) => `<use href="#s" x="${i * 16}" width="8" height="8"/>`,
    ).join('')
    const xml = `<svg width="1024" height="1024">
      <symbol id="s" viewBox="0 0 8 8"><rect width="8" height="8"/></symbol>${uses}</svg>`
    const maxDecodedBytes = 1024 * 1024 * 4 + 8 * 8 * 4
    const { data } = rasterizeSvg(xml, { limits: { maxDecodedBytes } })
    for (let x = 0; x < 1024; x++) expect(data[x * 4 + 3]).toBe(x % 16 < 8 ? 255 : 0)
    expect(() =>
      rasterizeSvg(xml, { limits: { maxDecodedBytes: maxDecodedBytes - 1 } }),
    ).toThrowError(expect.objectContaining({ code: 'LIMIT_EXCEEDED' }))
  })

  it('inherits mask paint at the definition and resolves user-space percentages against the viewport', () => {
    const xml = doc(`<defs style="fill:white"><mask id="m" maskUnits="userSpaceOnUse"
      x="25%" y="0" width="50%" height="100%"><rect width="12" height="8"/></mask></defs>
      <g fill="black" mask="url(#m)">${canvas}</g>`)
    expect(row(xml, 3)).toEqual([0, 0, 0, 255, 255, 255, 255, 255, 255, 0, 0, 0])
    const defaults = xml.replace('x="25%" y="0" width="50%" height="100%"', 'width="4" height="4"')
    expect(row(defaults, 0)[0]).toBe(255)
    expect(row(defaults, 0)[3]).toBe(0)
    expect(row(defaults, 4)[0]).toBe(0)
  })

  it('resolves forward links and inherits paint independently on each instance', () => {
    const xml = doc(`
      <use href="#tile" color="blue" x="1" y="1"/>
      <use xlink:href="#tile" color="red" x="8" y="2"/>
      <defs><g id="tile" transform="translate(1 1)">
        <rect width="2" height="1" fill="currentColor"/>
      </g></defs>`)
    const { data } = rasterizeSvg(xml)
    const expected = new Uint8Array(data.length)
    expected.set([0, 0, 255, 255, 0, 0, 255, 255], 4 * (12 * 2 + 2))
    expected.set([255, 0, 0, 255, 255, 0, 0, 255], 4 * (12 * 3 + 9))
    expect(data).toEqual(expected)
  })

  it('centers a symbol viewBox and clips overflowing geometry to the instance', () => {
    const xml = doc(`<symbol id="tile" viewBox="1 1 2 2">
      <rect x="1" y="0" width="2" height="4"/></symbol>
      <use href="#tile" x="2" y="2" width="8" height="4"/>`)
    expect(row(xml, 1).some(Boolean)).toBe(false)
    expect(row(xml, 2)).toEqual([0, 0, 0, 0, 255, 255, 255, 255, 0, 0, 0, 0])
    expect(row(xml, 6).some(Boolean)).toBe(false)
  })

  it('applies opacity once to overlapping children and to fill and stroke', () => {
    const xml = doc(`<g opacity="50%"><rect width="8" height="4"/>
      <rect x="4" width="8" height="4"/></g>
      <rect y="5" width="12" height="2" stroke="blue" stroke-width="2" opacity=".5"/>`)
    expect(row(xml, 2)).toEqual(Array(12).fill(128))
    expect(row(xml, 5)).toEqual(Array(12).fill(128))
  })

  it('unions clip siblings and intersects clips on nested groups', () => {
    const xml = doc(`<clipPath id="both"><rect width="4" height="8"/>
      <rect x="8" width="4" height="8"/></clipPath>
      <clipPath id="middle"><rect x="2" width="8" height="8"/></clipPath>
      <g clip-path="url(#middle)"><g clip-path="url(#both)">${canvas}</g></g>`)
    expect(row(xml, 2)).toEqual([0, 0, 255, 255, 0, 0, 0, 0, 255, 255, 0, 0])
  })

  it('respects even-odd fill and clip rules independently of winding', () => {
    const path = '<path d="M0 0H12V8H0Z M4 1H8V7H4Z"/>'
    const expected = [255, 255, 255, 255, 0, 0, 0, 0, 255, 255, 255, 255]
    expect(row(doc(path), 3)).toEqual(Array(12).fill(255))
    expect(row(doc(`<g fill-rule="evenodd">${path}</g>`), 3)).toEqual(expected)
    expect(
      row(
        doc(`<clipPath id="hole" clip-rule="evenodd">${path}</clipPath>
      <g clip-path="url(#hole)">${canvas}</g>`),
        3,
      ),
    ).toEqual(expected)
  })

  it('uses luminance times alpha by default and honors alpha-only mask regions', () => {
    const xml = (attrs: string, fill = '#808080', opacity = 0.5) =>
      doc(`
      <mask id="m" ${attrs}><rect width="12" height="8" fill="${fill}" opacity="${opacity}"/></mask>
      <g mask="url(#m)">${canvas}</g>`)
    expect(row(xml(''), 3)).toEqual(Array(12).fill(64))
    // Fully opaque RGB (30,153,162) has exactly 127.5 luma.
    expect(row(xml('', '#1e99a2', 1), 3)).toEqual(Array(12).fill(128))
    const region = 'mask-type="alpha" maskUnits="userSpaceOnUse" x="2" y="1" width="3" height="4"'
    expect(row(xml(region), 3)).toEqual([0, 0, 128, 128, 128, 0, 0, 0, 0, 0, 0, 0])
    expect(row(xml(region), 6).some(Boolean)).toBe(false)
  })

  it('clips default mask regions to the geometry before stroke expansion', async () => {
    const xml = `<svg xmlns="http://www.w3.org/2000/svg" width="8" height="4">
      <mask id="m"><rect width="8" height="4" fill="white"/></mask>
      <rect x="3" y="1" width="2" height="2" mask="url(#m)" stroke="blue" stroke-width="6"/>
    </svg>`
    expect(row(xml, 1)).toEqual([0, 0, 51, 255, 255, 51, 0, 0])
    const expected = await sharp(Buffer.from(xml)).ensureAlpha().raw().toBuffer()
    const { data } = rasterizeSvg(xml)
    for (let i = 3; i < data.length; i += 4)
      expect(Math.abs(Number(data[i]) - expected.readUInt8(i))).toBeLessThanOrEqual(1)
  })

  it('tracks unpainted bounds through groups, symbols and nested mask layers', () => {
    const xml = doc(`<mask id="m"><rect width="12" height="8" fill="white"/></mask>
      <symbol id="s"><rect x="2" y="3" width="2" height="2" stroke="blue" stroke-width="6"/></symbol>
      <g transform="translate(2 0)" mask="url(#m)">
        <use href="#s" x="1" width="8" height="8"/>
      </g>`)
    expect(row(xml, 3)).toEqual([0, 0, 0, 0, 51, 255, 255, 51, 0, 0, 0, 0])
    const both = xml.replace('<use ', '<use mask="url(#m)" ')
    expect(row(both, 3)).toEqual([0, 0, 0, 0, 10, 255, 255, 10, 0, 0, 0, 0])
    const line = xml.replace(
      '<use href="#s" x="1" width="8" height="8"/>',
      '<line x1="1" x2="7" y1="3" y2="3" stroke="blue" stroke-width="2"/>',
    )
    expect(rasterizeSvg(line).data.some(Boolean)).toBe(false)
  })

  it('requires a user-space region when text prevents determining the object bounds', () => {
    const xml = doc(
      '<mask id="m"><rect width="12" height="8" fill="white"/></mask><text mask="url(#m)">A</text>',
    )
    expect(() => rasterizeSvg(xml)).toThrow(/user-space SVG mask region for text/)
  })

  it('matches an independent render of a masked, styled gradient with an off-center focus', async () => {
    const xml = doc(`<defs>
      <radialGradient id="glow" fx="30%" fy="25%">
        <stop style="stop-color:white"/><stop offset="1" stop-color="red"/>
      </radialGradient>
      <mask id="m"><rect width="12" height="8" fill="#aaa"/></mask>
      <g id="lights"><rect width="12" height="8" fill="url(#glow)"/>
        <rect x="2" y="2" width="2" height="2" fill="blue"/></g>
      </defs><rect width="12" height="8" fill="white"/>
      <use href="#lights" opacity=".8" mask="url(#m)"/>`)
    const { data } = rasterizeSvg(xml)
    const reference = await sharp(Buffer.from(xml)).ensureAlpha().raw().toBuffer()
    for (const [i, value] of data.entries())
      expect(Math.abs(reference.readUInt8(i) - value)).toBeLessThanOrEqual(2)
  })

  it('keeps a styled badge close to ImageScript at multiple output sizes', async () => {
    const xml = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="32" viewBox="0 0 64 32">
      <style>.trail {stroke: navy; stroke-dasharray: 4 2; stroke-linecap: round}</style>
      <defs>
        <radialGradient id="paint" fx="42%">
          <stop stop-color="#ff9"/><stop offset="1" stop-color="#e64"/>
        </radialGradient>
        <mask id="screen" maskUnits="userSpaceOnUse" x="0" y="0" width="64" height="32"><rect width="64" height="32" fill="#ccc"/></mask>
        <symbol id="badge" viewBox="0 0 20 20">
          <rect width="20" height="20" rx="4" fill="url(#paint)"/>
          <path fill="white" fill-rule="evenodd" d="M3 3h14v14H3z M6 6h8v8H6z"/>
        </symbol>
      </defs>
      <rect width="64" height="32" fill="#ccc"/>
      <g opacity=".75" mask="url(#screen)">
        <use href="#badge" x="4" y="6" width="20" height="20"/>
        <use href="#badge" x="20" y="6" width="20" height="20"/>
      </g>
      <path class="trail" d="M46 6a10 10 0 0 1 0 20" fill="none" stroke-width="2"/>
    </svg>`
    for (const options of [{}, { width: 32 }, { height: 48 }, { scale: 2 }]) {
      const rendered = rasterizeSvg(xml, options)
      const reference = await ImageScript.renderSVG(xml, options)
      expect([rendered.width, rendered.height]).toEqual([reference.width, reference.height])
      let total = 0,
        maximum = 0
      for (const [i, value] of rendered.data.entries()) {
        const error = Math.abs(Number(reference.bitmap[i]) - value)
        total += error
        maximum = Math.max(maximum, error)
      }
      // The two rasterizers antialias small curved edges differently.
      expect(total / rendered.data.length).toBeLessThan(0.4)
      expect(maximum).toBeLessThanOrEqual(32)
    }
  })

  it('rejects external, ambiguous, cyclic and unsupported references', () => {
    for (const content of [
      '<use href="other.svg#tile"/>',
      '<use href="#missing"/>',
      '<use href="#a" xlink:href="#b"/>',
      '<use id="a" href="#b"/><use id="b" href="#a"/>',
      '<g id="g"><use href="#g"/></g>',
      '<mask id="m"><g mask="url(#m)"/></mask><g mask="url(#m)"/>',
      '<defs><filter id="f"><feOffset id="p"/></filter></defs><use href="#p"/>',
      '<defs><g id="a"/><g id="a"/></defs>',
      '<mask id="m" maskContentUnits="objectBoundingBox"/><rect mask="url(#m)"/>',
      '<clipPath id="c"><title>ignored</title></clipPath>',
      '<title onload="foo()">a</title>',
      '<radialGradient id="g" fx="110%"><stop/></radialGradient><rect fill="url(#g)" width="5" height="5"/>',
    ])
      expect(() => rasterizeSvg(doc(content))).toThrowError(unsupported)
  })

  it('bounds recursive expansion and charges temporary layers against decoded bytes', () => {
    const defs = Array.from(
      { length: 14 },
      (_, i) => `<g id="t${i + 1}"><use href="#t${i}"/><use href="#t${i}"/></g>`,
    ).join('')
    const limited = expect.objectContaining({ code: 'LIMIT_EXCEEDED' })
    expect(() =>
      rasterizeSvg(doc(`<defs><g id="t0"/>${defs}</defs><use href="#t14"/>`)),
    ).toThrowError(limited)
    const limits = { maxDecodedBytes: 12 * 8 * 4 }
    expect(rasterizeSvg(doc(canvas), { limits }).width).toBe(12)
    expect(() => rasterizeSvg(doc(`<g opacity=".5">${canvas}</g>`), { limits })).toThrowError(
      limited,
    )
  })
})

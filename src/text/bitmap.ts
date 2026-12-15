import { invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'
import type { RawPixels } from '../raw-output.ts'
import { checkedRows } from '../rgba-rows.ts'
import { parseXmlDocument } from '../xml.ts'
import type { WorkBudget } from './outlines.ts'
import type { Rect } from './raster.ts'

type Attributes = Readonly<Record<string, string>>
type Entry = { name: string; attributes: Attributes }

function records(source: string): Entry[] {
  if (typeof source !== 'string' || source.length > 2 ** 20)
    throw invalidInput('Expected a BMFont descriptor up to 1 MiB')
  if (source.trimStart().startsWith('<')) {
    const root = parseXmlDocument(source, { maxElements: 32768, maxDepth: 5 })
    if (root.name !== 'font') throw invalidInput('Expected a BMFont XML file')
    return root.children.flatMap((e) => [e, ...e.children])
  }
  const entries: Entry[] = []
  for (const text of source.split(/\r?\n/)) {
    const name = /^\s*(\w+)/.exec(text)?.[1]
    if (!name) continue
    const attributes: Record<string, string> = Object.create(null)
    for (const m of text.matchAll(/(\w+)=(?:"([^"]*)"|([^\s"]+))/g)) {
      if (m[1]) attributes[m[1]] = m[2] ?? m[3] ?? ''
    }
    if (entries.length === 32768) throw limitExceeded('Too many BMFont records')
    entries.push({ name, attributes })
  }
  return entries
}

function integer(attrs: Attributes, key: string, min = 0, max = 65535) {
  const s = attrs[key]
  if (!s || !/^-?\d+$/.test(s) || Number(s) < min || Number(s) > max)
    throw invalidInput(`Invalid BMFont ${key}`)
  return Number(s)
}

export function bitmapFace(source: string, pages: readonly RawPixels[]) {
  const entries = records(source)
  const info = entries.find((x) => x.name === 'info')?.attributes
  const common = entries.find((x) => x.name === 'common')?.attributes
  if (!info || !common) throw invalidInput('Missing BMFont metrics')
  const units = integer(info, 'size', 1, 4096)
  const height = integer(common, 'lineHeight', 1)
  const ascent = integer(common, 'base')
  if (common.packed && common.packed !== '0')
    throw unsupportedOperation('Packed bitmap fonts are unsupported')
  if (!Array.isArray(pages) || pages.length !== integer(common, 'pages', 1, 256))
    throw invalidInput('Missing bitmap font pages')
  let bytes = 0
  const atlases = pages.map((p: RawPixels) => {
    const gray = p.format === 'gray8'
    if (!gray && p.format !== 'rgba8') throw invalidInput('Expected gray8 or rgba8 font pages')
    const input = checkedRows(p, gray ? 1 : 4)
    bytes += p.width * p.height
    if (bytes > 16 * 1024 * 1024) throw limitExceeded('Bitmap font coverage exceeds 16 MiB')
    const data = new Uint8Array(p.width * p.height)
    for (let y = 0; y < p.height; y++)
      for (let x = 0; x < p.width; x++)
        data[y * p.width + x] = Number(input[y * p.stride + (gray ? x : x * 4 + 3)])
    return { data, width: p.width, height: p.height }
  })
  const glyphs = new Map<
    number,
    {
      page: (typeof atlases)[number]
      x: number
      y: number
      w: number
      h: number
      left: number
      top: number
      advance: number
    }
  >()
  const pairs = new Map<number, number>()
  for (const { name, attributes: a } of entries) {
    if (name === 'kerning') {
      const left = integer(a, 'first', 0, 0x10ffff),
        right = integer(a, 'second', 0, 0x10ffff)
      pairs.set(left * 0x110000 + right, integer(a, 'amount', -65535))
    }
    if (name !== 'char') continue
    const id = integer(a, 'id', -1, 0x10ffff)
    const page = atlases[integer(a, 'page')]
    const x = integer(a, 'x'),
      y = integer(a, 'y'),
      w = integer(a, 'width'),
      h = integer(a, 'height')
    if (!page || x + w > page.width || y + h > page.height || glyphs.has(id))
      throw invalidInput('Invalid BMFont glyph bounds or duplicate')
    glyphs.set(id, {
      page,
      x,
      y,
      w,
      h,
      left: integer(a, 'xoffset', -65535),
      top: integer(a, 'yoffset', -65535) - ascent,
      advance: integer(a, 'xadvance'),
    })
  }
  if (!glyphs.size) throw invalidInput('Missing BMFont glyphs')
  const face = {
    units,
    ascent,
    descent: ascent - height,
    gap: 0,
    advance: (id: number) => glyphs.get(id)?.advance ?? 0,
    bounds(id: number) {
      const g = glyphs.get(id)
      if (!g?.w || !g.h) return undefined
      return { xMin: g.left, xMax: g.left + g.w, bearing: g.left, yMax: -g.top, yMin: -g.top - g.h }
    },
  }
  const map = (cp: number) => (glyphs.has(cp) ? cp : -1)
  const kern = (a: number, b: number) => pairs.get(a * 0x110000 + b) ?? 0
  function paint(id: number, scale: number, rect: Rect, budget: WorkBudget) {
    const g = glyphs.get(id)
    if (!g) throw invalidInput('Missing bitmap glyph')
    budget.spend(rect.width * rect.height)
    const data = new Uint8Array(rect.width * rect.height)
    for (let y = 0; y < rect.height; y++) {
      const sy = Math.floor((rect.top + y + 0.5) / scale) - g.top
      if (sy < 0 || sy >= g.h) continue
      const start = (g.y + sy) * g.page.width + g.x
      for (let x = 0; x < rect.width; x++) {
        const sx = Math.floor((rect.left + x + 0.5) / scale) - g.left
        if (sx >= 0 && sx < g.w) data[y * rect.width + x] = Number(g.page.data[start + sx])
      }
    }
    return data
  }
  return { face, map, kern, paint, missing: glyphs.has(63) ? 63 : -1 }
}

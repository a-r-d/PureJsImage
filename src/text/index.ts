import { overlayRowFilter } from '../composite.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'
import type { ImageLimits } from '../limits.ts'
import {
  compositePlacement,
  prepareText,
  type RowFilterPlan,
  type TextBaseline,
  type TextFont,
  type TextMeasurement,
  type TextOptions,
  validBackground,
} from '../pipeline.ts'
import type { PixelFormat } from '../pixel.ts'
import type { RawPixels } from '../raw-output.ts'
import { bitmapFace } from './bitmap.ts'
import { textEffects } from './effects.ts'
import { gposKerning } from './kerning.ts'
import { type Face, readFace, WorkBudget } from './outlines.ts'
import { type Rect, rasterize } from './raster.ts'
import {
  characterMap,
  fontRoot,
  fontTables,
  legacyKerning,
  required,
  type Table,
} from './tables.ts'

import { woffTables } from './woff.ts'

export type { TextFont, TextMeasurement, TextOptions } from '../pipeline.ts'

interface Glyph {
  source: FontSource
  slot: number
  scale: number
  id: number
  space: boolean
}

interface Line {
  glyphs: Glyph[]
  start: number
  end: number
  width: number
}

type PairAdjustment = (left: number, right: number) => number

type FontMetrics = Pick<Face, 'advance' | 'ascent' | 'descent' | 'units' | 'gap'> & {
  bounds(id: number): ReturnType<Face['bounds']> | undefined
}

interface FontSource {
  face: FontMetrics
  map: (cp: number) => number
  missing: number
  kern: PairAdjustment
  paint: (id: number, scale: number, rect: Rect, budget: WorkBudget) => Uint8Array
}

const sources = new WeakMap<TextFont, FontSource>()

// Different em sizes can put an exact fit a few floating-point steps over the boundary.
function snapWidth(value: number, boundary: number) {
  return Math.abs(value - boundary) <= 4 * Number.EPSILON * Math.abs(value) ? boundary : value
}

function layout(text: string, primary: FontSource, fonts: readonly FontSource[], style: Style) {
  const { face } = primary
  const scale = style.size / face.units
  const maxWidth = style.maxWidth ?? Infinity
  const lines: Line[] = []
  let widest = 0
  for (const paragraph of text ? text.split(/\r\n|[\r\n]/u) : []) {
    const glyphs: Glyph[] = []
    for (const char of paragraph) {
      const cp = char.codePointAt(0) ?? 0
      let source = primary,
        slot = 0,
        id = primary.missing
      for (let i = 0; i < fonts.length; i++) {
        const candidate = fonts[i]
        if (!candidate) continue
        const mapped = candidate.map(cp)
        if (mapped < 0) continue
        source = candidate
        slot = i
        id = mapped
        break
      }
      glyphs.push({ source, slot, scale: style.size / source.face.units, id, space: char === ' ' })
    }
    let start = 0
    do {
      let width = 0,
        error = 0,
        end = start,
        next = start
      let space = -1,
        widthBeforeSpace = 0
      let previous: Glyph | undefined
      for (; end < glyphs.length; end++) {
        const glyph = glyphs[end]
        if (!glyph) break
        if (glyph.space && (end === start || !glyphs[end - 1]?.space)) {
          space = end
          widthBeforeSpace = width
        }
        // Carry the rounding error forward so fractional advances stay accurate on long lines.
        const advance = spacing(previous, glyph, style, glyph.source.face.advance(glyph.id)) - error
        const candidate = width + advance
        if (end > start && snapWidth(candidate, maxWidth) > maxWidth) {
          if (space > start) {
            end = space
            width = widthBeforeSpace
          }
          next = end
          while (glyphs[next]?.space) next++
          break
        }
        previous = glyph
        error = candidate - width - advance
        width = candidate
        next = end + 1
      }
      width = snapWidth(width, Math.round(width))
      widest = Math.max(widest, width)
      lines.push({ glyphs, start, end, width })
      start = next
    } while (start < glyphs.length)
  }
  const emHeight = (face.ascent - face.descent) * scale
  const lineHeight = style.lineHeight ?? Math.max(1, emHeight + face.gap * scale)
  const boxHeight = text ? Math.ceil(emHeight + (lines.length - 1) * lineHeight) : 0
  const boxWidth = text ? Math.ceil(style.maxWidth ?? widest) : 0
  return { lines, scale, lineHeight, boxHeight, boxWidth, widest }
}

function spacing(previous: Glyph | undefined, glyph: Glyph, style: Style, advance = 0): number {
  if (!previous || previous.id < 0) return advance * glyph.scale
  const kern = previous.source === glyph.source ? glyph.source.kern(previous.id, glyph.id) : 0
  return (advance + kern) * glyph.scale + style.letterSpacing
}

const anchor = (space: number, gravity: string, start: string, end: string) =>
  gravity.includes(start) ? 0 : gravity.includes(end) ? space : Math.floor(space / 2)

const maxMask = 16 * 1024 * 1024
const cacheBytes = 2 * 1024 * 1024

interface PlacedGlyph {
  glyph: Glyph
  originX: number
  phase: number
  baseline: number
  bounds: Rect
  clipped: Rect
}

interface Style extends Pick<TextOptions, 'blend' | 'stroke' | 'shadow' | 'gradient'> {
  readonly letterSpacing: number
  readonly size: number
  readonly maxWidth?: number
  readonly lineHeight?: number
  readonly align?: 'left' | 'right' | 'center'
  readonly color: number
  readonly gravity: string
  readonly top?: number
  readonly left?: number
  readonly opacity: number
}

function validatedStyle(options: TextOptions): Style {
  const { letterSpacing = 0, stroke, shadow } = options
  if (!Number.isFinite(letterSpacing) || Math.abs(letterSpacing) > 4096)
    throw invalidInput('Invalid letter spacing')
  if (stroke !== undefined) {
    if (!stroke?.color || !Number.isInteger(stroke.width) || stroke.width < 1 || stroke.width > 16)
      throw invalidInput('Text stroke width must be 1 to 16')
    validBackground(stroke.color)
  }
  if (shadow !== undefined) {
    if (
      !shadow?.color ||
      ![shadow.dx, shadow.dy].every((v) => Number.isInteger(v) && Math.abs(v) <= 4096)
    )
      throw invalidInput('Invalid text shadow')
    validBackground(shadow.color)
  }
  const { size, maxWidth, lineHeight, align = 'left', color = '#000000' } = options
  if (
    !Number.isFinite(size) ||
    size <= 0 ||
    size > 4096 ||
    (maxWidth !== undefined && (!Number.isFinite(maxWidth) || maxWidth <= 0 || maxWidth > 1e7)) ||
    (lineHeight !== undefined &&
      (!Number.isFinite(lineHeight) || lineHeight <= 0 || lineHeight > 1e7)) ||
    !['left', 'right', 'center'].includes(align)
  )
    throw invalidInput('Invalid text layout options')
  if (
    typeof color !== 'string' ||
    (color !== 'transparent' && !/^#[\da-f]{6}([\da-f]{2})?$/iu.test(color))
  ) {
    throw invalidInput('Text color must be #RRGGBB, #RRGGBBAA or transparent')
  }
  if (
    options.gradient !== undefined &&
    (!options.gradient ||
      typeof options.gradient.paint !== 'function' ||
      options.color !== undefined)
  )
    throw invalidInput('Specify a gradient or a solid text color')
  const rgba =
    color === 'transparent'
      ? 0
      : Number.parseInt(color.slice(1) + (color.length === 7 ? 'ff' : ''), 16)
  return {
    ...compositePlacement(options),
    letterSpacing,
    ...(shadow && { shadow: { ...shadow } }),
    ...(stroke && { stroke: { ...stroke } }),
    size,
    align,
    color: rgba,
    ...(options.gradient && { gradient: options.gradient }),
    ...(maxWidth !== undefined && { maxWidth }),
    ...(lineHeight !== undefined && { lineHeight }),
  }
}

/** Load caller-supplied TrueType or OpenType bytes once and reuse this font across pipelines. */
export function loadFont(input: Uint8Array | ArrayBuffer): TextFont {
  return createFont(fontTables(fontRoot(input)))
}

/** Load WOFF 1, TrueType or OpenType bytes in Node or the browser. */
export async function loadFontAsync(input: Uint8Array | ArrayBuffer): Promise<TextFont> {
  const root = fontRoot(input)
  return createFont(root.tag(0) === 'wOFF' ? await woffTables(root) : fontTables(root))
}

/**
 * Measure the layout used by image.text() without allocating an image or drawing glyphs.
 * Width follows glyph advances, so ink can extend beyond the measured box. A single
 * wide glyph can exceed maxWidth. Empty text returns zero for every field.
 */
export function measureText(value: string, options: TextOptions): TextMeasurement {
  const prepare = options?.font?.[prepareText]
  if (typeof prepare !== 'function') throw invalidInput('Expected a loaded font')
  const label = prepare(value, options)
  if (typeof label?.measure !== 'function')
    throw unsupportedOperation('This font provider does not support text measurement')
  return label.measure()
}

function createFont(tables: ReadonlyMap<string, Table>): TextFont {
  const face = readFace(tables)
  const map = characterMap(required(tables, 'cmap'), face.glyphs)
  const kern =
    gposKerning(tables.get('GPOS'), face.glyphs) ?? legacyKerning(tables.get('kern'), face.glyphs)
  return renderFont({
    face,
    kern,
    missing: 0,
    map: (cp) => map(cp) || -1,
    paint: (id, scale, rect, budget) =>
      rasterize([{ outline: face.outline(id, budget), evenOdd: false }], scale, rect, budget),
  })
}

/** Load ASCII or XML BMFont data. Supply pages by ID, with glyph coverage in gray or alpha. */
export function loadBitmapFont(descriptor: string, pages: readonly RawPixels[]): TextFont {
  return renderFont(bitmapFace(descriptor, pages))
}

/** Pick the first supplied font with a glyph for each code point. The first font sets line metrics. */
export function fontStack(fonts: readonly TextFont[]): TextFont {
  if (!Array.isArray(fonts) || !fonts.length || fonts.length > 16)
    throw invalidInput('Expected 1 to 16 loaded fonts')
  const entries: FontSource[] = []
  for (const font of fonts) {
    const entry = sources.get(font)
    if (!entry) throw invalidInput('Expected individual fonts loaded by this text module')
    entries.push(entry)
  }
  const primary = entries[0]
  if (!primary) throw invalidInput('Missing primary font')
  return renderFont(primary, entries)
}

function renderFont(primary: FontSource, fonts: readonly FontSource[] = [primary]): TextFont {
  const { face } = primary
  const cache = new Map<string, Uint8Array>()
  let retained = 0

  function render(
    value: string,
    style: Style,
    width: number,
    height: number,
    limits: ImageLimits,
    format: PixelFormat,
    origin?: TextBaseline,
  ): RowFilterPlan | undefined {
    const opacity = (style.opacity * (style.color & 255)) / 255
    if (!value || !style.opacity || (!opacity && !style.stroke && !style.shadow)) return undefined
    const marginX = Math.max(style.stroke?.width ?? 0, Math.abs(style.shadow?.dx ?? 0))
    const marginY = Math.max(style.stroke?.width ?? 0, Math.abs(style.shadow?.dy ?? 0))
    const { lines, scale, lineHeight, boxHeight, boxWidth } = layout(value, primary, fonts, style)
    const left = origin?.x ?? style.left ?? anchor(width - boxWidth, style.gravity, 'west', 'east')
    const top = style.top ?? anchor(height - boxHeight, style.gravity, 'north', 'south')
    let x0 = width + marginX,
      x1 = -marginX,
      y0 = height + marginY,
      y1 = -marginY
    const placements: PlacedGlyph[] = []
    for (let l = 0; l < lines.length; l++) {
      const line = lines[l]
      if (!line) continue
      const baseline = origin
        ? Math.round(origin.y + l * lineHeight)
        : top + Math.round(face.ascent * scale + l * lineHeight)
      const spare = boxWidth - line.width
      let pen = left + (style.align === 'right' ? spare : style.align === 'center' ? spare / 2 : 0)
      let previous: Glyph | undefined
      for (let i = line.start; i < line.end; i++) {
        const glyph = line.glyphs[i]
        if (!glyph) continue
        const { id, source, scale } = glyph
        pen += spacing(previous, glyph, style)
        const b = source.face.bounds(id)
        if (b) {
          const quarter = Math.round(4 * (pen + (b.bearing - b.xMin) * scale))
          const originX = Math.floor(quarter / 4)
          const phase = quarter / 4 - originX
          const gx = Math.floor(b.xMin * scale + phase),
            gy = Math.floor(-b.yMax * scale)
          const gw = Math.ceil(b.xMax * scale + phase) - gx,
            gh = Math.ceil(-b.yMin * scale) - gy
          const x = Math.max(0 - marginX, originX + gx),
            y = Math.max(0 - marginY, baseline + gy)
          const endX = Math.min(width + marginX, originX + gx + gw),
            endY = Math.min(height + marginY, baseline + gy + gh)
          if (endX > x && endY > y) {
            x0 = Math.min(x0, x)
            x1 = Math.max(x1, endX)
            y0 = Math.min(y0, y)
            y1 = Math.max(y1, endY)
            placements.push({
              glyph,
              originX,
              phase,
              baseline,
              bounds: { left: gx, top: gy, width: gw, height: gh },
              clipped: { left: x - originX, top: y - baseline, width: endX - x, height: endY - y },
            })
          }
        }
        previous = glyph
        pen += source.face.advance(id) * scale
      }
    }
    if (!placements.length) return undefined
    const stride = x1 - x0
    const area = stride * (y1 - y0)
    if (
      area > Math.min(maxMask, limits.maxDecodedBytes, limits.maxPixels) ||
      stride * 4 > limits.maxDecodedBytes
    ) {
      throw limitExceeded('Clipped text mask exceeds allocation limit')
    }
    origin?.budget?.spend(area)
    const budget = origin?.budget ?? new WorkBudget()
    const mask = new Uint8Array(area)
    for (const { glyph, originX, phase, baseline, bounds, clipped } of placements) {
      const { id, source, scale, slot } = glyph
      const key = `${slot}:${style.size}:${id}:${phase}`
      let pixels = cache.get(key)
      let rect = bounds
      if (!pixels) {
        rect = clipped
        pixels = source.paint(id, scale, { ...rect, left: rect.left - phase }, budget)
        // Cache only whole glyphs. The byte and entry caps apply across all sizes.
        if (
          clipped.width === bounds.width &&
          clipped.height === bounds.height &&
          pixels.length <= cacheBytes / 2
        ) {
          while (retained + pixels.length > cacheBytes || cache.size >= 1024) {
            const oldest = cache.keys().next().value
            if (oldest === undefined) break
            retained -= cache.get(oldest)?.length ?? 0
            cache.delete(oldest)
          }
          cache.set(key, pixels)
          retained += pixels.length
        }
      }
      budget.spend(clipped.width * clipped.height)
      for (let row = 0; row < clipped.height; row++) {
        let target = (baseline + clipped.top + row - y0) * stride + originX + clipped.left - x0
        let source = (clipped.top - rect.top + row) * rect.width + clipped.left - rect.left
        for (let col = 0; col < clipped.width; col++, target++, source++) {
          const coverage = pixels[source] ?? 0
          mask[target] = coverage + Math.round((mask[target] ?? 0) * (1 - coverage / 255))
        }
      }
    }
    if (origin) {
      origin.paint(x0, y0, stride, y1 - y0, mask)
      return undefined
    }
    if (style.stroke || style.shadow)
      return textEffects(mask, x0, y0, stride, width, height, format, style, budget, limits)
    const rgba = new Uint8Array(stride * 4)
    for (let i = 0; i < rgba.length; i += 4) {
      rgba[i] = style.color >>> 24
      rgba[i + 1] = style.color >>> 16
      rgba[i + 2] = style.color >>> 8
    }
    const row = (y: number) => {
      for (let i = 0; i < stride; i++) rgba[i * 4 + 3] = mask[y * stride + i] ?? 0
      style.gradient?.paint(rgba, x0, y + y0)
      return rgba
    }
    return {
      top: y0,
      bottom: y1,
      filter: overlayRowFilter(width, format, x0, y0, y1, opacity, 4, row, style.blend),
    }
  }

  const font = Object.freeze<TextFont>({
    [prepareText](value, options, origin) {
      if (typeof value !== 'string') throw invalidInput('Expected a text string')
      if (value.length > 16384) throw limitExceeded('Text exceeds 16,384 UTF-16 code units')
      const style = validatedStyle(options)
      return Object.freeze({
        type: 'text',
        measure() {
          const { widest, boxHeight, lines, boxWidth } = layout(value, primary, fonts, style)
          return { width: Math.ceil(widest), height: boxHeight, lineCount: lines.length, boxWidth }
        },
        render: (width: number, height: number, limits: ImageLimits, format: PixelFormat) =>
          render(value, style, width, height, limits, format, origin),
      })
    },
  })
  if (fonts.length === 1) sources.set(font, primary)
  return font
}

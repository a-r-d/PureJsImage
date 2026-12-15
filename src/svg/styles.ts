import { limitExceeded, unsupportedOperation } from '../errors.ts'
import { scalar } from './geometry.ts'
import type { Tag } from './markup.ts'

export const inherited = new Set([
  'color',
  'fill',
  'fill-opacity',
  'fill-rule',
  'clip-rule',
  'font-size',
  'stroke',
  'stroke-opacity',
  'stroke-width',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-miterlimit',
  'stroke-dasharray',
  'stroke-dashoffset',
  'color-interpolation-filters',
])
const properties = new Set([
  ...inherited,
  'opacity',
  'clip-path',
  'mask',
  'mask-type',
  'filter',
  'stop-color',
  'stop-opacity',
  'flood-color',
  'flood-opacity',
])

interface Selector {
  type: string
  id: string | undefined
  classes: string[]
  first: boolean
  specificity: number
}
interface Declaration {
  property: string
  value: string | undefined
  important: boolean
}
interface Rule {
  parent: Selector | undefined
  target: Selector
  declarations: Declaration[]
}

// With at most two selectors per match, two type names rank below one class,
// and even 32 classes rank below a single ID. Inline styles outrank all three.
function selector(input: string, allowFirst: boolean): Selector {
  const text = input.trim()
  if (!text) throw unsupportedOperation('Empty SVG CSS selector')
  if (text.length > 256) throw limitExceeded('SVG CSS selector is too long')
  const type = /^(?:[a-zA-Z_][\w-]*|\*)/.exec(text)?.[0] ?? ''
  const token = /([#.])(-?[a-zA-Z_][\w-]*)|:first-child/y
  const classes: string[] = []
  let id: string | undefined
  let first = false
  token.lastIndex = type.length
  while (token.lastIndex < text.length) {
    const part = token.exec(text)
    if (!part) throw unsupportedOperation('Unsupported SVG CSS selector')
    if (part[0] === ':first-child' && allowFirst && !first) first = true
    else if (part[1] === '#' && !id) id = part[2]
    else if (part[1] === '.' && part[2]) {
      if (classes.length >= 16) throw limitExceeded('Too many classes in SVG CSS selector')
      classes.push(part[2])
    } else throw unsupportedOperation('Unsupported SVG CSS selector')
  }
  const specificity =
    (id ? 256 : 0) + (classes.length + Number(first)) * 4 + Number(!!type && type !== '*')
  return { type, id, classes, first, specificity }
}

function classNames(tag: Tag) {
  const names = tag.attrs.get('class')
  if (!names) return
  if (names.length > 1024) throw limitExceeded('SVG class list is too long')
  return new Set(names.split(/\s+/))
}

function matches(query: Selector, tag: Tag, classes: Set<string> | undefined): boolean {
  if (query.type && query.type !== '*' && query.type !== tag.name) return false
  if (query.id && query.id !== tag.attrs.get('id')) return false
  for (const name of query.classes) if (!classes?.has(name)) return false
  return true
}

function valueFor(property: string, value: string): string | undefined {
  if (!properties.has(property) || !value)
    throw unsupportedOperation('Unsupported SVG CSS declaration')
  if (value.length > 256) throw limitExceeded('SVG CSS property value is too long')
  const keyword = value.toLowerCase()
  if (
    (keyword === 'inherit' && inherited.has(property)) ||
    (keyword === 'currentcolor' && property === 'color')
  )
    return
  if (keyword === 'currentcolor') return 'currentColor'
  const reference = property === 'clip-path' || property === 'mask' || property === 'filter'
  if (keyword === 'none' && reference) return
  if (reference || property === 'fill' || property === 'stroke') {
    const id = /^url\(\s*(['"]?)#([\w.-]+)\1\s*\)$/i.exec(value)?.[2]
    if (id) return `url(#${id})`
  }
  // Reject imports, escapes, scripts and nested functions even in unmatched rules.
  // The renderer validates property-specific units and ranges after the cascade.
  if (!/^(?:[-\w#.%+ ,]+|(?:rgb|hsl)a?\([-\w.%+ ,/]+\))$/i.test(value))
    throw unsupportedOperation('Unsupported SVG CSS value or external resource')
  if ((property === 'opacity' || property.endsWith('-opacity')) && value.endsWith('%'))
    return String(scalar(value.slice(0, -1)) / 100)
  return keyword === 'none' ? keyword : value
}

function declarations(text: string): Declaration[] {
  const result: Declaration[] = []
  for (const entry of text.split(';')) {
    if (!entry.trim()) continue
    if (result.length >= 32) throw limitExceeded('Too many SVG CSS declarations')
    const colon = entry.indexOf(':')
    if (colon < 1) throw unsupportedOperation('Malformed SVG CSS declaration')
    const property = entry.slice(0, colon).trim().toLowerCase()
    const raw = entry.slice(colon + 1).trim()
    const priority = /!\s*important$/i.exec(raw)
    const value = valueFor(property, priority ? raw.slice(0, priority.index).trimEnd() : raw)
    result.push({ property, value, important: !!priority })
  }
  return result
}

/** Per-document author styles for the supported SVG presentation attributes. */
export class SvgStyles {
  readonly #rules: Rule[] = []
  #remaining = 65536

  #clean(css: string) {
    this.#remaining -= css.length
    if (this.#remaining < 0) throw limitExceeded('SVG CSS exceeds 65,536 characters')
    let start = 0
    let text = ''
    for (;;) {
      const open = css.indexOf('/*', start)
      if (open < 0) return (text + css.slice(start)).trim()
      const end = css.indexOf('*/', open + 2)
      if (end < 0) throw unsupportedOperation('Unclosed SVG CSS comment')
      text += `${css.slice(start, open)} `
      start = end + 2
    }
  }

  add(css: string): void {
    const text = this.#clean(css)
    const block = /([^{}]+)\{([^{}]*)\}/y
    while (block.lastIndex < text.length) {
      const rule = block.exec(text)
      if (!rule?.[1]) throw unsupportedOperation('Malformed SVG CSS rule')
      const entries = declarations(rule[2] ?? '')
      for (const item of rule[1].split(',')) {
        if (this.#rules.length >= 256) throw limitExceeded('Too many SVG CSS selectors')
        const parts = item.split('>')
        if (parts.length > 2)
          throw unsupportedOperation('Expected at most one SVG CSS child selector')
        const parent = parts.length === 2 ? selector(parts[0] ?? '', false) : undefined
        this.#rules.push({
          parent,
          target: selector(parts.at(-1) ?? '', true),
          declarations: entries,
        })
      }
    }
  }

  apply(tag: Tag, parent?: Tag, firstChild = false): Tag {
    const attrs = new Map(tag.attrs)
    // Reject external paints even if an inline style would override them.
    for (const [property, raw] of attrs) {
      if (
        properties.has(property) &&
        (/^url\s*\(/i.test(raw) || /^(inherit|currentColor|none)$/i.test(raw))
      ) {
        const value = valueFor(property, raw)
        if (value === undefined) attrs.delete(property)
        else attrs.set(property, value)
      }
    }
    const inline = attrs.get('style')
    attrs.delete('class')
    attrs.delete('style')
    const ranks = new Map<string, number>()
    function cascade(entries: Declaration[], specificity: number) {
      for (const { property, value, important } of entries) {
        const rank = specificity + (important ? 2048 : 0)
        if (rank < (ranks.get(property) ?? 0)) continue
        ranks.set(property, rank)
        if (value === undefined) attrs.delete(property)
        else attrs.set(property, value)
      }
    }
    if (this.#rules.length) {
      const classes = classNames(tag)
      const ancestors = parent && classNames(parent)
      for (const rule of this.#rules) {
        if (rule.target.first && !firstChild) continue
        if (!matches(rule.target, tag, classes)) continue
        if (rule.parent && (!parent || !matches(rule.parent, parent, ancestors))) continue
        cascade(rule.declarations, rule.target.specificity + (rule.parent?.specificity ?? 0))
      }
    }
    if (inline) cascade(declarations(this.#clean(inline)), 1024)
    return { ...tag, attrs }
  }
}

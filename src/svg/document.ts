import { invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'
import { readGradient } from './gradients.ts'
import { type SvgElement, SvgReader } from './markup.ts'
import { inherited, SvgStyles } from './styles.ts'

const shapes = new Map([
  ['rect', ['x', 'y', 'width', 'height', 'rx', 'ry']],
  ['circle', ['cx', 'cy', 'r']],
  ['ellipse', ['cx', 'cy', 'rx', 'ry']],
  ['path', ['d']],
  ['line', ['x1', 'y1', 'x2', 'y2']],
  ['polygon', ['points']],
  ['polyline', ['points']],
])
const elements = new Map([
  ...shapes,
  ['svg', ['xmlns', 'xmlns:xlink', 'width', 'height', 'viewBox', 'preserveAspectRatio']],
  ['g', []],
  ['symbol', ['viewBox', 'preserveAspectRatio']],
  ['use', ['x', 'y', 'width', 'height', 'href', 'xlink:href']],
  ['text', ['x', 'y']],
  ['defs', []],
  ['mask', ['mask-type', 'maskUnits', 'maskContentUnits', 'x', 'y', 'width', 'height']],
  ['clipPath', ['clipPathUnits', 'clip-rule']],
  ['title', []],
  ['desc', []],
])
const common = new Set([
  'id',
  'color',
  'fill',
  'fill-opacity',
  'fill-rule',
  'font-size',
  'color-interpolation-filters',
  'stroke',
  'stroke-width',
  'stroke-opacity',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-miterlimit',
  'stroke-dasharray',
  'stroke-dashoffset',
  'opacity',
  'clip-path',
  'mask',
  'filter',
  'transform',
])
const containers = new Set(['svg', 'g', 'symbol', 'defs', 'mask', 'clipPath'])
const servers = new Set([
  'linearGradient',
  'radialGradient',
  'clipPath',
  'mask',
  'filter',
  'symbol',
])

export function canInstantiate(name: string) {
  return shapes.has(name) || name === 'g' || name === 'symbol' || name === 'text' || name === 'use'
}

export function localId(value: string): string {
  const id = /^url\(#([\w.-]+)\)$/.exec(value)?.[1]
  if (!id) throw unsupportedOperation('Expected a local SVG reference')
  return id
}

export function instanceId(node: SvgElement) {
  const { attrs } = node
  const href = attrs.get('href') ?? attrs.get('xlink:href')
  if (!href || !/^#[\w.-]+$/.test(href) || (attrs.has('href') && attrs.has('xlink:href')))
    throw unsupportedOperation('Expected one local SVG use reference')
  return href.slice(1)
}

export function readSvg(source: string) {
  const reader = new SvgReader(source)
  const tree = reader.element()
  reader.finish()
  if (tree.name !== 'svg') throw invalidInput('Expected an SVG root')
  const css = new SvgStyles()
  const ids = new Map<string, SvgElement>()
  const gradients = new Map<string, ReturnType<typeof readGradient>>()
  let definitions = 0

  // Resolve styles before drawing, even when a stylesheet follows the shape.
  function styles(node: SvgElement) {
    if (node.name === 'style') {
      for (const [key, value] of node.attrs)
        if (key !== 'id' && !(key === 'type' && value === 'text/css'))
          throw unsupportedOperation('Expected a static SVG stylesheet')
      css.add(node.text)
    }
    for (const child of node.children) styles(child)
  }
  styles(tree)
  // Paint servers inherit from their definition, independently of the
  // element referencing them. A use instance inherits from its caller.
  const ancestors: ReadonlyMap<string, string>[] = []
  function inheritedValue(key: string) {
    for (let i = ancestors.length - 1; i >= 0; i--) {
      const value = ancestors[i]?.get(key)
      if (value !== undefined) return value
    }
  }
  function resolve(raw: SvgElement, parent?: SvgElement, first?: boolean): SvgElement {
    const { name } = raw
    if (parent && name === 'svg') throw unsupportedOperation('Nested SVG is unsupported')
    const tag = css.apply(raw, parent, first)
    const { attrs } = tag
    if (name === 'mask') {
      for (const key of inherited) {
        if (attrs.has(key) || !common.has(key)) continue
        const value = inheritedValue(key)
        if (value !== undefined) attrs.set(key, value)
      }
    }
    if (name === 'stop' || name === 'feDropShadow') {
      const key = name === 'stop' ? 'stop-color' : 'flood-color'
      if (attrs.get(key) === 'currentColor')
        attrs.set(key, attrs.get('color') ?? inheritedValue('color') ?? 'black')
    }
    if (name === 'filter' && !attrs.has('color-interpolation-filters')) {
      const space = inheritedValue('color-interpolation-filters')
      if (space) attrs.set('color-interpolation-filters', space)
    }
    const allowed = elements.get(name)
    const id = attrs.get('id')
    // Ordinary IDs are already bounded by the document's element limit.
    if (servers.has(name)) {
      if (!id) throw unsupportedOperation('Expected a local SVG definition id')
      if (++definitions > 128) throw limitExceeded('Too many SVG definitions')
    }
    if (
      parent?.name === 'clipPath' &&
      (!shapes.has(name) || attrs.has('clip-path') || attrs.has('mask') || attrs.has('filter'))
    )
      throw unsupportedOperation('Unsupported SVG clip shape')
    if (allowed) {
      for (const key of attrs.keys()) {
        if (
          !allowed.includes(key) &&
          !common.has(key) &&
          !(key === 'clip-rule' && parent?.name === 'clipPath')
        )
          throw unsupportedOperation(`Unsupported SVG attribute: ${key}`)
      }
      if (!containers.has(name) && raw.children.length)
        throw unsupportedOperation('Nested drawing elements are unsupported')
      if (name === 'use') instanceId(raw)
      if (
        name === 'clipPath' &&
        ((attrs.get('clipPathUnits') ?? 'userSpaceOnUse') !== 'userSpaceOnUse' ||
          attrs.has('clip-path') ||
          attrs.has('mask') ||
          attrs.has('filter') ||
          !raw.children.length)
      )
        throw unsupportedOperation('Expected a nonempty SVG clip in user space')
    } else if (
      !['style', 'linearGradient', 'radialGradient', 'filter'].includes(name) &&
      !(
        parent?.name === 'filter' && ['feGaussianBlur', 'feOffset', 'feDropShadow'].includes(name)
      ) &&
      !(name === 'stop' && (parent?.name === 'linearGradient' || parent?.name === 'radialGradient'))
    ) {
      throw unsupportedOperation(`Unsupported SVG element: ${name}`)
    }
    ancestors.push(attrs)
    const children = raw.children.map((child, index) => resolve(child, raw, index === 0))
    ancestors.pop()
    // Universal selectors can match gradient and filter definitions, where
    // shape paint properties do not participate in rendering.
    if (!allowed) {
      for (const key of inherited)
        if (key !== 'color-interpolation-filters' || !(name === 'filter' || name.startsWith('fe')))
          attrs.delete(key)
    }
    const node = { ...tag, text: raw.text, children }
    if (id !== undefined) {
      if (!/^[\w.-]+$/.test(id) || ids.has(id))
        throw unsupportedOperation('Expected a unique local SVG id')
      ids.set(id, node)
      if (name === 'linearGradient' || name === 'radialGradient')
        gradients.set(id, readGradient(node))
    }
    return node
  }
  const root = resolve(tree, undefined, true)
  return { root, ids, gradients }
}

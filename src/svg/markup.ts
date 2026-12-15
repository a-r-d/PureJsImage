import { invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'

export interface Tag {
  name: string
  attrs: Map<string, string>
  empty: boolean
}

export interface SvgElement extends Tag {
  readonly children: readonly SvgElement[]
  readonly text: string
}

// Deliberately small XML grammar. No DOM, entity declarations, stylesheet
// processing, namespace aliases or resolution of resource references.
export class SvgReader {
  readonly #source: string
  #offset = 0
  #count = 0

  constructor(source: string) {
    this.#source = source.startsWith('\uFEFF') ? source.slice(1) : source
    if (/[^\t\n\r\x20-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u.test(this.#source))
      throw invalidInput('Invalid SVG character')
    if (/^<\?xml[ \t\r\n]/.test(this.#source)) {
      const end = this.#source.indexOf('?>')
      if (end < 0) throw invalidInput('Unterminated XML declaration')
      const declaration = this.#source.slice(5, end).replace(/[\t\r\n]+/g, ' ')
      const xml =
        /^ +version *= *(["'])(1\.\d+)\1(?: +encoding *= *(["'])([a-zA-Z][\w.-]*)\3)?(?: +standalone *= *(["'])(?:yes|no)\5)? *$/.exec(
          declaration,
        )
      if (!xml) throw invalidInput('Invalid XML declaration')
      if (xml[2] !== '1.0' || (xml[4] && xml[4].toLowerCase() !== 'utf-8'))
        throw unsupportedOperation('Unsupported XML declaration')
      this.#offset = end + 2
    }
  }

  #skip() {
    for (;;) {
      const whitespace = /[ \r\n\t]*/y
      whitespace.lastIndex = this.#offset
      whitespace.exec(this.#source)
      this.#offset = whitespace.lastIndex
      if (!this.#source.startsWith('<!--', this.#offset)) return
      const end = this.#source.indexOf('--', this.#offset + 4)
      if (end < 0 || this.#source[end + 2] !== '>') throw invalidInput('Invalid SVG comment')
      this.#offset = end + 3
    }
  }

  open(): Tag {
    this.#skip()
    if (++this.#count > 4096) throw limitExceeded('Too many SVG elements')
    if (this.#source.startsWith('<!', this.#offset) || this.#source.startsWith('<?', this.#offset))
      throw unsupportedOperation('Unsupported XML directive')
    const element = /<([a-zA-Z][\w.-]*)/y
    element.lastIndex = this.#offset
    const name = element.exec(this.#source)?.[1]
    if (!name) throw invalidInput('Expected an SVG element')
    this.#offset = element.lastIndex
    const attrs = new Map<string, string>()
    const attribute =
      /[ \r\n\t]+([a-zA-Z][\w.:-]*)[ \r\n\t]*=[ \r\n\t]*(?:"([^"<&]*)"|'([^'<&]*)')/y
    const close = /[ \r\n\t]*(\/?)>/y
    for (;;) {
      close.lastIndex = this.#offset
      const end = close.exec(this.#source)
      if (end) {
        this.#offset = close.lastIndex
        return { name, attrs, empty: end[1] === '/' }
      }
      attribute.lastIndex = this.#offset
      const match = attribute.exec(this.#source)
      const key = match?.[1]
      if (!match || !key || attrs.has(key)) throw invalidInput('Invalid or duplicate SVG attribute')
      if (attrs.size >= 32) throw limitExceeded('Too many SVG attributes')
      attrs.set(key, (match[2] ?? match[3] ?? '').replace(/[\r\n\t]/g, ' ').trim())
      this.#offset = attribute.lastIndex
    }
  }

  text(): string {
    const end = this.#source.indexOf('<', this.#offset)
    if (end < 0) throw invalidInput('Unterminated SVG label')
    const value = this.#source.slice(this.#offset, end)
    this.#offset = end
    if (value.includes(']]>')) throw invalidInput('Invalid SVG text')
    if (/&(?!amp;|lt;|gt;|quot;|apos;)/.test(value))
      throw unsupportedOperation('Unsupported SVG entity')
    return value
      .replace(/[ \r\n\t]+/g, ' ')
      .replace(/^ | $/g, '')
      .replaceAll('&lt;', '<')
      .replaceAll('&gt;', '>')
      .replaceAll('&quot;', '"')
      .replaceAll('&apos;', "'")
      .replaceAll('&amp;', '&')
  }

  close(expected: string): boolean {
    this.#skip()
    if (!this.#source.startsWith('</', this.#offset)) return false
    const close = /<\/([a-zA-Z][\w.-]*)[ \r\n\t]*>/y
    close.lastIndex = this.#offset
    if (close.exec(this.#source)?.[1] !== expected) throw invalidInput('Mismatched SVG closing tag')
    this.#offset = close.lastIndex
    return true
  }

  element(depth = 0): SvgElement {
    if (depth > 32) throw limitExceeded('SVG group depth exceeded')
    const tag = this.open()
    const children: SvgElement[] = []
    let text = ''
    if (!tag.empty) {
      if (['style', 'text', 'title', 'desc'].includes(tag.name)) {
        text = this.text()
        if (!this.close(tag.name))
          throw unsupportedOperation('Nested SVG text elements are unsupported')
      } else {
        while (!this.close(tag.name)) children.push(this.element(depth + 1))
      }
    }
    return { ...tag, children, text }
  }

  finish() {
    this.#skip()
    if (this.#offset !== this.#source.length) throw invalidInput('Unexpected data after SVG')
  }
}

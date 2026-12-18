import { invalidInput, limitExceeded } from '../../errors.ts'
import { parseXmlDocument, type XmlElement } from '../../xml.ts'
import { xmlRootPrefix } from '../../xml-prefix.ts'

export const hasRoot = (name: string) => (prefix: Uint8Array) => {
  const text = xmlRootPrefix(new TextDecoder().decode(prefix))
  return text.startsWith(`<${name}`) && /[\s>]/u.test(text[name.length + 1] ?? '')
}
export function instrumentXml(bytes: Uint8Array, root: string, encoding = 'utf-8') {
  if (bytes.length > 8 * 1024 * 1024) throw limitExceeded('Spectroscopy XML exceeds 8 MiB')
  const doc = parseXmlDocument(new TextDecoder(encoding).decode(bytes), {
    maxCharacters: 8 * 1024 * 1024,
    maxElements: 65536,
  })
  if (doc.name !== root) throw invalidInput(`Expected ${root}`)
  return doc
}
export function* elements(node: XmlElement, name: string): Generator<XmlElement, void> {
  if (node.name === name) yield node
  for (const child of node.children) yield* elements(child, name)
}

export function numeric(text?: string) {
  if (
    !text ||
    !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/u.test(text.trim()) ||
    !Number.isFinite(Number(text))
  )
    throw invalidInput('Expected a finite decimal value')
  return Number(text)
}
export function numbers(text: string, separator: string | RegExp, expected: number) {
  if (expected > 1000000) throw limitExceeded('Spectrum exceeds one million samples')
  const cells = text.trim().split(separator, expected + 1)
  if (cells.length !== expected) throw invalidInput('Spectrum size mismatch')
  return cells.map(numeric)
}

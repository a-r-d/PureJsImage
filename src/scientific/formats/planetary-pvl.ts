import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded } from '../../errors.ts'
import { readExactly } from '../../source.ts'
import { normalizeScientificRelativeName, type ScientificOpenContext } from '../reader.ts'

export interface PvlNode {
  kind: 'ROOT' | 'OBJECT' | 'GROUP'
  name: string
  fields: Map<string, string>
  duplicates: Set<string>
  children: PvlNode[]
}
const node = (kind: PvlNode['kind'], name: string): PvlNode => ({
  kind,
  name,
  fields: new Map(),
  duplicates: new Set(),
  children: [],
})

export const unquotePvl = (text: string) => {
  if (
    text.length >= 2 &&
    ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'")))
  )
    return text.slice(1, -1)
  return text
}

// PDS3 and ISIS3 use line-based PVL statements. Keep the hierarchy so
// ancillary tables, provenance objects and nested labels cannot supply
// fields belonging to the image.
export const readPvl = async (context: ScientificOpenContext) => {
  const { source } = context.primary
  const root = node('ROOT', '')
  const parents: PvlNode[] = []
  let current = root
  let comment = false,
    quote = '',
    depth = 0
  let statement = '',
    statements = 0
  const processLine = (line: string) => {
    if (!quote && !comment && line.trimStart().startsWith('#')) return false
    let part = ''
    for (let i = 0; i < line.length; i++) {
      const ch = line.charAt(i)
      if (comment) {
        if (ch === '*' && line[i + 1] === '/') {
          comment = false
          i++
        }
        continue
      }
      if (quote) {
        if (ch === quote) quote = ''
      } else if (ch === '/' && line[i + 1] === '*') {
        comment = true
        part += ' '
        i++
        continue
      } else if (ch === '"' || ch === "'") quote = ch
      else if (ch === '(' || ch === '{') depth++
      else if (ch === ')' || ch === '}') depth--
      if (depth < 0 || depth > 32) throw invalidInput('Invalid PVL list nesting')
      part += ch
    }
    const value = part.trim()
    if (value) statement += statement ? ` ${value}` : value
    if (statement.length > 262144) throw limitExceeded('PVL statement exceeds 256 KiB')
    if (quote || depth || !statement || statement.endsWith('=')) return false
    if (++statements > 65536) throw limitExceeded('Too many PVL statements')
    const eq = statement.indexOf('=')
    const key = (eq < 0 ? statement : statement.slice(0, eq)).trim().toUpperCase()
    const raw = eq < 0 ? '' : statement.slice(eq + 1).trim()
    const name = unquotePvl(raw).toUpperCase()
    statement = ''
    if (key === 'END' && eq < 0) {
      if (current !== root || comment) throw invalidInput('Unclosed PVL object')
      return true
    }
    if (key === 'END_OBJECT' || key === 'END_GROUP') {
      const parent = parents.pop()
      if (!parent || key !== `END_${current.kind}` || (name && name !== current.name))
        throw invalidInput('Mismatched PVL object')
      current = parent
    } else if (key === 'OBJECT' || key === 'GROUP') {
      if (!name || parents.length >= 32) throw invalidInput('Invalid PVL object nesting')
      const child = node(key, name)
      parents.push(current)
      current.children.push(child)
      current = child
    } else {
      if (!raw || !key) throw invalidInput('Invalid PVL statement')
      if (current.fields.has(key)) current.duplicates.add(key)
      current.fields.set(key, raw)
    }
    return false
  }
  const decoder = new TextDecoder('latin1')
  const limit = 4 * 1024 * 1024
  let consumed = 0,
    pending = ''
  for (let at = 0; at < Math.min(source.size, limit); ) {
    throwIfAborted(context.signal)
    const length = Math.min(4096, source.size - at)
    const bytes = await readExactly(source, at, length, context)
    at += length
    const text = pending + decoder.decode(bytes)
    let start = 0
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i)
      if (code !== 10 && code !== 13 && code !== 0) continue
      const line = text.slice(start, i)
      if (processLine(line)) return { root, labelBytes: consumed + i }
      if (code === 0) throw invalidInput('Unexpected NUL in PVL label')
      start = i + 1
    }
    consumed += start
    pending = text.slice(start)
    if (pending.length > 65536) throw limitExceeded('PVL line exceeds 65536 bytes')
  }
  if (source.size > limit) throw limitExceeded('PVL label exceeds 4 MiB')
  if (processLine(pending)) return { root, labelBytes: source.size }
  throw invalidInput('Missing PVL END marker')
}

export const pvlChild = (parent: PvlNode, kind: 'OBJECT' | 'GROUP', name: string) => {
  const matches = parent.children.filter((c) => c.name === name && c.kind === kind)
  const child = matches[0]
  if (!child || matches.length !== 1) throw invalidInput(`Expected a unique PVL ${name}`)
  return child
}
export const pvlField = (n: PvlNode, key: string) => {
  if (n.duplicates.has(key)) throw invalidInput(`Duplicate PVL ${key}`)
  return n.fields.get(key)
}
export const pvlText = (n: PvlNode, key: string) => {
  const raw = pvlField(n, key)
  return raw ? unquotePvl(raw) : null
}
export const pvlNumber = (n: PvlNode, key: string, fallback?: number) => {
  const raw = pvlField(n, key)
  if (raw === undefined && fallback !== undefined) return fallback
  const token = raw?.match(
    /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[EeDd][+-]?\d+)?)\s*(?:<[^<>]+>)?$/u,
  )?.[1]
  const value = Number(token?.replace(/[Dd]/u, 'E'))
  if (!Number.isFinite(value)) throw invalidInput(`Missing or invalid PVL ${key}`)
  return value
}
export const pvlInteger = (n: PvlNode, key: string, fallback?: number) => {
  const value = pvlNumber(n, key, fallback)
  if (!Number.isSafeInteger(value) || value < (fallback === 0 ? 0 : 1))
    throw invalidInput(`Invalid PVL count ${key}`)
  return value
}

export const planetaryPayload = async (context: ScientificOpenContext, filename: string | null) => {
  const { primary, signal } = context
  if (filename === null) return primary
  const prefix = primary.name?.slice(0, primary.name.lastIndexOf('/') + 1) ?? ''
  const name = normalizeScientificRelativeName(prefix + normalizeScientificRelativeName(filename))
  throwIfAborted(signal)
  const resource = await context.companions?.resolve({ kind: 'relative-name', name }, context)
  throwIfAborted(signal)
  if (!resource || resource.id === primary.id)
    throw invalidInput('Missing or ambiguous planetary image companion')
  return resource
}

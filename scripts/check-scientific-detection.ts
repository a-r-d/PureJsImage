// Run after the offline corpus comparison. It verifies input hashes and materializes
// companions. This second pass exercises discovery without reader IDs or raised limits.
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { loadCandidateScientificBrowserReaders } from '../src/scientific/browser-reader-catalog.ts'
import { createScientificPathContext } from '../src/scientific/node.ts'
import {
  normalizeScientificRelativeName,
  type ScientificReader,
  ScientificReaderRegistry,
} from '../src/scientific/reader.ts'
import * as entries from '../src/scientific/readers/all.ts'

const root = resolve(process.argv[2] ?? '../PureJsImage-corpus')
const registry = new ScientificReaderRegistry(
  Object.values(entries).filter(
    (entry: unknown): entry is ScientificReader =>
      !!entry &&
      typeof entry === 'object' &&
      'descriptor' in entry &&
      'probe' in entry &&
      'open' in entry,
  ),
)

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Expected a corpus record')
  return Object.fromEntries(Object.entries(value))
}
function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error('Expected a corpus list')
  return value
}

const catalog = record(JSON.parse(await readFile(resolve(root, 'generated/catalog.json'), 'utf8')))
let checked = 0
for (const value of array(catalog.cases)) {
  const item = record(value)
  if (item.domain !== 'scientific') continue
  // These readers require user choices such as an array path or a file series.
  const comparison = record(record(item.expected).comparison)
  if (comparison.processing !== undefined || record(item.format).family === 'astro-zarr') continue
  const prefix = 'purejsimage.reader.'
  const tag = array(record(item.coverage).features).find(
    (v) => typeof v === 'string' && v.startsWith(prefix),
  )
  if (typeof tag !== 'string') continue
  const expected = `purejsimage/${tag.slice(prefix.length)}`
  const id = normalizeScientificRelativeName(item.id)
  const path = normalizeScientificRelativeName(record(item.layout).entrypoint)
  const context = await createScientificPathContext(resolve(root, '.cache/materialized', id, path))
  const { source, name } = context.primary
  const header = await source.read(0, Math.min(source.size, 2048))
  const companionNames = array(item.assets)
    .map((v) => normalizeScientificRelativeName(record(v).path))
    .filter((p) => p !== path)
  const browserReaders = await loadCandidateScientificBrowserReaders({
    header,
    ...(name ? { name } : {}),
    companionNames,
  })
  for (const [label, readers] of [
    ['full', registry],
    ['browser catalog', new ScientificReaderRegistry(browserReaders)],
  ] as const) {
    try {
      const detected = await readers.detect(context)
      if (detected.reader.id !== expected)
        throw Error(`Expected ${expected}, detected ${detected.reader.id}`)
    } catch (cause) {
      throw new Error(`Detection failed for ${id} with ${label}`, { cause })
    }
  }
  checked++
}
if (!checked) throw Error('No tagged scientific cases found')
console.log(
  `Verified detection for ${checked} scientific cases with the full registry and browser catalog at default probe limits.`,
)

import { invalidInput, unsupportedFormat } from '../errors.ts'
import type { ScientificReader } from './reader.ts'
import {
  generatedScientificBrowserReaderCatalog,
  generatedScientificSignatures,
  importGeneratedScientificReaderModule,
} from './browser-reader-catalog.generated.ts'

export type ScientificBrowserResourceModel =
  | 'single'
  | 'companion-pair'
  | 'companion-set'
  | 'directory-like'

export interface ScientificBrowserReaderCatalogEntry {
  readonly id: string
  readonly version: string
  readonly format: string
  readonly packageExport: string
  readonly extensions: readonly string[]
  readonly mediaTypes: readonly string[]
  readonly resourceModel: ScientificBrowserResourceModel
  readonly datasetKinds: readonly string[]
  readonly directRangeReads: boolean
  readonly boundary: string
}

export interface ScientificBrowserReaderHints {
  readonly name?: string
  readonly mediaType?: string
  readonly readerId?: string
  /** Optional bytes starting at offset zero. Discovery examines at most 2,048 bytes. */
  readonly header?: Uint8Array
  /** Names supplied by the caller. These are never opened by candidate selection. */
  readonly companionNames?: readonly string[]
}

export const scientificBrowserReaderCatalog = generatedScientificBrowserReaderCatalog

const extensionOf = (name: string | undefined): string | undefined => {
  if (name === undefined) return undefined
  const path = name.replace(/[?#].*$/u, '')
  const leaf = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
  const dot = leaf.lastIndexOf('.')
  return dot < 0 || dot === leaf.length - 1 ? undefined : leaf.slice(dot + 1).toLowerCase()
}

const normalizedMediaType = (mediaType: string | undefined): string | undefined => {
  if (mediaType === undefined) return undefined
  const value = mediaType.split(';', 1)[0]?.trim().toLowerCase()
  return value === undefined || value.length === 0 ? undefined : value
}

const sharedHeaderReaders = (header: Uint8Array): readonly string[] | undefined => {
  for (const [offset, bytes, ids] of generatedScientificSignatures) {
    if (offset + bytes.length > header.length) continue
    if (bytes.every((byte, index) => header[offset + index] === byte)) return ids
  }
  const text = new TextDecoder().decode(header.subarray(0, 2048)).trimStart()
  if (/^ENVI[\r\n]/u.test(text)) return ['purejsimage/envi']
  if (text.startsWith('###CBF:')) return ['purejsimage/cbf']
  if (/^\{\r?\n[ \t]*HEADER_BYTES[ \t]*=/u.test(text)) return ['purejsimage/smv']
  if (/^\{\r?\n[ \t]*(?:HeaderID|EDF_)/iu.test(text)) return ['purejsimage/edf']
  if (text.startsWith('<')) {
    // Ignore prologs and comments. Never expand entities or follow XML references here.
    const root = text
      .replace(/<\?[\s\S]*?\?>|<!--[\s\S]*?-->/gu, '')
      .trimStart()
      .match(/^<(?:[\w.-]+:)?([\w.-]+)(?:\s|\/?>)/u)?.[1]
    if (root === 'SpimData') return ['purejsimage/bdv']
    if (root === 'root') return ['purejsimage/empad']
    if (root === 'Product_Observational') return ['purejsimage/pds4']
    if (root === 'mzML') return ['purejsimage/imzml']
    if (root === 'VTKFile') return ['purejsimage/vti']
  }
  return undefined
}

// The small fallback covers formats without a distinctive fixed header. In
// particular a raw input can only be identified with the supplied companion.
const unmarked = new Set([
  'purejsimage/igor-binary-wave',
  'purejsimage/digital-micrograph',
  'purejsimage/tia-ser',
  'purejsimage/tia-emi',
  'purejsimage/mib',
  'purejsimage/ebsd-text',
  'purejsimage/emsa',
  'purejsimage/meta-image',
  'purejsimage/astro-zarr',
  'purejsimage/ome-zarr',
  'purejsimage/zspy',
  'purejsimage/envi',
  'purejsimage/rpl',
])

/** @internal Also used to test selection independently of the number of installed readers. */
export const selectScientificBrowserReaders = (
  catalog: readonly ScientificBrowserReaderCatalogEntry[],
  hints: Readonly<ScientificBrowserReaderHints>,
): readonly ScientificBrowserReaderCatalogEntry[] => {
  if (hints.readerId !== undefined) {
    const explicit = catalog.find(({ id }) => id === hints.readerId)
    if (explicit === undefined) {
      throw unsupportedFormat(`Scientific reader ${hints.readerId} is not in the browser catalog`)
    }
    return Object.freeze([explicit])
  }
  const extension = extensionOf(hints.name)
  const mediaType = normalizedMediaType(hints.mediaType)
  const candidates = catalog.filter(
    (entry) =>
      (extension !== undefined && entry.extensions.includes(extension)) ||
      (mediaType !== undefined && entry.mediaTypes.includes(mediaType)),
  )
  if (hints.header !== undefined) {
    const base = hints.name?.replace(/\.[^./]+$/u, '')
    // A .hdr sibling also occurs with self-describing Merlin MIB files.
    // Only infer raw layouts for raw payloads or otherwise unknown inputs.
    const rawPayload = !candidates.length || ['bin', 'img', 'raw', 'dat'].includes(extension ?? '')
    if (base && hints.companionNames && rawPayload && extension !== 'hdr' && extension !== 'rpl') {
      const raw = new Set<string>()
      if (hints.companionNames.includes(`${base}.hdr`)) raw.add('purejsimage/envi')
      if (hints.companionNames.includes(`${base}.rpl`)) raw.add('purejsimage/rpl')
      if (raw.size) return Object.freeze(catalog.filter(({ id }) => raw.has(id)))
    }
    const ids = sharedHeaderReaders(hints.header)
    if (ids) {
      const matching = candidates.filter(({ id }) => ids.includes(id))
      return Object.freeze(
        matching.length ? matching : catalog.filter(({ id }) => ids.includes(id)),
      )
    }
    const leaf = hints.name?.split('/').at(-1)
    if (
      leaf &&
      ['attributes.json', 'info', '.zgroup', 'zarr.json', '.zarray'].includes(leaf) &&
      new TextDecoder().decode(hints.header.subarray(0, 2048)).trimStart().startsWith('{')
    ) {
      const stores =
        leaf === 'attributes.json'
          ? ['purejsimage/n5']
          : leaf === 'info'
            ? ['purejsimage/neuroglancer']
            : [
                'purejsimage/astro-zarr',
                'purejsimage/ome-zarr',
                'purejsimage/zspy',
                'purejsimage/zarr',
              ]
      return Object.freeze(catalog.filter(({ id }) => stores.includes(id)))
    }
    if (!candidates.length) {
      return Object.freeze(catalog.filter(({ id }) => unmarked.has(id)))
    }
  }
  return candidates.length === 0 ? catalog : Object.freeze(candidates)
}

/**
 * Return a deterministic candidate set. Hints choose chunks to load but never select a reader.
 * Registered readers still inspect bytes under ScientificReaderRegistry probe limits.
 */
export const candidateScientificBrowserReaders = (
  hints: Readonly<ScientificBrowserReaderHints> = {},
): readonly ScientificBrowserReaderCatalogEntry[] =>
  selectScientificBrowserReaders(scientificBrowserReaderCatalog, hints)

const isScientificReader = (value: unknown): value is ScientificReader =>
  value !== null &&
  typeof value === 'object' &&
  'descriptor' in value &&
  'probe' in value &&
  typeof value.probe === 'function' &&
  'open' in value &&
  typeof value.open === 'function'

const moduleValues = (value: unknown): readonly unknown[] =>
  value !== null && typeof value === 'object' ? Object.values(value) : []

/** Dynamically load one explicit scientific reader chunk and validate its descriptor identity. */
export const loadScientificBrowserReader = async (id: string): Promise<ScientificReader> => {
  const entry = scientificBrowserReaderCatalog.find((candidate) => candidate.id === id)
  if (entry === undefined) {
    throw unsupportedFormat(`Scientific reader ${id} is not in the browser catalog`)
  }
  const module = await importGeneratedScientificReaderModule(id)
  const readers = moduleValues(module).filter(isScientificReader)
  const matches = readers.filter(
    ({ descriptor }) => descriptor.id === entry.id && descriptor.version === entry.version,
  )
  if (matches.length !== 1) {
    throw invalidInput(
      `Scientific reader module ${entry.packageExport} did not expose exactly ${entry.id}@${entry.version}`,
    )
  }
  const reader = matches[0]
  if (reader === undefined) {
    throw invalidInput(`Scientific reader module ${entry.packageExport} is empty`)
  }
  return reader
}

/** Load only the reader chunks selected by the header, resource hints or explicit reader ID. */
export const loadCandidateScientificBrowserReaders = async (
  hints: Readonly<ScientificBrowserReaderHints> = {},
): Promise<readonly ScientificReader[]> =>
  Object.freeze(
    await Promise.all(
      candidateScientificBrowserReaders(hints).map(({ id }) => loadScientificBrowserReader(id)),
    ),
  )

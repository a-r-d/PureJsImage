import { invalidInput, unsupportedFormat } from '../errors.ts'
import {
  generatedScientificBrowserReaderCatalog,
  generatedScientificSignatures,
  importGeneratedScientificReaderModule,
} from './browser-reader-catalog.generated.ts'
import type { ScientificReader } from './reader.ts'
import { scientificResourceHints } from './readers/shared.ts'
import { xmlRootPrefix } from '../xml-prefix.ts'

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

const sharedHeaderReaders = (header: Uint8Array, leaf: string): readonly string[] | undefined => {
  // A valid container may also contain another format's marker at a fixed offset.
  const matches: string[] = []
  for (const [offset, bytes, ids] of generatedScientificSignatures) {
    if (offset + bytes.length > header.length) continue
    if (bytes.every((byte, index) => header[offset + index] === byte)) matches.push(...ids)
  }
  if (matches.length)
    return matches.filter(
      (id) =>
        (id !== 'purejsimage/arina' || leaf.endsWith('_master.h5')) &&
        (id !== 'purejsimage/datx' || leaf.endsWith('.datx')) &&
        (id !== 'purejsimage/lext' || leaf.endsWith('.lext')),
    )
  if (
    header.length >= 20 &&
    header[0] === 12 &&
    header[16] === 12 &&
    [1, 2, 3, 17, 18, 19].every((i) => header[i] === 0)
  )
    return ['purejsimage/semper']
  if (
    header[0] === 73 &&
    header[1] === 77 &&
    header[13] === 0 &&
    (header[12] === 2 || header[12] === 3)
  )
    return ['purejsimage/hamamatsu-img']
  const text = new TextDecoder().decode(header.subarray(0, 2048)).trimStart()
  if (/^No\d+\s/u.test(text)) return ['purejsimage/kcd']
  if (/^ENVI[\r\n]/u.test(text)) return ['purejsimage/envi']
  if (text.startsWith('###CBF:')) return ['purejsimage/cbf']
  if (/^\{\r?\n[ \t]*HEADER_BYTES[ \t]*=/u.test(text)) return ['purejsimage/smv']
  if (/^\{\r?\n[ \t]*(?:HeaderID|EDF_)/iu.test(text)) return ['purejsimage/edf']
  if (/^\{\s*(?:"|\}|$)/u.test(text)) {
    if (leaf === 'attributes.json') return ['purejsimage/n5']
    if (leaf === 'info') return ['purejsimage/neuroglancer']
    const zarr = [
      'purejsimage/astro-zarr',
      'purejsimage/ome-zarr',
      'purejsimage/zspy',
      'purejsimage/zarr',
    ]
    if (['.zgroup', 'zarr.json', '.zarray'].includes(leaf)) return zarr
    return [...zarr, 'purejsimage/n5', 'purejsimage/neuroglancer']
  }
  if (text.startsWith('<')) {
    // Ignore prologs and comments. Never expand entities or follow XML references here.
    const root = xmlRootPrefix(text).match(/^<(?:[\w.-]+:)?([\w.-]+)(?:\s|\/?>)/u)?.[1]
    if (root === 'LSX_Data') return ['purejsimage/jobin-yvon']
    if (root === 'XmlMain') return ['purejsimage/trivista']
    if (root === 'TRTSpectrum') return ['purejsimage/spx']
    if (root === 'SpimData') return ['purejsimage/bdv']
    if (root === 'XFDU' || (root === 'product' && text.includes('<adsHeader>')))
      return ['purejsimage/sentinel1']
    if (root === 'root') return ['purejsimage/empad']
    if (root === 'Product_Observational') return ['purejsimage/pds4']
    if (root === 'mzML') return ['purejsimage/imzml']
    if (root === 'VTKFile') return ['purejsimage/vti']
  }
  return undefined
}

const genericContainer = ({ id }: ScientificBrowserReaderCatalogEntry) =>
  id === 'purejsimage/tiff' || id === 'purejsimage/hdf5' || id === 'purejsimage/jpeg'

// The small fallback covers formats without a distinctive fixed header. HDF5
// can have a user block that puts its signature beyond the discovery prefix.
const unmarked = new Set([
  'purejsimage/igor-binary-wave',
  'purejsimage/dsn6',
  'purejsimage/hdf5',
  'purejsimage/digital-micrograph',
  'purejsimage/mib',
  'purejsimage/ebsd-text',
  'purejsimage/emsa',
  'purejsimage/meta-image',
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
  const { leaf, extension, mediaType } = scientificResourceHints(hints)
  const candidates = catalog.filter(
    (entry) =>
      (entry.id === 'purejsimage/chgcar' && /^chgcar(?:$|[._-])/u.test(leaf)) ||
      (entry.id === 'purejsimage/mgh' && leaf.endsWith('.mgh.gz')) ||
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
    const ids = sharedHeaderReaders(hints.header, leaf)
    if (ids) {
      // A specific extension such as .emd can narrow a family. Generic names
      // and MIME types must keep the dialects that can outscore the base reader.
      const matching = candidates.filter(({ id }) => ids.includes(id))
      if (matching.length && extension && extension !== 'gz' && !matching.some(genericContainer))
        return Object.freeze(matching)
      return Object.freeze(catalog.filter(({ id }) => ids.includes(id)))
    }
    // A generic extension with no matching signature may be a renamed input.
    if (!candidates.length || candidates.some(genericContainer)) {
      return Object.freeze(
        catalog.filter((entry) => unmarked.has(entry.id) || candidates.includes(entry)),
      )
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

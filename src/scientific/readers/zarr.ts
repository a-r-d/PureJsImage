import { type AbortOptions, combineAbortSignals, throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { readExactly } from '../../source.ts'
import {
  createZarrStore,
  normalizeZarrObjectPath,
  parseZarrNodeJson,
  readZarrJsonBytes,
  type ZarrArrayMetadata,
  type ZarrStoreLimits,
} from '../../zarr/core.ts'
import { normalizeScientificDatasetDescriptor } from '../dataset.ts'
import { jsonPrefix } from '../formats/directory-array.ts'
import { createZarrRasterDataset } from '../formats/zarr-raster.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { indexAxis } from './microscopy-shared.ts'
import { arrayDocument } from './shared.ts'

export const zarrReaderDescriptor = Object.freeze({
  id: 'purejsimage/zarr',
  version: '1.0.0',
  format: 'Zarr',
  extensions: Object.freeze(['zarr']),
  mediaTypes: Object.freeze(['application/x-zarr']),
  capabilities: Object.freeze({
    resources: 'directory-like',
    datasets: 'multiple',
    axes: 'ranked',
    zarr: '2-3',
  }),
})

export interface ZarrReaderOptions {
  /** Select these arrays relative to a group. The default opens an array's own metadata. */
  readonly arrayPaths?: readonly string[]
}

const limits = Object.freeze({
  maxMetadataBytes: 1_048_576,
  maxDimensions: 16,
  maxChunkBytes: 67_108_864,
  maxDecodedChunkBytes: 67_108_864,
  maxOpenSources: 256,
  maxCachedChunkBytes: 16_777_216,
  maxStoreResolutions: 512,
  maxRegionBytes: 8_388_608,
  rowsPerBlock: 32,
} satisfies ZarrStoreLimits & { maxRegionBytes: number; rowsPerBlock: number })

const describeArray = (image: ZarrArrayMetadata, format: 2 | 3) => {
  if (image.shape.includes(0))
    throw unsupportedOperation('Empty Zarr arrays have no readable samples')
  const used = new Set(image.dimensionNames)
  const axes = image.shape.map((length, i) => {
    // An array's storage order alone carries no axis semantics. Keep native
    // names and give anonymous dimensions collision-free index labels.
    let id = image.dimensionNames?.[i]
    if (id == null) {
      id = `dim${i}`
      while (used.has(id)) id = `_${id}`
      used.add(id)
    }
    return indexAxis(id, length)
  })
  return normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes,
    sampleType: image.dataType,
    components: [{ id: 'value', kind: 'scalar' }],
    metadata: {
      zarrFormat: format,
      path: image.path,
      chunkShape: image.chunkShape,
      dimensionNames: image.dimensionNames ?? axes.map(() => null),
      attributes: image.attributes,
    },
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: axes.length === 1 ? 'none' : 'any-axis-pair' },
      seriesReads: { kind: 'any-axis' },
    },
  })
}

const metadataRoot = async (context: ScientificOpenContext) => {
  const { name, source } = context.primary
  if (source.size > limits.maxMetadataBytes) throw limitExceeded('Zarr metadata exceeds 1 MiB')
  const node = parseZarrNodeJson(
    readZarrJsonBytes(await readExactly(source, 0, source.size, context)),
  )
  if (!node) throw invalidInput('Expected a Zarr v2 or v3 metadata object')
  const leaf = node.format === 3 ? 'zarr.json' : node.nodeType === 'array' ? '.zarray' : '.zgroup'
  // Even if the metadata was renamed, all objects belong to its parent
  // directory. Falling back to the store root could read an unrelated array.
  const supplied = name ? normalizeZarrObjectPath(name) : leaf
  const start = supplied.lastIndexOf('/') + 1
  const filename = supplied.slice(start)
  if (['.zarray', '.zgroup', 'zarr.json'].includes(filename) && filename !== leaf)
    throw invalidInput('Zarr metadata filename disagrees with its format')
  const prefix = supplied.endsWith('.zarr') ? `${supplied}/` : supplied.slice(0, start)
  const key = prefix + leaf
  return { ...node, key, leaf }
}

const openZarr = async (context: ScientificOpenContext, paths: readonly string[]) => {
  const { primary, companions, signal } = context
  throwIfAborted(signal)
  if (!companions) throw invalidInput('Zarr requires a directory of companion objects')
  const { key, leaf, format, nodeType } = await metadataRoot(context)
  if (nodeType === 'group' && !paths.length)
    throw unsupportedOperation(
      'Open a Zarr array directly or supply arrayPaths when opening a group',
    )
  if (nodeType === 'array' && paths.length)
    throw invalidInput('Zarr arrayPaths require a group root')
  const store = createZarrStore(
    {
      async resolve(relative, readSignal) {
        throwIfAborted(readSignal)
        if (relative === key) return primary
        const object = await companions.resolve(
          { kind: 'relative-name', name: relative },
          readSignal ? { signal: readSignal } : {},
        )
        throwIfAborted(readSignal)
        return object
      },
    },
    key,
    limits,
    format,
  )
  try {
    const lifetime = new AbortController()
    const active = combineAbortSignals(lifetime.signal, signal)
    if (nodeType === 'group') await store.openGroup('', active)
    const entries = []
    for (const path of paths.length ? paths : ['']) {
      throwIfAborted(active)
      const image = await store.openArray(path, active)
      const descriptor = describeArray(image, format)
      const label = image.attributes.long_name
      const ids = format === 3 ? [leaf] : [leaf, '.zattrs']
      if (path) {
        if (format === 3) ids.push(`${path}/zarr.json`)
        else ids.push(`${path}/.zarray`, `${path}/.zattrs`)
      }
      entries.push({
        id: path || 'array',
        name: typeof label === 'string' && label.trim() ? label : path || 'Array',
        dataset: createZarrRasterDataset(store, image, descriptor, active, limits),
        resources: await store.identityResources(ids, active),
      })
    }
    const doc = await arrayDocument(context, zarrReaderDescriptor, entries, {
      zarrFormat: format,
      nodeType,
    })
    throwIfAborted(active)
    return Object.freeze({
      ...doc,
      async openDataset(id: string, options?: Readonly<AbortOptions>) {
        throwIfAborted(active)
        return doc.openDataset(id, options)
      },
      close() {
        lifetime.abort(invalidInput('Zarr document is closed'))
        return store.close()
      },
    })
  } catch (error) {
    await store.close()
    throw error
  }
}

export const createZarrReader = (options: Readonly<ZarrReaderOptions> = {}): ScientificReader => {
  const paths = options.arrayPaths ?? []
  if (!Array.isArray(paths)) throw invalidInput('Expected Zarr arrayPaths')
  if (paths.length > 64) throw limitExceeded('Select at most 64 Zarr arrays')
  const selected = paths.map(normalizeZarrObjectPath)
  if (new Set(selected).size !== selected.length) throw invalidInput('Duplicate Zarr array path')
  return Object.freeze({
    descriptor: zarrReaderDescriptor,
    matchesHeader: jsonPrefix,
    async probe(context: Readonly<ScientificOpenContext>) {
      const { source, name } = context.primary
      const length = Math.min(
        source.size,
        name?.endsWith('zarr.json') || name?.endsWith('.zarray') ? 16384 : 1024,
      )
      const bytes = await readExactly(source, 0, length, context)
      if (!jsonPrefix(bytes)) return { confidence: 0 }
      if (length < source.size) {
        const text = new TextDecoder().decode(bytes)
        if (/"node_type"\s*:\s*"group"/u.test(text) || /"consolidated_metadata"\s*:/u.test(text))
          return { confidence: 0 }
        const array =
          /"node_type"\s*:\s*"array"/u.test(text) ||
          (/"dtype"\s*:/u.test(text) && /"chunks"\s*:/u.test(text))
        return { confidence: array && !selected.length ? 0.65 : 0 }
      }
      const node = parseZarrNodeJson(readZarrJsonBytes(bytes))
      // Group metadata alone cannot distinguish OME, astronomy and generic
      // stores. Only a configured reader knows which child arrays to open.
      if (node?.nodeType === 'group') return { confidence: selected.length ? 0.5 : 0 }
      return { confidence: node?.nodeType === 'array' && !selected.length ? 0.9 : 0 }
    },
    open(context: Readonly<ScientificOpenContext>) {
      return openZarr(context, selected)
    },
  })
}

export const zarrReader = createZarrReader()

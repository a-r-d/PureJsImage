import { openZipArchive } from '../../archive/zip.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import {
  createZarrStore,
  normalizeZarrObjectPath,
  readZarrJsonBytes,
  type ZarrStore,
} from '../../zarr/core.ts'
import { createZipObjectStore, isZipBytes } from '../../zarr/zip-store.ts'
import { hyperSpyDescriptor } from '../formats/hyperspy.ts'
import { createZarrRasterDataset } from '../formats/zarr-raster.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { arrayDocument, scientificResourceHints } from './shared.ts'

export const zspyReaderDescriptor = Object.freeze({
  id: 'purejsimage/zspy',
  version: '1.0.0',
  format: 'HyperSpy ZSpy',
  extensions: Object.freeze(['zspy']),
  mediaTypes: Object.freeze(['application/x-zspy']),
  capabilities: Object.freeze({
    resources: 'directory-like',
    datasets: 'multiple',
    axes: 'ranked',
  }),
})

const limits = {
  maxMetadataBytes: 1_048_576,
  maxDimensions: 8,
  maxChunkBytes: 67_108_864,
  maxDecodedChunkBytes: 67_108_864,
  maxOpenSources: 256,
  maxCachedChunkBytes: 16_777_216,
  maxStoreResolutions: 256,
  maxRegionBytes: 8_388_608,
  rowsPerBlock: 32,
}

const directory = (name: string | undefined) => name === '.zgroup' || name?.endsWith('/.zgroup')
const isZspy = (value: unknown) =>
  typeof value === 'object' &&
  value !== null &&
  'file_format' in value &&
  value.file_format === 'ZSpy'

const openStore = async (
  context: Readonly<ScientificOpenContext>,
  experiment: string | undefined,
) => {
  const { primary, companions, signal } = context
  if (directory(primary.name)) {
    if (!companions) throw invalidInput('ZSpy directory requires a companion resolver')
    const name = normalizeZarrObjectPath(primary.name)
    const store = createZarrStore(
      {
        async resolve(relative, readSignal) {
          if (relative === name) return primary
          return companions.resolve(
            { kind: 'relative-name', name: relative },
            readSignal ? { signal: readSignal } : {},
          )
        },
      },
      name,
      limits,
      2,
    )
    return { store, experiments: [experiment ?? '__unnamed__'] }
  }
  const archive = await openZipArchive(primary.source, {}, signal, 'zspy')
  const experiments: string[] = []
  for (const entry of archive.entries) {
    const name = /^Experiments\/([^/]+)\/data\/\.zarray$/.exec(entry.path)?.[1]
    if (name && (!experiment || experiment === name)) experiments.push(name)
  }
  if (!experiments.length) throw unsupportedOperation('No matching ZSpy experiment in archive')
  if (experiments.length > 1024) throw limitExceeded('Too many ZSpy experiments')
  const store = createZarrStore(createZipObjectStore(archive, limits), '.zgroup', limits, 2, {
    identityKind: 'archive',
    archiveResource: primary,
  })
  return { store, experiments }
}

const readExperiment = async (
  store: ZarrStore,
  id: string,
  context: Readonly<ScientificOpenContext>,
  lifetime: AbortSignal,
) => {
  const { signal } = context
  const path = `Experiments/${id}`
  const image = await store.openArray(`${path}/data`, signal)
  const paths = ['.zgroup', '.zattrs', `${path}/data/.zarray`, `${path}/data/.zattrs`]
  const axes = []
  for (let i = 0; i < image.shape.length; i++) {
    const group = `${path}/axis-${i}`
    axes.push((await store.openGroup(group, signal)).attributes)
    paths.push(`${group}/.zgroup`, `${group}/.zattrs`)
  }
  const descriptor = hyperSpyDescriptor(
    `/${path}`,
    image.dataType,
    image.shape,
    axes,
    context.primary.id,
  )
  return {
    id,
    name: id,
    dataset: createZarrRasterDataset(store, image, descriptor, lifetime, limits),
    resources: await store.identityResources(paths, signal),
  }
}

export interface ZspyReaderOptions {
  /** Select one experiment by name. Directories default to __unnamed__. Archives list all experiments. */
  readonly experiment?: string
}

export const createZspyReader = (options: Readonly<ZspyReaderOptions> = {}): ScientificReader => {
  const experiment =
    options.experiment === undefined ? undefined : normalizeZarrObjectPath(options.experiment)
  if (experiment?.includes('/')) throw invalidInput('Expected a single ZSpy experiment name')
  return Object.freeze({
    descriptor: zspyReaderDescriptor,
    async probe(context: Readonly<ScientificOpenContext>) {
      const { primary, companions } = context
      const name = primary.name
      if (name && directory(name) && companions) {
        const attrs = await companions.resolve(
          { kind: 'relative-name', name: `${name.slice(0, -7)}.zattrs` },
          context,
        )
        if (!attrs || attrs.source.size > 4096) return { confidence: 0 }
        return {
          confidence: isZspy(
            readZarrJsonBytes(await attrs.source.read(0, attrs.source.size, context)),
          )
            ? 1
            : 0,
        }
      }
      const { leaf, mediaType } = scientificResourceHints(primary)
      if (!/\.zspy(?:\.zip)?$/u.test(leaf) && mediaType !== 'application/x-zspy')
        return { confidence: 0 }
      return { confidence: isZipBytes(await primary.source.read(0, 4, context)) ? 0.95 : 0 }
    },
    async open(context: Readonly<ScientificOpenContext>) {
      const { store, experiments } = await openStore(context, experiment)
      try {
        if (!isZspy((await store.openGroup('', context.signal)).attributes))
          throw invalidInput('Missing ZSpy file_format')
        const lifetime = new AbortController()
        const arrays = []
        for (const id of experiments)
          arrays.push(await readExperiment(store, id, context, lifetime.signal))
        return await arrayDocument(
          context,
          zspyReaderDescriptor,
          arrays,
          { container: 'Zarr v2' },
          () => {
            lifetime.abort(invalidInput('ZSpy document is closed'))
            return store.close()
          },
        )
      } catch (error) {
        await store.close()
        throw error
      }
    },
  })
}
export const zspyReader = createZspyReader()

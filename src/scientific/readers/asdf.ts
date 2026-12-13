import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput } from '../../errors.ts'
import { normalizeScientificMetadataObject, type ScientificAxisDescriptor } from '../dataset.ts'
import type { AsdfTreeLimits } from '../formats/asdf-tree.ts'
import { asdfSignature, readAsdf } from '../formats/asdf.ts'
import {
  createScientificDatasetIdentity,
  identifyScientificDataset,
  type ScientificDocument,
  type ScientificOpenContext,
  type ScientificReader,
  type ScientificReaderDescriptor,
} from '../reader.ts'
import { type ContiguousArrayLimits, createContiguousArrayDataset } from './interchange-shared.ts'
import { resourceHasHint } from './shared.ts'

export interface AsdfReaderLimits extends AsdfTreeLimits, ContiguousArrayLimits {}

export interface AsdfReaderOptions {
  readonly limits?: Partial<AsdfReaderLimits>
}

const defaults: AsdfReaderLimits = {
  maxHeaderBytes: 1_048_576,
  maxBlocks: 1024,
  maxArrays: 256,
  maxDimensions: 8,
  maxElements: 1_000_000_000,
  maxRegionBytes: 67_108_864,
  maxReadOperations: 1_048_576,
  rowsPerBlock: 32,
}

export const asdfReaderDescriptor: ScientificReaderDescriptor = Object.freeze({
  id: 'purejsimage/asdf',
  version: '1.0.0',
  format: 'ASDF',
  extensions: Object.freeze(['asdf']),
  mediaTypes: Object.freeze(['application/x-asdf']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'multiple', axes: 'ranked' }),
})

const axesFor = (shape: readonly number[]): readonly ScientificAxisDescriptor[] =>
  shape
    .map((length, index): ScientificAxisDescriptor => {
      const position = shape.length - index
      const id = shape.length > 1 && position === 1 ? 'x' : position === 2 ? 'y' : `axis${index}`
      return { id, length, kind: 'index', coordinates: { type: 'index' } }
    })
    .reverse()

export const createAsdfReader = (options: Readonly<AsdfReaderOptions> = {}): ScientificReader => {
  const limits = Object.freeze({ ...defaults, ...options.limits })
  for (const [name, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value < 1) {
      throw invalidInput(`ASDF ${name} must be a positive safe integer`)
    }
  }
  return Object.freeze({
    descriptor: asdfReaderDescriptor,
    async probe(context: Readonly<ScientificOpenContext>) {
      throwIfAborted(context.signal)
      const options = context.signal === undefined ? {} : { signal: context.signal }
      const prefix = await context.primary.source.read(0, asdfSignature.length, options)
      throwIfAborted(context.signal)
      if (!asdfSignature.every((byte, index) => prefix[index] === byte)) {
        return Object.freeze({ confidence: 0, reason: 'ASDF signature is absent' })
      }
      const hinted = resourceHasHint(
        context.primary,
        asdfReaderDescriptor.extensions,
        asdfReaderDescriptor.mediaTypes,
      )
      return Object.freeze({ confidence: hinted ? 1 : 0.99, reason: 'ASDF signature matches' })
    },
    async open(context: Readonly<ScientificOpenContext>): Promise<ScientificDocument> {
      const options = context.signal === undefined ? {} : { signal: context.signal }
      const { metadata, entries } = await readAsdf(context.primary.source, limits, options)
      const datasets = await Promise.all(
        entries.map(async (entry) => {
          const identity = await createScientificDatasetIdentity({
            reader: asdfReaderDescriptor,
            datasetId: entry.path,
            resources: [context.primary],
          })
          const dataset = createContiguousArrayDataset({
            source: context.primary.source,
            dataOffset: entry.dataByteOffset,
            sourceSampleType: entry.datatype,
            sourceLittleEndian: entry.byteorder === 'little',
            axes: axesFor(entry.shape),
            components: [{ id: 'value', name: 'Value', kind: 'scalar' }],
            metadata: normalizeScientificMetadataObject(entry),
            limits,
          })
          return { id: entry.path, identity, dataset: identifyScientificDataset(dataset, identity) }
        }),
      )
      throwIfAborted(context.signal)
      return Object.freeze({
        reader: Object.freeze({
          id: asdfReaderDescriptor.id,
          version: asdfReaderDescriptor.version,
        }),
        format: asdfReaderDescriptor.format,
        metadata: normalizeScientificMetadataObject(metadata),
        datasets: Object.freeze(
          datasets.map(({ id, identity, dataset }) =>
            Object.freeze({ id, name: id, identity, descriptor: dataset.descriptor }),
          ),
        ),
        async openDataset(id: string, options?: Readonly<AbortOptions>) {
          throwIfAborted(options?.signal ?? context.signal)
          const entry = datasets.find((candidate) => candidate.id === id)
          if (entry === undefined) throw invalidInput(`Unknown ASDF dataset ${id}`)
          return entry.dataset
        },
      })
    },
  })
}

export const asdfReader = createAsdfReader()

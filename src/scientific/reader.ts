import type { AbortOptions } from '../abort.ts'
import { combineAbortSignals, throwIfAborted } from '../abort.ts'
import { ImageError, invalidInput, limitExceeded, unsupportedFormat } from '../errors.ts'
import type { EvidenceContext, EvidenceManagedLease } from '../evidence.ts'
import type { RasterBlock } from '../raster.ts'
import {
  bindImageSourceSignal,
  drainSourceEvidenceDependencies,
  type ImageSource,
  type ImageSourceReadOptions,
  isSessionManagedSource,
  readExactly,
  sourceSessionEnd,
  sourceSessionStart,
  withSourceSession,
} from '../source.ts'
import type { SourceIdentity } from '../source-identity.ts'
import { getImageSourceIdentity, normalizeSourceIdentity } from '../source-identity.ts'
import type {
  NormalizedScientificDatasetDescriptor,
  ScientificDataset,
  ScientificMetadataObject,
  ScientificPlaneReadRequest,
  ScientificSeriesBlock,
  ScientificSeriesReadRequest,
} from './dataset.ts'
import { normalizeScientificMetadataObject } from './dataset.ts'
import { packedSpectra, spectralStorage } from './spectra-source.ts'

/** One named input resource used by a scientific reader. */
export interface ScientificResource {
  readonly id: string
  readonly source: ImageSource
  readonly name?: string
  readonly mediaType?: string
}

export type ScientificCompanionRequest =
  | {
      readonly kind: 'relative-name'
      readonly name: string
    }
  | {
      readonly kind: 'role'
      readonly role: string
      readonly relativeName?: string
    }

/** Runtime adapter for resolving format companions without portable filesystem assumptions. */
export interface ScientificCompanionResolver {
  resolve(
    request: Readonly<ScientificCompanionRequest>,
    options?: Readonly<AbortOptions>,
  ): Promise<ScientificResource | undefined>
}

export interface ScientificProbeLimits {
  /** Sum of logical bytes admitted across all probe reads and resources. */
  readonly maxTotalBytes: number
  /** Number of non-empty source reads admitted across all probes and resources. */
  readonly maxTotalReads: number
  /** Number of reader probes that may execute during one detection. */
  readonly maxReaders: number
  /** Largest single logical source read a probe may request. */
  readonly maxReadBytes: number
  /** Total companion resolver calls admitted across all reader probes. */
  readonly maxCompanionResolutions: number
}

export type ScientificProbeLimitOptions = Partial<ScientificProbeLimits>

export const defaultScientificProbeLimits: Readonly<ScientificProbeLimits> = Object.freeze({
  maxTotalBytes: 65_536,
  maxTotalReads: 64,
  maxReaders: 64,
  maxReadBytes: 16_384,
  maxCompanionResolutions: 32,
})

export interface ScientificOpenContext extends AbortOptions {
  readonly primary: ScientificResource
  readonly companions?: ScientificCompanionResolver
  /** Explicitly select a registered reader and bypass probing. */
  readonly readerId?: string
  /** Disambiguate explicitly registered versions of one reader ID. */
  readonly readerVersion?: string
  readonly probeLimits?: ScientificProbeLimitOptions
  /** Decoded chunk bytes to retain for participating HDF5 readers. EIGER
   * shares this limit across all selected companions. Disabled by default. */
  readonly hdf5ChunkCacheBytes?: number
  /** Optional caller-owned execution evidence. No collector is created by default. */
  readonly evidence?: EvidenceContext
}

export interface ScientificReaderDescriptor {
  readonly id: string
  readonly version: string
  readonly format: string
  /** Lowercase extensions without a leading dot. Hints never override bytes. */
  readonly extensions: readonly string[]
  readonly mediaTypes: readonly string[]
  readonly capabilities: ScientificMetadataObject
}

export interface ScientificProbeResult {
  /** Inclusive confidence from 0 (not this format) through 1 (definitive match). */
  readonly confidence: number
  readonly reason?: string
}

export interface ScientificDatasetSummary {
  readonly id: string
  readonly name?: string
  readonly descriptor: NormalizedScientificDatasetDescriptor
  readonly identity: ScientificDatasetIdentity
  readonly metadata?: ScientificMetadataObject
}

export interface ScientificDatasetResourceIdentity {
  readonly id: string
  readonly identity: SourceIdentity
}

/** Complete semantic identity of one dataset exposed by a scientific document. */
export interface ScientificDatasetIdentity {
  readonly kind: 'scientific-dataset'
  readonly reader: ScientificDocumentReaderInfo
  readonly datasetId: string
  readonly resources: readonly ScientificDatasetResourceIdentity[]
}

export interface ScientificDocumentReaderInfo {
  readonly id: string
  readonly version: string
}

export interface ScientificDocument {
  readonly reader: ScientificDocumentReaderInfo
  readonly format: string
  readonly metadata: ScientificMetadataObject
  readonly datasets: readonly ScientificDatasetSummary[]
  openDataset(id: string, options?: Readonly<AbortOptions>): Promise<ScientificDataset>
  close?(): void | Promise<void>
}

const datasetIdentities = new WeakMap<ScientificDataset, ScientificDatasetIdentity>()

const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0

export const createScientificDatasetIdentity = async (options: {
  readonly reader: ScientificDocumentReaderInfo
  readonly datasetId: string
  readonly resources: readonly Pick<ScientificResource, 'id' | 'source'>[]
}): Promise<ScientificDatasetIdentity> => {
  const reader = Object.freeze({
    id: normalizeReaderId(options.reader.id, 'Scientific dataset reader id'),
    version: requiredString(options.reader.version, 'Scientific dataset reader version'),
  })
  const datasetId = requiredString(options.datasetId, 'Scientific dataset id')
  const seen = new Set<string>()
  const resources: ScientificDatasetResourceIdentity[] = []
  for (const resource of options.resources) {
    const id = requiredString(resource.id, 'Scientific dataset resource id')
    if (seen.has(id)) throw invalidInput(`Scientific dataset repeats resource identity ${id}`)
    seen.add(id)
    resources.push(
      Object.freeze({
        id,
        identity: normalizeSourceIdentity(await getImageSourceIdentity(resource.source)),
      }),
    )
  }
  if (resources.length === 0) throw invalidInput('Scientific dataset identity requires a resource')
  resources.sort((left, right) => compareText(left.id, right.id))
  return Object.freeze({
    kind: 'scientific-dataset',
    reader,
    datasetId,
    resources: Object.freeze(resources),
  })
}

/** Attach a document-derived identity without changing the portable ScientificDataset shape. */
export const identifyScientificDataset = (
  dataset: ScientificDataset,
  identity: ScientificDatasetIdentity,
): ScientificDataset => {
  datasetIdentities.set(dataset, identity)
  return dataset
}

/** Return the reader-derived identity, or undefined for a synthetic/custom dataset. */
export const getScientificDatasetIdentity = (
  dataset: ScientificDataset,
): ScientificDatasetIdentity | undefined => datasetIdentities.get(dataset)

/** Attach each array to its container resource, even when its bytes come from a subrange. */
export const arrayDocument = async (
  context: Readonly<ScientificOpenContext>,
  reader: ScientificReaderDescriptor,
  datasets: readonly {
    readonly id: string
    readonly name: string
    readonly dataset: ScientificDataset
    readonly resources?: readonly Pick<ScientificResource, 'id' | 'source'>[]
  }[],
  metadata: ScientificMetadataObject = {},
  close?: () => void | Promise<void>,
): Promise<ScientificDocument> => {
  const byId = new Map<string, ScientificDataset>()
  const summaries = []
  for (const { id, name, dataset, resources } of datasets) {
    throwIfAborted(context.signal)
    if (byId.has(id)) throw invalidInput(`Duplicate dataset ${id}`)
    const identity = await createScientificDatasetIdentity({
      reader,
      datasetId: id,
      resources: resources ?? [context.primary],
    })
    byId.set(id, identifyScientificDataset(dataset, identity))
    summaries.push(Object.freeze({ id, name, descriptor: dataset.descriptor, identity }))
  }
  return Object.freeze({
    reader: Object.freeze({ id: reader.id, version: reader.version }),
    format: reader.format,
    metadata: normalizeScientificMetadataObject(metadata),
    datasets: Object.freeze(summaries),
    async openDataset(id: string, options?: Readonly<AbortOptions>) {
      throwIfAborted(options?.signal ?? context.signal)
      const dataset = byId.get(id)
      if (!dataset) throw invalidInput(`Unknown ${reader.format} dataset ${id}`)
      return dataset
    },
    ...(close ? { close } : {}),
  })
}

/** Executable reader code kept separate from its JSON-safe descriptor. */
export interface ScientificReader {
  readonly descriptor: ScientificReaderDescriptor
  /**
   * Optional rejection test on the first 512 bytes (or the entire shorter file).
   * When the registry exceeds maxReaders, return false only for impossible inputs.
   * Treat the shared prefix as read-only. A match still requires a full probe.
   */
  matchesHeader?(prefix: Uint8Array): boolean
  probe(context: Readonly<ScientificOpenContext>): Promise<ScientificProbeResult>
  open(context: Readonly<ScientificOpenContext>): Promise<ScientificDocument>
}

export interface ScientificProbeStats {
  readonly readers: number
  readonly reads: number
  readonly bytes: number
  readonly companionResolutions: number
}

export interface ScientificReaderDetection {
  readonly reader: ScientificReaderDescriptor
  readonly confidence: number
  readonly reason?: string
  readonly stats: ScientificProbeStats
}

interface RegisteredReader {
  readonly descriptor: ScientificReaderDescriptor
  readonly implementation: ScientificReader
}

const requiredString = (value: unknown, label: string): string => {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw invalidInput(`${label} must be a non-empty string`)
  }
  return value
}

const optionalString = (value: unknown, label: string): string | undefined =>
  value === undefined ? undefined : requiredString(value, label)

const evidenceFailureCode = (error: unknown): string =>
  error instanceof ImageError ? error.code : 'UNKNOWN'

const positiveInteger = (value: unknown, label: string): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw invalidInput(`${label} must be a positive safe integer`)
  }
  return value
}

const readerIdPattern = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._/-]*$/
const rolePattern = /^[a-z0-9][a-z0-9._-]*$/
const extensionPattern = /^[a-z0-9][a-z0-9+_-]*$/

const normalizeReaderId = (value: unknown, label: string): string => {
  const id = requiredString(value, label)
  if (!readerIdPattern.test(id)) {
    throw invalidInput(`${label} must be a lowercase namespaced identifier`)
  }
  return id
}

const normalizeStringHints = (
  value: unknown,
  label: string,
  validate: (entry: string) => boolean,
): readonly string[] => {
  if (!Array.isArray(value)) throw invalidInput(`${label} must be an array`)
  const output: string[] = []
  const seen = new Set<string>()
  for (let index = 0; index < value.length; index += 1) {
    const entry = requiredString(value[index], `${label}[${index}]`).toLowerCase()
    if (!validate(entry)) throw invalidInput(`${label}[${index}] is invalid`)
    if (seen.has(entry)) throw invalidInput(`${label} contains duplicate ${entry}`)
    seen.add(entry)
    output.push(entry)
  }
  return Object.freeze(output)
}

const normalizeReaderDescriptor = (value: ScientificReaderDescriptor): ScientificReaderDescriptor =>
  Object.freeze({
    id: normalizeReaderId(value.id, 'Scientific reader id'),
    version: requiredString(value.version, 'Scientific reader version'),
    format: requiredString(value.format, 'Scientific reader format'),
    extensions: normalizeStringHints(value.extensions, 'Scientific reader extensions', (entry) =>
      extensionPattern.test(entry),
    ),
    mediaTypes: normalizeStringHints(
      value.mediaTypes,
      'Scientific reader mediaTypes',
      (entry) => entry.includes('/') && !/\s/.test(entry),
    ),
    capabilities: normalizeScientificMetadataObject(value.capabilities),
  })

const normalizeResource = (value: ScientificResource, label: string): ScientificResource => {
  const id = requiredString(value.id, `${label}.id`)
  if (
    value.source === null ||
    typeof value.source !== 'object' ||
    !Number.isSafeInteger(value.source.size) ||
    value.source.size < 0 ||
    typeof value.source.read !== 'function'
  ) {
    throw invalidInput(`${label}.source must be an ImageSource with a valid size`)
  }
  const name = optionalString(value.name, `${label}.name`)
  const mediaType = optionalString(value.mediaType, `${label}.mediaType`)
  return Object.freeze({
    id,
    source: value.source,
    ...(name === undefined ? {} : { name }),
    ...(mediaType === undefined ? {} : { mediaType: mediaType.toLowerCase() }),
  })
}

/** Reject absolute, backslash, empty-segment, and traversal-like companion names. */
export const normalizeScientificRelativeName = (value: unknown): string => {
  const name = requiredString(value, 'Scientific companion relative name').normalize('NFC')
  if (
    name.startsWith('/') ||
    name.endsWith('/') ||
    name.includes('\\') ||
    name.includes('\0') ||
    /^[a-z][a-z0-9+.-]*:/i.test(name)
  ) {
    throw invalidInput('Scientific companion name must be a normalized relative name')
  }
  const segments = name.split('/')
  if (segments.some((segment) => segment.length === 0 || segment === '.' || segment === '..')) {
    throw invalidInput('Scientific companion name must not contain empty or traversal segments')
  }
  return name
}

export const normalizeScientificCompanionRequest = (
  value: Readonly<ScientificCompanionRequest>,
): ScientificCompanionRequest => {
  if (value.kind === 'relative-name') {
    return Object.freeze({
      kind: 'relative-name',
      name: normalizeScientificRelativeName(value.name),
    })
  }
  if (value.kind !== 'role') throw invalidInput('Scientific companion request kind is invalid')
  const role = requiredString(value.role, 'Scientific companion role').toLowerCase()
  if (!rolePattern.test(role)) {
    throw invalidInput('Scientific companion role must be a lowercase identifier')
  }
  const relativeName =
    value.relativeName === undefined
      ? undefined
      : normalizeScientificRelativeName(value.relativeName)
  return Object.freeze({
    kind: 'role',
    role,
    ...(relativeName === undefined ? {} : { relativeName }),
  })
}

export const resolveScientificProbeLimits = (
  options: ScientificProbeLimitOptions = {},
): Readonly<ScientificProbeLimits> =>
  Object.freeze({
    maxTotalBytes: positiveInteger(
      options.maxTotalBytes ?? defaultScientificProbeLimits.maxTotalBytes,
      'Scientific probe maxTotalBytes',
    ),
    maxTotalReads: positiveInteger(
      options.maxTotalReads ?? defaultScientificProbeLimits.maxTotalReads,
      'Scientific probe maxTotalReads',
    ),
    maxReaders: positiveInteger(
      options.maxReaders ?? defaultScientificProbeLimits.maxReaders,
      'Scientific probe maxReaders',
    ),
    maxReadBytes: positiveInteger(
      options.maxReadBytes ?? defaultScientificProbeLimits.maxReadBytes,
      'Scientific probe maxReadBytes',
    ),
    maxCompanionResolutions: positiveInteger(
      options.maxCompanionResolutions ?? defaultScientificProbeLimits.maxCompanionResolutions,
      'Scientific probe maxCompanionResolutions',
    ),
  })

class ScientificProbeBudget {
  readonly limits: Readonly<ScientificProbeLimits>
  #bytes = 0
  #reads = 0
  #readers = 0
  #companionResolutions = 0

  constructor(limits: Readonly<ScientificProbeLimits>) {
    this.limits = limits
  }

  admitReader(): void {
    if (this.#readers >= this.limits.maxReaders) {
      throw limitExceeded(`Scientific detection exceeds maxReaders ${this.limits.maxReaders}`)
    }
    this.#readers += 1
  }

  admitRead(size: number, offset: number, length: number): number {
    if (!Number.isSafeInteger(offset) || offset < 0) {
      throw invalidInput('Scientific probe read offset must be a non-negative safe integer')
    }
    if (!Number.isSafeInteger(length) || length < 0) {
      throw invalidInput('Scientific probe read length must be a non-negative safe integer')
    }
    if (length > this.limits.maxReadBytes) {
      throw limitExceeded(
        `Scientific probe read ${length} exceeds maxReadBytes ${this.limits.maxReadBytes}`,
      )
    }
    const bytes = offset >= size ? 0 : Math.min(length, size - offset)
    if (bytes === 0) return 0
    if (this.#reads >= this.limits.maxTotalReads) {
      throw limitExceeded(`Scientific detection exceeds maxTotalReads ${this.limits.maxTotalReads}`)
    }
    if (this.#bytes + bytes > this.limits.maxTotalBytes) {
      throw limitExceeded(`Scientific detection exceeds maxTotalBytes ${this.limits.maxTotalBytes}`)
    }
    this.#reads += 1
    this.#bytes += bytes
    return bytes
  }

  admitCompanionResolution(): void {
    if (this.#companionResolutions >= this.limits.maxCompanionResolutions) {
      throw limitExceeded(
        `Scientific detection exceeds maxCompanionResolutions ${this.limits.maxCompanionResolutions}`,
      )
    }
    this.#companionResolutions += 1
  }

  get stats(): ScientificProbeStats {
    return Object.freeze({
      readers: this.#readers,
      reads: this.#reads,
      bytes: this.#bytes,
      companionResolutions: this.#companionResolutions,
    })
  }
}

class ProbeLimitedSource implements ImageSource {
  readonly size: number
  readonly #source: ImageSource
  readonly #budget: ScientificProbeBudget
  readonly #signal: AbortSignal | undefined

  constructor(source: ImageSource, budget: ScientificProbeBudget, signal: AbortSignal | undefined) {
    this.#source = source
    this.#budget = budget
    this.#signal = signal
    this.size = source.size
  }

  [sourceSessionStart](): void {
    if (isSessionManagedSource(this.#source)) this.#source[sourceSessionStart]()
  }

  async [sourceSessionEnd](): Promise<void> {
    if (isSessionManagedSource(this.#source)) await this.#source[sourceSessionEnd]()
  }

  async read(
    offset: number,
    length: number,
    options: Readonly<ImageSourceReadOptions> = {},
  ): Promise<Uint8Array> {
    const signal = combineAbortSignals(this.#signal, options.signal)
    throwIfAborted(signal)
    const expectedBytes = this.#budget.admitRead(this.size, offset, length)
    const data = await this.#source.read(offset, length, {
      ...(signal === undefined ? {} : { signal }),
    })
    throwIfAborted(signal)
    if (data.byteLength !== expectedBytes) {
      throw invalidInput(
        `Scientific probe source returned ${data.byteLength} bytes for an admitted ${expectedBytes}-byte read`,
      )
    }
    return data
  }
}

const boundResource = (
  resource: ScientificResource,
  signal: AbortSignal | undefined,
  budget: ScientificProbeBudget | undefined,
  label: string,
): ScientificResource => {
  const normalized = normalizeResource(resource, label)
  const source =
    budget === undefined
      ? bindImageSourceSignal(normalized.source, signal)
      : new ProbeLimitedSource(normalized.source, budget, signal)
  return Object.freeze({ ...normalized, source })
}

const boundCompanions = (
  resolver: ScientificCompanionResolver | undefined,
  signal: AbortSignal | undefined,
  budget: ScientificProbeBudget | undefined,
): ScientificCompanionResolver | undefined => {
  if (resolver === undefined) return undefined
  return Object.freeze({
    async resolve(
      request: Readonly<ScientificCompanionRequest>,
      options: Readonly<AbortOptions> = {},
    ): Promise<ScientificResource | undefined> {
      const normalizedRequest = normalizeScientificCompanionRequest(request)
      const combinedSignal = combineAbortSignals(signal, options.signal)
      throwIfAborted(combinedSignal)
      budget?.admitCompanionResolution()
      const resource = await resolver.resolve(normalizedRequest, {
        ...(combinedSignal === undefined ? {} : { signal: combinedSignal }),
      })
      throwIfAborted(combinedSignal)
      return resource === undefined
        ? undefined
        : boundResource(resource, combinedSignal, budget, 'Scientific companion resource')
    },
  })
}

const normalizeContext = (
  context: Readonly<ScientificOpenContext>,
  budget?: ScientificProbeBudget,
): ScientificOpenContext => {
  const readerId =
    context.readerId === undefined
      ? undefined
      : normalizeReaderId(context.readerId, 'Explicit scientific reader id')
  const readerVersion = optionalString(context.readerVersion, 'Explicit scientific reader version')
  if (readerVersion !== undefined && readerId === undefined) {
    throw invalidInput('Scientific readerVersion requires readerId')
  }
  const probeLimits = resolveScientificProbeLimits(context.probeLimits)
  const companions = boundCompanions(context.companions, context.signal, budget)
  return Object.freeze({
    primary: boundResource(context.primary, context.signal, budget, 'Scientific primary resource'),
    ...(companions === undefined ? {} : { companions }),
    ...(readerId === undefined ? {} : { readerId }),
    ...(readerVersion === undefined ? {} : { readerVersion }),
    probeLimits,
    ...(context.hdf5ChunkCacheBytes === undefined
      ? {}
      : { hdf5ChunkCacheBytes: context.hdf5ChunkCacheBytes }),
    ...(context.signal === undefined ? {} : { signal: context.signal }),
    ...(context.evidence === undefined ? {} : { evidence: context.evidence }),
  })
}

const normalizeProbeResult = (
  value: ScientificProbeResult,
  descriptor: ScientificReaderDescriptor,
): ScientificProbeResult => {
  if (!Number.isFinite(value.confidence) || value.confidence < 0 || value.confidence > 1) {
    throw invalidInput(
      `Scientific reader ${descriptor.id}@${descriptor.version} returned confidence outside 0..1`,
    )
  }
  const reason = optionalString(
    value.reason,
    `Scientific reader ${descriptor.id}@${descriptor.version} probe reason`,
  )
  return Object.freeze({
    confidence: value.confidence,
    ...(reason === undefined ? {} : { reason }),
  })
}

const readerKey = (descriptor: ScientificReaderDescriptor): string =>
  `${descriptor.id}\0${descriptor.version}`

const evidenceRasterBlock = (
  block: RasterBlock,
  evidence: EvidenceContext,
  category: string,
): RasterBlock => {
  if (block.release === undefined) return block
  const lease: EvidenceManagedLease = evidence.allocate(category, block.data.byteLength)
  let released = false
  return Object.freeze({
    ...block,
    release: (): void => {
      if (released) return
      released = true
      try {
        block.release?.()
      } finally {
        lease.release()
      }
    },
  })
}

const evidenceSeriesBlock = (
  block: ScientificSeriesBlock,
  evidence: EvidenceContext,
  category: string,
): ScientificSeriesBlock => {
  if (block.release === undefined) return block
  const lease: EvidenceManagedLease = evidence.allocate(category, block.data.byteLength)
  let released = false
  return Object.freeze({
    ...block,
    release: (): void => {
      if (released) return
      released = true
      try {
        block.release?.()
      } finally {
        lease.release()
      }
    },
  })
}

const evidenceDataset = (
  dataset: ScientificDataset,
  source: ImageSource,
  evidence: EvidenceContext,
): ScientificDataset => {
  const scope = evidence.child('scientific-dataset')
  scope.operation({
    operationId: 'scientific-dataset-selection',
    phase: 'planned',
  })
  const wrapped: ScientificDataset = {
    descriptor: dataset.descriptor,
    async *readPlane(request: Readonly<ScientificPlaneReadRequest>): AsyncIterable<RasterBlock> {
      const plane = scope.child('scientific-plane')
      plane.operation({ operationId: 'scientific-plane-read', phase: 'start' })
      let blockIndex = 0
      try {
        for await (const block of dataset.readPlane(request)) {
          const outputId = `scientific-plane-block:${blockIndex}`
          const inputIds = source[drainSourceEvidenceDependencies]?.() ?? []
          plane.operation({ operationId: 'scientific-source-block', phase: 'complete' })
          plane.dependency({ outputId, inputIds, granularity: 'block' })
          blockIndex += 1
          yield evidenceRasterBlock(block, plane, 'scientific-canonical-block')
        }
        plane.operation({ operationId: 'scientific-plane-read', phase: 'complete' })
      } catch (error) {
        if (request.signal?.aborted === true) {
          plane.cancellation('scientific-plane-read')
          plane.operation({ operationId: 'scientific-plane-read', phase: 'cancelled' })
        } else {
          plane.operation({
            operationId: 'scientific-plane-read',
            phase: 'failed',
            failureCode: evidenceFailureCode(error),
          })
        }
        throw error
      }
    },
    ...(dataset.readSeries === undefined
      ? {}
      : {
          async *readSeries(
            request: Readonly<ScientificSeriesReadRequest>,
          ): AsyncIterable<ScientificSeriesBlock> {
            const series = scope.child('scientific-series')
            series.operation({ operationId: 'scientific-series-read', phase: 'start' })
            let blockIndex = 0
            try {
              for await (const block of dataset.readSeries?.(request) ?? []) {
                const outputId = `scientific-series-block:${blockIndex}`
                const inputIds = source[drainSourceEvidenceDependencies]?.() ?? []
                series.operation({ operationId: 'scientific-source-block', phase: 'complete' })
                series.dependency({ outputId, inputIds, granularity: 'block' })
                blockIndex += 1
                yield evidenceSeriesBlock(block, series, 'scientific-canonical-block')
              }
              series.operation({ operationId: 'scientific-series-read', phase: 'complete' })
            } catch (error) {
              if (request.signal?.aborted === true) {
                series.cancellation('scientific-series-read')
                series.operation({ operationId: 'scientific-series-read', phase: 'cancelled' })
              } else {
                series.operation({
                  operationId: 'scientific-series-read',
                  phase: 'failed',
                  failureCode: evidenceFailureCode(error),
                })
              }
              throw error
            }
          },
        }),
  }
  const layout = spectralStorage.get(dataset)
  if (layout) {
    const runs = scope.child('scientific-spectra')
    let block = 0
    spectralStorage.set(wrapped, {
      ...layout,
      evidence: runs,
      async read(x, y, k, bytes, signal, nearby) {
        const operationId = 'scientific-spectrum-run'
        runs.operation({ operationId, phase: 'start' })
        try {
          const input = await layout.read(x, y, k, bytes, signal, nearby)
          throwIfAborted(signal)
          const inputIds = layout.resource?.[drainSourceEvidenceDependencies]?.() ?? []
          runs.dependency({
            outputId: `scientific-spectrum-run:${block++}`,
            inputIds,
            granularity: 'block',
          })
          runs.operation({ operationId, phase: 'complete' })
          return input
        } catch (error) {
          layout.resource?.[drainSourceEvidenceDependencies]?.()
          if (signal?.aborted) {
            runs.cancellation(operationId)
            runs.operation({ operationId, phase: 'cancelled' })
          } else {
            runs.operation({
              operationId,
              phase: 'failed',
              failureCode: evidenceFailureCode(error),
            })
          }
          throw error
        }
      },
    })
  }
  const packed = packedSpectra.get(dataset)
  if (packed) {
    const runs = scope.child('scientific-spectra')
    let block = 0
    packedSpectra.set(wrapped, {
      ...packed,
      recordBlock() {
        runs.operation({ operationId: 'scientific-packed-spectra', phase: 'complete' })
        runs.dependency({
          outputId: `scientific-packed-spectra:${block++}`,
          inputIds: source[drainSourceEvidenceDependencies]?.() ?? [],
          granularity: 'block',
        })
      },
    })
  }
  const identity = getScientificDatasetIdentity(dataset)
  return identity === undefined
    ? Object.freeze(wrapped)
    : identifyScientificDataset(wrapped, identity)
}

const evidenceDocument = (
  document: ScientificDocument,
  source: ImageSource,
  evidence: EvidenceContext,
): ScientificDocument => {
  const scope = evidence.child('scientific-document')
  return Object.freeze({
    reader: document.reader,
    format: document.format,
    metadata: document.metadata,
    datasets: document.datasets,
    async openDataset(
      id: string,
      options: Readonly<AbortOptions> = {},
    ): Promise<ScientificDataset> {
      const datasetScope = scope.child('scientific-dataset-open')
      datasetScope.operation({
        operationId: 'scientific-dataset-open',
        phase: 'start',
      })
      try {
        const dataset = await document.openDataset(id, options)
        datasetScope.operation({
          operationId: 'scientific-dataset-open',
          phase: 'complete',
        })
        return evidenceDataset(dataset, source, datasetScope)
      } catch (error) {
        if (options.signal?.aborted === true) {
          datasetScope.cancellation('scientific-dataset-open')
          datasetScope.operation({
            operationId: 'scientific-dataset-open',
            phase: 'cancelled',
          })
        } else {
          datasetScope.operation({
            operationId: 'scientific-dataset-open',
            phase: 'failed',
            failureCode: evidenceFailureCode(error),
          })
        }
        throw error
      }
    },
    ...(document.close === undefined ? {} : { close: () => document.close?.() }),
  })
}

/** Explicit caller-owned scientific reader registry. Construction has no global side effects. */
export class ScientificReaderRegistry {
  readonly #readers: readonly RegisteredReader[]
  readonly #descriptors: readonly ScientificReaderDescriptor[]

  constructor(readers: Iterable<ScientificReader>) {
    const registered: RegisteredReader[] = []
    const seen = new Set<string>()
    for (const implementation of readers) {
      if (
        implementation === null ||
        typeof implementation !== 'object' ||
        typeof implementation.probe !== 'function' ||
        (implementation.matchesHeader !== undefined &&
          typeof implementation.matchesHeader !== 'function') ||
        typeof implementation.open !== 'function'
      ) {
        throw invalidInput('Scientific reader implementation is invalid')
      }
      const descriptor = normalizeReaderDescriptor(implementation.descriptor)
      const key = readerKey(descriptor)
      if (seen.has(key)) {
        throw invalidInput(`Duplicate scientific reader ${descriptor.id}@${descriptor.version}`)
      }
      seen.add(key)
      registered.push(Object.freeze({ descriptor, implementation }))
    }
    this.#readers = Object.freeze(registered)
    this.#descriptors = Object.freeze(registered.map(({ descriptor }) => descriptor))
  }

  /** Frozen JSON-safe descriptors in deterministic registration order. */
  get descriptors(): readonly ScientificReaderDescriptor[] {
    return this.#descriptors
  }

  #explicitReader(context: Readonly<ScientificOpenContext>): RegisteredReader | undefined {
    if (context.readerId === undefined) return undefined
    const matches = this.#readers.filter(
      ({ descriptor }) =>
        descriptor.id === context.readerId &&
        (context.readerVersion === undefined || descriptor.version === context.readerVersion),
    )
    if (matches.length === 0) {
      throw unsupportedFormat(
        `Scientific reader ${context.readerId}${context.readerVersion === undefined ? '' : `@${context.readerVersion}`} is not registered`,
      )
    }
    if (matches.length > 1) {
      throw invalidInput(
        `Scientific reader ${context.readerId} has multiple registered versions; select readerVersion`,
      )
    }
    return matches[0]
  }

  async #detectImplementation(context: Readonly<ScientificOpenContext>): Promise<{
    readonly registered: RegisteredReader
    readonly detection: ScientificReaderDetection
  }> {
    const normalized = normalizeContext(context)
    const explicit = this.#explicitReader(normalized)
    if (explicit !== undefined) {
      return Object.freeze({
        registered: explicit,
        detection: Object.freeze({
          reader: explicit.descriptor,
          confidence: 1,
          reason: 'Explicit reader selection',
          stats: Object.freeze({ readers: 0, reads: 0, bytes: 0, companionResolutions: 0 }),
        }),
      })
    }
    if (this.#readers.length === 0) throw unsupportedFormat('No scientific readers are registered')
    const limits = resolveScientificProbeLimits(normalized.probeLimits)
    const budget = new ScientificProbeBudget(limits)
    const probeContext = normalizeContext(normalized, budget)
    const results: {
      readonly registered: RegisteredReader
      readonly result: ScientificProbeResult
    }[] = []
    await withSourceSession(probeContext.primary.source, async () => {
      let candidates = this.#readers
      if (candidates.length > limits.maxReaders) {
        const required = candidates.filter(({ implementation }) => !implementation.matchesHeader)
        if (required.length <= limits.maxReaders) {
          const source = probeContext.primary.source
          const prefix = await readExactly(source, 0, Math.min(source.size, 512), probeContext)
          candidates = candidates.filter(
            ({ implementation }) => implementation.matchesHeader?.(prefix) !== false,
          )
        }
        if (candidates.length > limits.maxReaders) {
          throw limitExceeded(
            `Scientific detection requires ${candidates.length} reader probes; maxReaders is ${limits.maxReaders}`,
          )
        }
      }
      for (const registered of candidates) {
        throwIfAborted(probeContext.signal)
        budget.admitReader()
        const result = normalizeProbeResult(
          await registered.implementation.probe(probeContext),
          registered.descriptor,
        )
        results.push(Object.freeze({ registered, result }))
      }
    })
    let top = 0
    for (const { result } of results) top = Math.max(top, result.confidence)
    if (top === 0) throw unsupportedFormat('No registered scientific reader matched the resource')
    const matches = results.filter(({ result }) => result.confidence === top)
    if (matches.length !== 1) {
      const names = matches
        .map(({ registered }) => `${registered.descriptor.id}@${registered.descriptor.version}`)
        .join(', ')
      throw unsupportedFormat(
        `Scientific reader detection is ambiguous at confidence ${top}: ${names}`,
      )
    }
    const match = matches[0]
    if (match === undefined) throw unsupportedFormat('No registered scientific reader matched')
    return Object.freeze({
      registered: match.registered,
      detection: Object.freeze({
        reader: match.registered.descriptor,
        confidence: match.result.confidence,
        ...(match.result.reason === undefined ? {} : { reason: match.result.reason }),
        stats: budget.stats,
      }),
    })
  }

  async detect(context: Readonly<ScientificOpenContext>): Promise<ScientificReaderDetection> {
    const evidence = context.evidence?.child('scientific-reader-detection')
    evidence?.operation({ operationId: 'scientific-reader-detection', phase: 'start' })
    try {
      const detection = (await this.#detectImplementation(context)).detection
      evidence?.operation({
        operationId: 'scientific-reader-selection',
        phase: 'complete',
        detail: `${detection.reader.id}@${detection.reader.version}`,
      })
      evidence?.operation({ operationId: 'scientific-reader-detection', phase: 'complete' })
      return detection
    } catch (error) {
      if (context.signal?.aborted === true) {
        evidence?.cancellation('scientific-reader-detection')
        evidence?.operation({ operationId: 'scientific-reader-detection', phase: 'cancelled' })
      } else {
        evidence?.operation({
          operationId: 'scientific-reader-detection',
          phase: 'failed',
          failureCode: evidenceFailureCode(error),
        })
      }
      throw error
    }
  }

  async open(context: Readonly<ScientificOpenContext>): Promise<ScientificDocument> {
    const evidence = context.evidence?.child('scientific-document-open')
    evidence?.operation({ operationId: 'scientific-reader-detection', phase: 'start' })
    try {
      const selected = await this.#detectImplementation(context)
      evidence?.operation({
        operationId: 'scientific-reader-selection',
        phase: 'complete',
        detail: `${selected.registered.descriptor.id}@${selected.registered.descriptor.version}`,
      })
      evidence?.operation({ operationId: 'scientific-reader-detection', phase: 'complete' })
      const openContext = normalizeContext({
        ...context,
        readerId: selected.registered.descriptor.id,
        readerVersion: selected.registered.descriptor.version,
      })
      throwIfAborted(openContext.signal)
      evidence?.operation({ operationId: 'scientific-document-open', phase: 'start' })
      const document = await withSourceSession(openContext.primary.source, () =>
        selected.registered.implementation.open(openContext),
      )
      evidence?.operation({ operationId: 'scientific-document-open', phase: 'complete' })
      return evidence === undefined
        ? document
        : evidenceDocument(document, openContext.primary.source, evidence)
    } catch (error) {
      if (context.signal?.aborted === true) {
        evidence?.cancellation('scientific-document-open')
        evidence?.operation({ operationId: 'scientific-document-open', phase: 'cancelled' })
      } else {
        evidence?.operation({
          operationId: 'scientific-document-open',
          phase: 'failed',
          failureCode: evidenceFailureCode(error),
        })
      }
      throw error
    }
  }
}

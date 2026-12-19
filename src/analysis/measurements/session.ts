import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { ImageError, invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { createEvidenceSession, type EvidenceContext } from '../../evidence.ts'
import { recordValue, type ScientificDataset } from '../../scientific/dataset.ts'
import { createScientificLibrary } from '../../scientific/library.ts'
import type {
  ScientificCompanionResolver,
  ScientificDatasetIdentity,
  ScientificDocument,
} from '../../scientific/reader.ts'
import { packedSpectra } from '../../scientific/spectra-source.ts'
import { type ImageSource, withSourceSession } from '../../source.ts'
import { AnalysisNodeExecutionError } from '../executor.ts'
import type { AnalysisProjectV1 } from '../project.ts'
import { dryRunMeasurement, executeMeasurement } from './graph.ts'
import { inspectDocument } from './inspect.ts'
import type { MeasurementArrays, MeasurementInspection, MeasurementPlan } from './model.ts'
import {
  type MeasurementRequest,
  maxSubsetBytes,
  measurementJson,
  parseMeasurementRequest,
} from './request.ts'
import {
  identifyResources,
  type MeasurementLimits,
  type MeasurementReads,
  type MeasurementResource,
  ReadMeter,
  resolveMeasurementLimits,
  resourceBytes,
} from './source.ts'
import { prepareSpectralMeasurement } from './spectral.ts'

export interface MeasurementInput {
  readonly kind: 'wdf' | 'bcf' | 'envi' | 'sentinel2'
  readonly source: ImageSource
  /** Pass the ENVI .hdr name or SAFE product name, including any picker prefix. */
  readonly primaryName?: string
  /** Resolve ENVI binary data or the relative files in a SAFE product. */
  readonly companions?: ScientificCompanionResolver
}

export interface OpenMeasurementOptions extends AbortOptions {
  /** Individual budgets or the complete limits from a saved job. */
  readonly limits?: MeasurementLimits | MeasurementPlan['limits']
  readonly verbose?: boolean
}

export interface MeasurementRunOptions extends AbortOptions {
  /** Include only the contributing native samples in the result. */
  readonly embedSubset?: boolean
  /** Require the SHA-256 identities from a prior run before executing. */
  readonly expectedIdentity?: ScientificDatasetIdentity
}

export interface MeasurementResult extends MeasurementArrays {
  readonly job: MeasurementPlan
  readonly project: AnalysisProjectV1
  readonly observed: {
    readonly metadata: MeasurementReads
    readonly identityBefore: MeasurementReads
    readonly revalidation: MeasurementReads
    readonly execution: MeasurementReads
    readonly kernel: {
      readonly peakManagedBytes: number
      readonly liveLeases: number
      readonly droppedAllocations: number
    }
    readonly identityAfter: MeasurementReads
  }
}

export interface MeasurementSession {
  readonly inspection: MeasurementInspection
  plan(request: MeasurementRequest, options?: AbortOptions): Promise<MeasurementPlan>
  /** Rebind a serialized job. Recompute and check all selections against this source. */
  run(job: unknown, options?: MeasurementRunOptions): Promise<MeasurementResult>
  close(): Promise<void>
}

function signalOnly({ signal }: AbortOptions): AbortOptions {
  throwIfAborted(signal)
  return signal === undefined ? {} : { signal }
}

function spectralBinding(
  resources: readonly MeasurementResource[],
  meter: ReadMeter,
  inspection: MeasurementInspection,
  identity: ScientificDatasetIdentity | undefined,
  dataset: ScientificDataset | undefined,
  document?: ScientificDocument,
  scope: 'full' | 'preview' = 'full',
  companions?: ScientificCompanionResolver,
) {
  function prepare(request: MeasurementRequest, evidence?: EvidenceContext, usePlanes = false) {
    const operation = inspection.operations.find((o) => o.operation === request.operation)
    if (request.operation !== 'peak-ratio' || !operation?.available)
      throw unsupportedOperation(operation?.reason ?? 'Operation is unavailable')
    if (!identity || !dataset || request.datasetId !== identity.datasetId)
      throw invalidInput('Requested measurement dataset is unavailable')
    const map = usePlanes
      ? { descriptor: dataset.descriptor, readPlane: dataset.readPlane.bind(dataset) }
      : dataset
    return {
      prepared: prepareSpectralMeasurement(request, map, inspection, evidence, scope),
      identity,
      resources,
      companions,
    }
  }
  return {
    meter,
    inspection,
    dataset,
    prepare,
    close: async () => {
      await document?.close?.()
    },
  }
}

async function openSpectralInput(input: MeasurementInput, meter: ReadMeter, options: AbortOptions) {
  const { source, kind, primaryName, companions } = input
  if (kind === 'envi') {
    const { openEnviMeasurement } = await import('./envi.ts')
    return openEnviMeasurement(source, primaryName, companions, meter, options)
  }
  const reader =
    kind === 'wdf'
      ? (await import('../../scientific/readers/wdf.ts')).wdfReader
      : (await import('../../scientific/readers/bcf.ts')).bcfReader
  const document = await createScientificLibrary({ readers: [reader] }).open({
    primary: { id: 'primary', source: meter.measure(source) },
    readerId: reader.descriptor.id,
    ...options,
  })
  return { document, resources: [{ id: 'primary', source }], companions: undefined }
}

async function acquire(
  input: MeasurementInput,
  limits: Required<MeasurementLimits>,
  phase: 'planning' | 'execution' | 'preview',
  options: AbortOptions,
  verbose = false,
) {
  const scope = phase === 'preview' ? 'preview' : 'full'
  const { kind, source, companions, primaryName } = input
  if (kind === 'sentinel2') {
    const { acquireSentinel } = await import('./sentinel.ts')
    return acquireSentinel(source, companions, limits, options, verbose, primaryName, scope)
  }
  const meter = new ReadMeter(limits)
  const { document, resources, companions: pinned } = await openSpectralInput(input, meter, options)
  try {
    const inspection = inspectDocument(
      document,
      resourceBytes(resources),
      limits,
      meter.snapshot(),
      verbose,
    )
    const target = inspection.operations.find((o) => o.operation === 'peak-ratio')
    const summary = document.datasets.find((d) => d.id === target?.datasetId)
    // BCF keeps the entire packed member, images and pixel offsets. Planning
    // its planes needs only the descriptor. Do not retain that first copy
    // while loading the freshly validated one for execution.
    if (kind === 'bcf' && phase === 'planning') {
      await document.close?.()
      const metadata = summary && {
        descriptor: summary.descriptor,
        readPlane(): never {
          throw invalidInput('Cannot read pixels from BCF planning metadata')
        },
      }
      // Keep only the access method in the plan. A bound method from the
      // original dataset would retain the entire packed member.
      if (metadata)
        packedSpectra.set(metadata, { axisId: 'energy', readCounts: metadata.readPlane })
      return spectralBinding(resources, meter, inspection, summary?.identity, metadata)
    }
    const dataset = summary ? await document.openDataset(summary.id, options) : undefined
    return spectralBinding(
      resources,
      meter,
      inspection,
      summary?.identity,
      dataset,
      document,
      scope,
      pinned,
    )
  } catch (error) {
    await document.close?.()
    throw error
  }
}

// At most five resources, including the two SAFE metadata files. Keep a
// single file handle per resource across the many small JP2 index reads.
export function withResourceSessions<T>(
  resources: readonly { source: ImageSource }[],
  run: () => Promise<T>,
  index = 0,
): Promise<T> {
  const resource = resources[index]
  return resource
    ? withSourceSession(resource.source, () => withResourceSessions(resources, run, index + 1))
    : run()
}

export async function acquireMeasurement(
  input: MeasurementInput,
  options: OpenMeasurementOptions,
  phase: 'planning' | 'preview',
) {
  const { kind, source, primaryName, companions: resolver } = input
  if (kind !== 'wdf' && kind !== 'bcf' && kind !== 'envi' && kind !== 'sentinel2')
    throw unsupportedOperation('Unsupported measurement input')
  resourceBytes([{ id: 'primary', source }])
  const limits = resolveMeasurementLimits(options.limits)
  // A file session can yield before acquisition. Use the same primary for
  // metadata, both identity passes and execution if the caller reuses input.
  const primary = { kind, source, ...(primaryName === undefined ? {} : { primaryName }) }
  const selected = resolver ? { ...primary, companions: resolver } : primary
  const opening = signalOnly(options)
  const verbose = options.verbose === true
  const initial = await withSourceSession(source, () =>
    acquire(selected, limits, phase, opening, verbose),
  )
  return { primary, initial, limits }
}

/** Open a measured, explicitly selected reader. Only this step acquires planning metadata. */
export async function openMeasurement(
  input: MeasurementInput,
  options: OpenMeasurementOptions = {},
): Promise<MeasurementSession> {
  const { primary, initial, limits } = await acquireMeasurement(input, options, 'planning')
  const { kind } = primary
  let closed = false
  let busy = false
  function check() {
    if (closed) throw invalidInput('Measurement session is closed')
    if (busy) throw invalidInput('Measurement session is busy')
  }
  const session: MeasurementSession = {
    inspection: initial.inspection,
    async plan(value, options = {}) {
      check()
      const abort = signalOnly(options)
      const { prepared, identity } = initial.prepare(parseMeasurementRequest(value))
      return dryRunMeasurement(prepared, identity, abort)
    },
    async run(value, options = {}) {
      check()
      const abort = signalOnly(options)
      const raw = recordValue(value, 'Measurement job')
      if (raw.schemaVersion !== 1) throw invalidInput('Unsupported measurement job version')
      const request = parseMeasurementRequest(raw.request)
      const serialized = measurementJson(raw)
      const embed = options.embedSubset === true
      const expected = options.expectedIdentity
      const expectedJson = expected === undefined ? undefined : measurementJson(expected)
      // Replay an explicitly planned BCF plane traversal with its original
      // working set. Both passes must still reproduce the complete saved job.
      const usePlanes =
        kind === 'bcf' &&
        recordValue(raw.access, 'Measurement access').strategy === 'selected-planes'
      const binding = initial.prepare(request, undefined, usePlanes)
      const { resources, companions } = binding
      const job = await dryRunMeasurement(binding.prepared, binding.identity, abort)
      if (serialized !== measurementJson(job))
        throw invalidInput(
          'Measurement job differs from the source, recipe or active limits. Plan it again.',
        )
      if (embed && job.costs.selectedSampleBytes > maxSubsetBytes)
        throw limitExceeded('Numeric subset exceeds maxSubsetBytes')
      if (embed && !job.withSubset) throw limitExceeded('Numeric subset exceeds the active budget')
      check()
      busy = true
      try {
        return await withResourceSessions(resources, async () => {
          const before = await identifyResources(resources, limits, abort)
          const identity: ScientificDatasetIdentity = {
            kind: 'scientific-dataset',
            reader: job.reader,
            datasetId: request.datasetId,
            resources: before.identities,
          }
          if (expectedJson !== undefined && measurementJson(identity) !== expectedJson)
            throw invalidInput('Original source identity mismatch')
          // The caller may have changed the source since inspection. Do not run
          // from cached reader state outside the two content checks.
          const live = await acquire(
            companions ? { ...primary, companions } : primary,
            limits,
            'execution',
            abort,
          )
          try {
            const evidence = createEvidenceSession({ mode: 'summary' })
            const { prepared } = live.prepare(request, evidence.context, usePlanes)
            const current = await dryRunMeasurement(prepared, identity, abort)
            if (measurementJson(current) !== serialized)
              throw invalidInput('Measurement source changed after planning')
            live.meter.beginExecution(evidence.context)
            const { arrays, project } = await executeMeasurement(prepared, identity, embed, abort)
            const { execution, kernel } = live.meter.finishExecution(evidence)
            const after = await identifyResources(resources, limits, abort)
            if (measurementJson(before.identities) !== measurementJson(after.identities))
              throw invalidInput('Measurement source changed during execution')
            return Object.freeze({
              ...arrays,
              job,
              project,
              observed: Object.freeze({
                metadata: initial.inspection.observedMetadata,
                identityBefore: before.observed,
                revalidation: live.inspection.observedMetadata,
                execution,
                kernel,
                identityAfter: after.observed,
              }),
            })
          } finally {
            await live.close()
          }
        })
      } catch (error) {
        // Keep the caller's cancellation reason and the reader's structured error.
        throwIfAborted(abort.signal)
        if (error instanceof AnalysisNodeExecutionError && error.cause instanceof ImageError)
          throw error.cause
        throw error
      } finally {
        busy = false
      }
    },
    async close() {
      if (closed) return
      check()
      closed = true
      await initial.close()
    },
  }
  return Object.freeze(session)
}

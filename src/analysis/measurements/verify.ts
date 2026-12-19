import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { type MeasurementFiles, openMeasurementBundle } from './bundle.ts'
import { measurementBuild, measurementPolicy } from './graph.ts'
import type { MeasurementArrays, MeasurementDefinition } from './model.ts'
import type { MeasurementSummary } from './payload.ts'
import { type MeasurementProducer, requireEqual } from './replay.ts'
import type { MeasurementSession } from './session.ts'

export type MeasurementVerificationOptions = AbortOptions &
  (
    | { readonly mode: 'integrity' | 'subset' }
    | { readonly mode: 'original'; readonly source: MeasurementSession }
  )

export interface MeasurementDifference {
  readonly field: 'value' | 'mask' | 'sample'
  readonly product: string | null
  readonly channel: number | null
  readonly x: number
  readonly y: number
  readonly saved: number | string | null
  readonly recomputed: number | string | null
}

export interface MeasurementVerification {
  readonly schemaVersion: 1
  readonly mode: MeasurementVerificationOptions['mode']
  readonly verified: boolean
  /** Recorded metadata is validated for consistency, not authenticated. */
  readonly producer: MeasurementProducer
  readonly verifier: { readonly packageVersion: string; readonly buildFingerprint: string }
  /** Local replay capabilities. Only checks below describe work actually done. */
  readonly replay: {
    readonly subset: 'available' | 'missing-samples' | 'incompatible'
    readonly original: 'requires-source' | 'incompatible'
    readonly reason: string | null
  }
  readonly checks: {
    readonly integrity: true
    readonly originalContentMatched: boolean
    readonly subsetRecomputed: boolean
    readonly numericValuesAndMaskMatched: boolean | null
    readonly embeddedSamplesMatched: boolean | null
  }
  readonly firstDifference: MeasurementDifference | null
  readonly summary: MeasurementSummary
}

function sample(value: number | undefined) {
  if (value === undefined) return null
  return Number.isFinite(value) ? value : String(value)
}

function compare(
  definition: MeasurementDefinition,
  saved: MeasurementArrays,
  recomputed: MeasurementArrays,
) {
  const { roi } = definition.request
  const pixels = roi.width * roi.height
  const position = (p: number) => ({
    x: roi.x + (p % roi.width),
    y: roi.y + Math.floor(p / roi.width),
  })
  let output: MeasurementDifference | null = null
  if (
    saved.values.length !== recomputed.values.length ||
    saved.mask.length !== recomputed.mask.length
  )
    throw invalidInput('Replayed output has a different shape')
  for (let i = 0; i < saved.values.length; i++) {
    const validity = saved.mask[i]
    const differentMask = validity !== recomputed.mask[i]
    if (
      !differentMask &&
      (validity ? saved.values[i] === recomputed.values[i] : Number.isNaN(recomputed.values[i]))
    )
      continue
    output = {
      ...position(i % pixels),
      product: definition.selection.outputs[Math.floor(i / pixels)]?.name ?? null,
      channel: null,
      field: differentMask ? 'mask' : 'value',
      saved: sample(differentMask ? validity : saved.values[i]),
      recomputed: sample(differentMask ? recomputed.mask[i] : recomputed.values[i]),
    }
    break
  }
  let input: MeasurementDifference | null = null
  if (saved.samples && recomputed.samples) {
    const indices = definition.selection.selectedIndices
    if (saved.samples.length !== recomputed.samples.length)
      throw invalidInput('Replayed subset has a different shape')
    for (let i = 0; i < saved.samples.length; i++) {
      if (Object.is(saved.samples[i], recomputed.samples[i])) continue
      input = {
        ...position(Math.floor(i / indices.length)),
        field: 'sample',
        product: null,
        channel: indices[i % indices.length] ?? null,
        saved: sample(saved.samples[i]),
        recomputed: sample(recomputed.samples[i]),
      }
      break
    }
  }
  if (!input && saved.classes && recomputed.classes) {
    const q = definition.selection.kind === 'ndvi' ? definition.selection.quality : undefined
    if (!q || saved.classes.length !== recomputed.classes.length)
      throw invalidInput('Replayed classification grid differs')
    for (let i = 0; i < saved.classes.length; i++) {
      if (saved.classes[i] === recomputed.classes[i]) continue
      input = {
        x: q.roi.x + (i % q.roi.width),
        y: q.roi.y + Math.floor(i / q.roi.width),
        field: 'sample',
        product: q.id,
        channel: null,
        saved: sample(saved.classes[i]),
        recomputed: sample(recomputed.classes[i]),
      }
      break
    }
  }
  return { output, input }
}

/** A digest checks the bytes in this bundle. It does not attest to the producer
 * or establish the identity of a source that was not supplied. */
export async function verifyMeasurement(
  files: MeasurementFiles,
  options: MeasurementVerificationOptions,
): Promise<MeasurementVerification> {
  const request = { ...options }
  const { mode } = request
  if (mode !== 'integrity' && mode !== 'original' && mode !== 'subset')
    throw invalidInput('Unknown measurement verification mode')
  return verifyOpenedMeasurement(await openMeasurementBundle(files, request), request)
}

/** The CLI checks integrity before opening the original or trusting its saved budgets. */
export async function verifyOpenedMeasurement(
  saved: Awaited<ReturnType<typeof openMeasurementBundle>>,
  options: MeasurementVerificationOptions,
): Promise<MeasurementVerification> {
  const { mode, signal } = options
  const abort = signal ? { signal } : {}
  const { definition, arrays, summary, job, identity, project, replay, producer, replayIssue } =
    saved
  if (mode !== 'integrity' && replayIssue) throw unsupportedOperation(replayIssue)
  let computed: MeasurementArrays | undefined
  if (mode === 'subset') {
    if (!arrays.samples)
      throw unsupportedOperation(
        'No numeric subset was embedded. Supply the original source for replay.',
      )
    computed = replay(arrays, abort)
  } else if (mode === 'original') {
    if (!options.source) throw invalidInput('Original verification requires an open source')
    const result = await options.source.run(job, {
      ...abort,
      embedSubset: arrays.samples !== undefined,
      expectedIdentity: identity,
    })
    // The new execution must reproduce the complete invocation. Its producer
    // is this build. The saved project and its provider pin stay unchanged.
    requireEqual(
      result.project,
      { ...project, createdWith: measurementBuild, providerPolicy: measurementPolicy },
      'Replayed project differs from the recorded invocation',
    )
    requireEqual(result.job, job, 'Replayed job differs from the recorded choices')
    if (
      result.values.constructor !== arrays.values.constructor ||
      !(result.mask instanceof Uint8Array) ||
      result.samples?.constructor !== arrays.samples?.constructor ||
      Boolean(result.classes) !== Boolean(arrays.classes) ||
      (result.classes && !(result.classes instanceof Uint8Array))
    )
      throw invalidInput('Replayed arrays differ from the recorded types or subset')
    computed = result
  }
  throwIfAborted(signal)
  const comparison = computed ? compare(definition, arrays, computed) : undefined
  const firstDifference = comparison?.output ?? comparison?.input ?? null
  return {
    schemaVersion: 1,
    mode,
    verified: firstDifference === null,
    producer,
    verifier: measurementBuild,
    replay: {
      subset: replayIssue ? 'incompatible' : arrays.samples ? 'available' : 'missing-samples',
      original: replayIssue ? 'incompatible' : 'requires-source',
      reason: replayIssue,
    },
    firstDifference,
    summary,
    checks: {
      integrity: true,
      originalContentMatched: mode === 'original',
      subsetRecomputed: mode === 'subset',
      numericValuesAndMaskMatched: comparison ? comparison.output === null : null,
      embeddedSamplesMatched:
        mode === 'original' && arrays.samples ? comparison?.input === null : null,
    },
  }
}

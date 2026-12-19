import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { createEvidenceSession } from '../../evidence.ts'
import type { ScientificDataset } from '../../scientific/dataset.ts'
import { withSourceSession } from '../../source.ts'
import type { MeasurementInspection, MeasurementPlan } from './model.ts'
import { type MeasurementRequest, parseMeasurementRequest } from './request.ts'
import {
  acquireMeasurement,
  type MeasurementInput,
  type MeasurementResult,
  type OpenMeasurementOptions,
  withResourceSessions,
} from './session.ts'
import type { MeasurementReads } from './source.ts'

/** Display only. No recorded identity, graph, project or embedded samples. */
export interface MeasurementPreview {
  readonly schemaVersion: 1
  readonly status: 'unverified'
  readonly request: MeasurementRequest
  readonly selection: MeasurementPlan['selection']
  readonly output: MeasurementPlan['output']
  readonly access: MeasurementPlan['access']
  readonly estimatedExecutionBytes: number | null
  readonly estimatedExecutionReads: number | null
  readonly values: Float32Array | Float64Array
  readonly mask: Uint8Array
  readonly observed: Pick<MeasurementResult['observed'], 'metadata' | 'execution' | 'kernel'>
}

export interface MeasurementPointSpectrum {
  readonly status: 'unverified'
  readonly coordinates: Float64Array
  readonly values: Float64Array
  /** Null means zero-based channel indices. */
  readonly coordinateUnit: string | null
  readonly valueUnit: string | null
  readonly execution: MeasurementReads
}

export interface MeasurementPreviewSession {
  readonly inspection: MeasurementInspection
  preview(request: MeasurementRequest, options?: AbortOptions): Promise<MeasurementPreview>
  /** Read a single map spectrum, even when physical window selection is unavailable. */
  readSpectrum(x: number, y: number, options?: AbortOptions): Promise<MeasurementPointSpectrum>
  close(): Promise<void>
}

async function pointSpectrum(
  dataset: ScientificDataset,
  x: number,
  y: number,
  maxWorkingBytes: number,
  signal?: AbortSignal,
) {
  const { axes, sampleType, components } = dataset.descriptor
  const axis = axes.find((a) => a.id === 'shift' || a.id === 'energy')
  if (!dataset.readSeries || !axis || (sampleType !== 'float32' && sampleType !== 'uint32'))
    throw unsupportedOperation('Point spectra require a Raman or EDS map')
  // Both readers emit one canonical 32-bit series. Keep the output arrays
  // separate from its temporary buffer, just as for a measurement region.
  if (axis.length > 65_536 || axis.length * 4 > maxWorkingBytes)
    throw limitExceeded('Point spectrum exceeds the channel or working limit')
  const fixedIndices = [
    { axisId: 'x', index: x },
    { axisId: 'y', index: y },
  ]
  const values = new Float64Array(axis.length)
  const coordinates = new Float64Array(axis.length)
  const c = axis.coordinates
  const coordinateUnit = c.type === 'lookup' || c.type === 'linear' ? (axis.unit ?? null) : null
  if (coordinateUnit && c.type === 'lookup') coordinates.set(c.values)
  else if (coordinateUnit && c.type === 'linear') {
    for (let i = 0; i < axis.length; i++) coordinates[i] = c.origin + i * c.step
  } else {
    for (let i = 0; i < axis.length; i++) coordinates[i] = i
  }
  let next = 0
  const options = { axisId: axis.id, fixedIndices, ...(signal ? { signal } : {}) }
  for await (const block of dataset.readSeries(options)) {
    try {
      throwIfAborted(signal)
      const { data, length, format } = block
      if (
        block.start !== next ||
        length < 1 ||
        length > axis.length - next ||
        format.sampleType !== sampleType ||
        format.channels !== 1 ||
        data.byteLength !== 4 * length
      )
        throw invalidInput('Invalid point spectrum')
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
      if (sampleType === 'float32') {
        for (let i = 0; i < length; i++) values[next++] = view.getFloat32(4 * i)
      } else {
        for (let i = 0; i < length; i++) values[next++] = view.getUint32(4 * i)
      }
    } finally {
      block.release?.()
    }
  }
  if (next !== axis.length) throw invalidInput('Incomplete point spectrum')
  return { coordinates, values, coordinateUnit, valueUnit: components[0]?.unit ?? null }
}

/**
 * Open a stable acquisition once for interactive selections. The caller must
 * keep all resources unchanged and reopen on replacement. There is no hash,
 * metadata replay, version guarantee or promotion from a preview to a job.
 */
export async function openMeasurementPreview(
  input: MeasurementInput,
  options: OpenMeasurementOptions = {},
): Promise<MeasurementPreviewSession> {
  type Reader = Awaited<ReturnType<typeof acquireMeasurement>>
  let active: Reader | undefined = await acquireMeasurement(input, options, 'preview')
  const { inspection } = active.initial
  let busy = false
  function reader() {
    if (!active) throw invalidInput('Measurement preview is closed')
    if (busy) throw invalidInput('Measurement preview is busy')
    return active
  }
  const session: MeasurementPreviewSession = {
    inspection,
    async preview(value, { signal } = {}) {
      const { initial } = reader()
      throwIfAborted(signal)
      const request = parseMeasurementRequest(value)
      const evidence = createEvidenceSession({ mode: 'summary' })
      const { prepared, resources } = initial.prepare(request, evidence.context)
      const { selection, output, access, costs } = prepared.specification
      busy = true
      try {
        initial.meter.beginExecution(evidence.context)
        const { values, mask } = await withResourceSessions(resources, () =>
          prepared.execute(false, signal ? { signal } : {}),
        )
        throwIfAborted(signal)
        const { execution, kernel } = initial.meter.finishExecution(evidence)
        return {
          schemaVersion: 1,
          status: 'unverified',
          request,
          selection,
          output,
          access,
          estimatedExecutionBytes: costs.estimatedExecutionBytes,
          estimatedExecutionReads: costs.estimatedExecutionReads,
          values,
          mask,
          observed: { metadata: inspection.observedMetadata, execution, kernel },
        }
      } finally {
        busy = false
      }
    },
    async readSpectrum(x, y, { signal } = {}) {
      const { initial, primary, limits } = reader()
      throwIfAborted(signal)
      const dataset = 'dataset' in initial && initial.dataset
      if (!dataset) throw unsupportedOperation('Point spectra require a Raman or EDS map')
      busy = true
      try {
        initial.meter.beginExecution()
        const result = await withSourceSession(primary.source, () =>
          pointSpectrum(dataset, x, y, limits.maxWorkingBytes, signal),
        )
        throwIfAborted(signal)
        return { status: 'unverified', ...result, execution: initial.meter.snapshot() }
      } finally {
        busy = false
      }
    },
    async close() {
      if (!active) return
      const { initial } = reader()
      active = undefined
      await initial.close()
    },
  }
  return Object.freeze(session)
}

import { invalidInput } from '../../errors.ts'
import type { ScientificAxisDescriptor } from '../../scientific/dataset.ts'
import type { ScientificDatasetSummary, ScientificDocument } from '../../scientific/reader.ts'
import type { MeasurementAxis, MeasurementDataset, MeasurementInspection } from './model.ts'
import { measurementJson } from './request.ts'
import type { MeasurementLimits, MeasurementReads } from './source.ts'

function coordinates(
  axis: ScientificAxisDescriptor,
  verbose: boolean,
): MeasurementAxis['coordinates'] {
  const c = axis.coordinates
  if (c.type === 'labels') return Object.freeze({ type: c.type })
  if (c.type !== 'lookup') return c
  const first = c.values[0]
  const last = c.values.at(-1)
  if (first === undefined || last === undefined) throw invalidInput('Missing axis coordinates')
  let minimum = first
  let maximum = first
  for (const n of c.values) {
    minimum = Math.min(minimum, n)
    maximum = Math.max(maximum, n)
  }
  return Object.freeze({
    type: c.type,
    first,
    last,
    minimum,
    maximum,
    ...(verbose ? { head: Object.freeze(c.values.slice(0, 64)) } : {}),
  })
}

export function describeAxis(axis: ScientificAxisDescriptor, verbose = false): MeasurementAxis {
  return Object.freeze({
    id: axis.id,
    kind: axis.kind,
    length: axis.length,
    unit: axis.unit ?? null,
    calibration: axis.calibration ?? null,
    coordinates: coordinates(axis, verbose),
  })
}

function describeDataset(
  { id, descriptor }: ScientificDatasetSummary,
  verbose: boolean,
): MeasurementDataset {
  const rawReads: ('plane' | 'series')[] = []
  if (descriptor.capabilities.planeReads.kind !== 'none') rawReads.push('plane')
  if (descriptor.capabilities.seriesReads) rawReads.push('series')
  return Object.freeze({
    id,
    axes: Object.freeze(descriptor.axes.map((axis) => describeAxis(axis, verbose))),
    sampleType: descriptor.sampleType,
    sampleUnit: descriptor.components[0]?.unit ?? null,
    rawReads: Object.freeze(rawReads),
  })
}

export function inspectDocument(
  document: ScientificDocument,
  sourceBytes: number,
  limits: Required<MeasurementLimits>,
  observedMetadata: MeasurementReads,
  verbose: boolean,
): MeasurementInspection {
  const datasets = document.datasets.map((d) => describeDataset(d, verbose))
  const map = datasets.find(
    (d) =>
      d.id === 'image' &&
      d.rawReads.includes('plane') &&
      d.axes.some((a) => a.id === 'shift' && a.unit),
  )
  const available = Boolean(map)
  const inspection: MeasurementInspection = Object.freeze({
    schemaVersion: 1,
    reader: document.reader,
    datasets: Object.freeze(datasets),
    operations: Object.freeze([
      Object.freeze({
        operation: 'peak-ratio' as const,
        datasetId: 'image',
        available,
        reason: available
          ? null
          : 'A spatial ratio requires a calibrated Raman map. A trace only supports series reads.',
      }),
    ]),
    missingCompanions: Object.freeze([]),
    skipped: Object.freeze([]),
    observedMetadata,
    sourceBytes,
    limits,
    warnings: Object.freeze(['Opening a WDF map checks stage coordinates across the acquisition.']),
  })
  measurementJson(inspection)
  return inspection
}

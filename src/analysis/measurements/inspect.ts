import { invalidInput } from '../../errors.ts'
import { recordValue, type ScientificAxisDescriptor } from '../../scientific/dataset.ts'
import type { ScientificDatasetSummary, ScientificDocument } from '../../scientific/reader.ts'
import { bcfReaderDescriptor } from '../../scientific/readers/bcf-descriptor.ts'
import { enviReaderDescriptor } from '../../scientific/readers/envi-descriptor.ts'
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

function inspectBcf(document: ScientificDocument) {
  const map = document.datasets.find((d) => d.id === 'map/0')
  const warnings = [
    'Opening BCF loads whole members and scans the packed map to index its pixels. Running reopens it.',
  ]
  if (!map) {
    const info = document.metadata.bcf
    const skipped = info === undefined ? undefined : recordValue(info, 'BCF metadata').skippedMap
    const reason = typeof skipped === 'string' ? skipped : 'This BCF has no spatial EDS map.'
    return {
      warnings,
      reason,
      skipped: typeof skipped === 'string' ? [Object.freeze({ datasetId: 'map/0', reason })] : [],
    }
  }
  const { spatialCounts, summedCounts, spectrum } = recordValue(
    map.descriptor.metadata?.bcf,
    'BCF map counts',
  )
  if (
    typeof spatialCounts !== 'number' ||
    typeof summedCounts !== 'number' ||
    spectrum !== 'SpectrumData0'
  )
    throw invalidInput('Missing BCF count evidence')
  if (spatialCounts !== summedCounts)
    warnings.push(
      'The stored spectrum and spatial counts differ. Spatial measurements use only map events.',
    )
  const energy = map.descriptor.axes.find((a) => a.id === 'energy')
  const reason =
    energy?.coordinates.type === 'linear' && energy.unit === 'keV'
      ? null
      : 'Axis energy has no keV calibration. Read raw channel indices with readPlane() or readSeries().'
  return {
    bcfCounts: Object.freeze({ spectrum: 'SpectrumData0' as const, spatialCounts, summedCounts }),
    warnings,
    reason,
    skipped: [],
  }
}

export function validEnviMarker(type: 'int16' | 'uint16', value: number) {
  const minimum = type === 'int16' ? -32768 : 0
  return Number.isInteger(value) && value >= minimum && value < minimum + 65536
}

function enviRefusal(document: ScientificDocument) {
  const descriptor = document.datasets[0]?.descriptor
  const axis = descriptor?.axes.find((a) => a.id === 'channel')
  if (
    !descriptor ||
    axis?.kind !== 'spectral' ||
    axis.coordinates.type !== 'lookup' ||
    axis.unit !== 'nm'
  )
    return 'ENVI requires wavelengths with explicit nm units. Read raw indices with readPlane().'
  const fields = recordValue(document.metadata.fields, 'ENVI fields')
  if (
    document.metadata.fileType !== 'ENVI Standard' ||
    (fields['file compression'] ?? '0') !== '0' ||
    axis.length < 2
  )
    return 'ENVI measurements require an uncompressed ENVI Standard cube with at least two bands.'
  const { sampleType, noDataValue } = descriptor
  if (sampleType !== 'int16' && sampleType !== 'uint16')
    return 'ENVI measurements require int16 or uint16 samples. Use readPlane() for raw bands.'
  if (noDataValue !== undefined && !validEnviMarker(sampleType, noDataValue))
    return 'ENVI data ignore value is outside the native sample type.'
  return null
}

export function inspectDocument(
  document: ScientificDocument,
  sourceBytes: number,
  limits: Required<MeasurementLimits>,
  observedMetadata: MeasurementReads,
  verbose: boolean,
): MeasurementInspection {
  const datasets = document.datasets.map((d) => describeDataset(d, verbose))
  const bcf = document.reader.id === bcfReaderDescriptor.id ? inspectBcf(document) : undefined
  const envi = document.reader.id === enviReaderDescriptor.id
  const map = datasets.find((d) => d.id === 'image')
  const reason = envi
    ? enviRefusal(document)
    : bcf
      ? bcf.reason
      : map?.rawReads.includes('plane') && map.axes.some((a) => a.id === 'shift' && a.unit)
        ? null
        : map?.rawReads.includes('plane')
          ? 'The Raman map has no calibrated shift unit. Read counts by channel index.'
          : 'A spatial ratio requires a calibrated Raman map. A trace only supports series reads.'
  const inspection: MeasurementInspection = Object.freeze({
    schemaVersion: 1,
    reader: document.reader,
    datasets: Object.freeze(datasets),
    operations: Object.freeze([
      Object.freeze({
        operation: 'peak-ratio' as const,
        datasetId: envi ? 'raster' : bcf ? 'map/0' : 'image',
        available: reason === null,
        reason,
      }),
    ]),
    missingCompanions: Object.freeze([]),
    skipped: Object.freeze(bcf?.skipped ?? []),
    ...(bcf?.bcfCounts ? { bcfCounts: bcf.bcfCounts } : {}),
    observedMetadata,
    sourceBytes,
    limits,
    warnings: Object.freeze(
      envi
        ? [
            'ENVI windows use stored samples and the header wavelengths. No radiometric conversion is applied.',
          ]
        : (bcf?.warnings ?? ['Opening a WDF map checks stage coordinates across the acquisition.']),
    ),
  })
  measurementJson(inspection)
  return inspection
}

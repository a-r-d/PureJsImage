import type { AbortOptions } from '../../abort.ts'
import { invalidInput, limitExceeded } from '../../errors.ts'
import {
  arrayValue,
  finiteNumber,
  normalizeScientificDatasetDescriptor,
  onlyKeys,
  positiveInteger,
  recordValue,
} from '../../scientific/dataset.ts'
import { wdfReaderDescriptor } from '../../scientific/readers/wdf.ts'
import { resolveSpectralWindows } from '../../scientific/spectral-window-plan.ts'
import { reduceSelectedSpectra } from '../../scientific/spectral-windows.ts'
import { normalizeAnalysisProjectV1 } from '../project.ts'
import { createMeasurementProject, measurementGraph } from './graph.ts'
import { describeAxis } from './inspect.ts'
import type { MeasurementArrays, MeasurementDefinition } from './model.ts'
import { measurementShape } from './payload.ts'
import {
  maxChannels,
  measurementJson,
  type PeakRatioRequest,
  parseMeasurementRequest,
} from './request.ts'
import { spectralRequest } from './spectral.ts'

export function requireEqual(actual: unknown, expected: unknown, message: string) {
  if (measurementJson(actual) !== measurementJson(expected)) throw invalidInput(message)
}

function selectedChannels(selected: unknown, length: number) {
  const indices = arrayValue(selected, 'selectedIndices')
  if (!indices.length || indices.length > maxChannels)
    throw limitExceeded('Invalid measurement channel count')
  let previous = -1
  return indices.map((value) => {
    const n = finiteNumber(value, 'Selected index')
    if (!Number.isInteger(n) || n <= previous || n >= length)
      throw invalidInput('Invalid measurement channel order or extent')
    previous = n
    return n
  })
}

/** Check all saved memberships against the selected centers. The subset
 * cannot establish the calibration or presence of omitted source channels. */
function restoreSpectral(job: Record<string, unknown>, request: PeakRatioRequest) {
  const source = recordValue(job.selection, 'Measurement selection')
  const axis = recordValue(source.axis, 'Spectral axis')
  const length = positiveInteger(axis.length, 'Axis length')
  const reader = { id: wdfReaderDescriptor.id, version: wdfReaderDescriptor.version }
  requireEqual(job.reader, reader, 'Unknown measurement reader version')
  if (
    request.datasetId !== 'image' ||
    request.spectralAxis !== 'shift' ||
    request.unit !== 'cm⁻¹' ||
    length > 65536
  )
    throw invalidInput('Incompatible WDF measurement definition')
  const selectedIndices = selectedChannels(source.selectedIndices, length)
  const spatial = arrayValue(job.spatialAxes, 'Spatial axes')
  if (spatial.length !== 2) throw invalidInput('Expected two spatial axes')
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    sampleType: 'float32',
    components: [{ id: 'intensity', kind: 'intensity', unit: 'counts' }],
    axes: [
      ...spatial,
      {
        id: request.spectralAxis,
        kind: 'spectral',
        unit: request.unit,
        length: selectedIndices.length,
        coordinates: { type: 'lookup', values: source.centers },
        calibration: axis.calibration,
      },
    ],
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
    },
  })
  const [x, y, compact] = descriptor.axes
  if (
    !x ||
    !y ||
    !compact ||
    x.id !== 'x' ||
    y.id !== 'y' ||
    x.kind !== 'space' ||
    y.kind !== 'space' ||
    x.coordinates.type !== 'linear' ||
    y.coordinates.type !== 'linear'
  )
    throw invalidInput('Invalid measurement spatial grid')
  const plan = resolveSpectralWindows(descriptor, spectralRequest(request, 16 * 1024 * 1024))
  if (plan.selectedIndices.length !== selectedIndices.length)
    throw invalidInput('Subset contains unrequested samples')
  const c = recordValue(axis.coordinates, 'Lookup coordinates')
  const coordinates = {
    type: 'lookup' as const,
    first: finiteNumber(c.first, 'first'),
    last: finiteNumber(c.last, 'last'),
    minimum: finiteNumber(c.minimum, 'minimum'),
    maximum: finiteNumber(c.maximum, 'maximum'),
  }
  const inRange = (v: number) => v >= coordinates.minimum && v <= coordinates.maximum
  if (
    !inRange(coordinates.first) ||
    !inRange(coordinates.last) ||
    !plan.centers.every(inRange) ||
    (selectedIndices[0] === 0 && coordinates.first !== plan.centers[0]) ||
    (selectedIndices.at(-1) === length - 1 && coordinates.last !== plan.centers.at(-1))
  )
    throw invalidInput('Subset center outside axis extent')
  const outputs = plan.outputs.map((output) => {
    if (output.kind !== 'window') return output
    return {
      ...output,
      indices: output.indices.map((index) => {
        const original = selectedIndices[index]
        if (original === undefined) throw invalidInput('Unknown subset index')
        return original
      }),
    }
  })
  const definition: MeasurementDefinition = {
    reader,
    request,
    spatialAxes: [x, y],
    selection: {
      kind: 'spectral',
      axis: { ...describeAxis(compact), length, coordinates },
      selectedIndices,
      centers: plan.centers,
      sampleType: 'float32',
      sampleUnit: plan.sampleUnit,
      missingSamples: [],
      inclusion: plan.inclusion,
      invalid: plan.invalid,
      outputs,
    },
  }
  function replay(samples: NonNullable<MeasurementArrays['samples']>, options: AbortOptions) {
    return reduceSelectedSpectra(
      plan,
      samples,
      { sample: Number.NaN, spatial: Number.NaN },
      options.signal,
    )
  }
  return { definition, replay }
}

export async function restoreMeasurement(rawJob: unknown, rawProject: unknown) {
  const job = recordValue(rawJob, 'Measurement job')
  onlyKeys(
    job,
    [
      'schemaVersion',
      'request',
      'reader',
      'selection',
      'spatialAxes',
      'graphHash',
      'roiHash',
      'output',
      'access',
      'withSubset',
      'costs',
      'limits',
      'warnings',
    ],
    'Measurement job',
  )
  if (job.schemaVersion !== 1) throw invalidInput('Unsupported measurement job version')
  const request = parseMeasurementRequest(job.request)
  requireEqual(job.request, request, 'Noncanonical measurement request')
  const { definition, replay } = restoreSpectral(job, request)
  requireEqual(job.spatialAxes, definition.spatialAxes, 'Measurement spatial grid changed')
  requireEqual(
    job.selection,
    definition.selection,
    'Measurement calibration or selected channels changed',
  )
  requireEqual(
    job.output,
    {
      axes: ['product', 'y', 'x'],
      shape: measurementShape(definition),
      sampleType: 'float64',
      mask: 'uint8',
      absoluteTolerance: 0,
      relativeTolerance: 0,
    },
    'Measurement output type, shape or tolerance changed',
  )
  const recipe = await measurementGraph(definition)
  const project = await normalizeAnalysisProjectV1(rawProject, recipe.context)
  const identity = project.sourceReferences[0]?.identity
  if (
    identity?.kind !== 'scientific-dataset' ||
    identity.datasetId !== request.datasetId ||
    identity.resources.length !== 1 ||
    identity.resources[0]?.id !== 'primary' ||
    identity.resources[0]?.identity.kind !== 'content'
  )
    throw invalidInput('Measurement requires a content-addressed source')
  requireEqual(identity.reader, definition.reader, 'Measurement reader differs from project')
  requireEqual(
    rawProject,
    await createMeasurementProject(recipe, identity),
    'Analysis project differs from measurement',
  )
  if (job.graphHash !== project.hashes.graph || job.roiHash !== recipe.roiIdentity.sha256)
    throw invalidInput('Measurement graph or ROI hash differs')
  return { definition, project, identity, replay }
}

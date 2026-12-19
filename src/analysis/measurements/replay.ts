import type { AbortOptions } from '../../abort.ts'
import { ImageError, invalidInput, limitExceeded } from '../../errors.ts'
import { defaultImageLimits } from '../../limits.ts'
import {
  arrayValue,
  finiteNumber,
  normalizeScientificDatasetDescriptor,
  positiveInteger,
  recordValue,
} from '../../scientific/dataset.ts'
import { bcfReaderDescriptor } from '../../scientific/readers/bcf-descriptor.ts'
import { enviReaderDescriptor } from '../../scientific/readers/envi-descriptor.ts'
import { wdfReaderDescriptor } from '../../scientific/readers/wdf-descriptor.ts'
import { resolveSpectralWindows } from '../../scientific/spectral-window-plan.ts'
import { reduceSelectedSpectra } from '../../scientific/spectral-windows.ts'
import { type AnalysisProjectV1, validateAnalysisProjectV1 } from '../project.ts'
import { createMeasurementProject, measurementGraph, measurementImplementation } from './graph.ts'
import { describeAxis, validEnviMarker } from './inspect.ts'
import type { MeasurementArrays, MeasurementDefinition } from './model.ts'
import { restoreNdvi } from './ndvi.ts'
import { measurementShape } from './payload.ts'
import {
  maxChannels,
  measurementJson,
  measurementKeys,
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

// A WDF or ENVI subset cannot establish the presence or calibration of omitted
// channels. Check its compact lookup against the recorded axis extent.
function lookupExtent(
  raw: unknown,
  length: number,
  selectedIndices: readonly number[],
  centers: readonly number[],
) {
  const c = recordValue(raw, 'Lookup coordinates')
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
    !centers.every(inRange) ||
    (selectedIndices[0] === 0 && coordinates.first !== centers[0]) ||
    (selectedIndices.at(-1) === length - 1 && coordinates.last !== centers.at(-1))
  )
    throw invalidInput('Subset center outside axis extent')
  return coordinates
}

// The general descriptor and project validators can include user-provided
// field names and identifiers in errors. Keep those inside the input boundary.
function measurementDescriptor(value: unknown) {
  try {
    return normalizeScientificDatasetDescriptor(value)
  } catch (error) {
    if (error instanceof ImageError && error.code === 'INVALID_INPUT')
      throw invalidInput('Invalid measurement axes or calibration')
    throw error
  }
}

function enviSamples(selection: Record<string, unknown>) {
  const { sampleType } = selection
  if (sampleType !== 'int16' && sampleType !== 'uint16')
    throw invalidInput('Invalid ENVI sample type')
  const markers = arrayValue(selection.missingSamples, 'ENVI data ignore values')
  const missingSamples: number[] = []
  if (markers.length) {
    const marker = finiteNumber(markers[0], 'ENVI data ignore value')
    if (markers.length !== 1 || !validEnviMarker(sampleType, marker))
      throw invalidInput('Invalid ENVI data ignore value')
    missingSamples.push(marker)
  }
  return { sampleType, missingSamples } as const
}

function restoreSpectral(job: Record<string, unknown>, request: PeakRatioRequest) {
  const source = recordValue(job.selection, 'Measurement selection')
  const axis = recordValue(source.axis, 'Spectral axis')
  const length = positiveInteger(axis.length, 'Axis length')
  const readerId = recordValue(job.reader, 'Measurement reader').id
  const bcf = readerId === bcfReaderDescriptor.id
  const envi = readerId === enviReaderDescriptor.id
  const { id, version } = bcf
    ? bcfReaderDescriptor
    : envi
      ? enviReaderDescriptor
      : wdfReaderDescriptor
  const reader = { id, version }
  requireEqual(job.reader, reader, 'Unknown measurement reader version')
  const enviData = envi ? enviSamples(source) : undefined
  const sampleType = enviData?.sampleType ?? (bcf ? 'uint32' : 'float32')
  const missingSamples = enviData?.missingSamples ?? []
  if (envi) {
    if (
      request.datasetId !== 'raster' ||
      request.spectralAxis !== 'channel' ||
      request.unit !== 'nm' ||
      length < 2 ||
      length > defaultImageLimits.maxFrames
    )
      throw invalidInput('Incompatible ENVI measurement definition')
    requireEqual(
      axis.calibration,
      {
        kind: 'sidecar',
        resourceId: 'header',
        locator: 'wavelength, wavelength units',
      },
      'Missing ENVI wavelength calibration evidence',
    )
  } else if (bcf) {
    if (
      request.datasetId !== 'map/0' ||
      request.spectralAxis !== 'energy' ||
      request.unit !== 'keV' ||
      length > 4096
    )
      throw invalidInput('Incompatible BCF measurement definition')
    requireEqual(
      axis.calibration,
      {
        kind: 'embedded',
        resourceId: 'primary',
        locator: 'SpectrumData0/TRTSpectrumHeader/CalibAbs,CalibLin',
      },
      'Missing BCF calibration evidence',
    )
  } else if (
    request.datasetId !== 'image' ||
    request.spectralAxis !== 'shift' ||
    request.unit !== 'cm⁻¹' ||
    length > 65536
  )
    throw invalidInput('Incompatible WDF measurement definition')
  const selectedIndices = selectedChannels(source.selectedIndices, length)
  const spatial = arrayValue(job.spatialAxes, 'Spatial axes')
  if (spatial.length !== 2) throw invalidInput('Expected two spatial axes')
  const descriptor = measurementDescriptor({
    schemaVersion: 1,
    sampleType,
    components: envi
      ? [{ id: 'value', kind: 'scalar' }]
      : [{ id: 'intensity', kind: 'intensity', unit: 'counts' }],
    axes: [
      ...spatial,
      {
        id: request.spectralAxis,
        kind: 'spectral',
        unit: request.unit,
        length: bcf ? length : selectedIndices.length,
        coordinates: bcf ? axis.coordinates : { type: 'lookup', values: source.centers },
        calibration: axis.calibration,
      },
    ],
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
    },
  })
  const [x, y, spectral] = descriptor.axes
  const supportedGrid = (type: string) =>
    type === 'index' ? bcf || envi : type === 'linear' && !envi
  if (
    !x ||
    !y ||
    !spectral ||
    x.id !== 'x' ||
    y.id !== 'y' ||
    x.kind !== 'space' ||
    y.kind !== 'space' ||
    !supportedGrid(x.coordinates.type) ||
    !supportedGrid(y.coordinates.type)
  )
    throw invalidInput('Invalid measurement spatial grid')
  if (bcf && (spectral.coordinates.type !== 'linear' || spectral.coordinates.step <= 0))
    throw invalidInput('Invalid BCF energy calibration')
  const plan = resolveSpectralWindows(descriptor, spectralRequest(request, 16 * 1024 * 1024))
  // Linear calibration is sufficient to rederive the entire membership.
  if (bcf)
    requireEqual(selectedIndices, plan.selectedIndices, 'BCF subset differs from energy windows')
  else if (plan.selectedIndices.length !== selectedIndices.length)
    throw invalidInput('Subset contains unrequested samples')
  const coordinates = bcf
    ? describeAxis(spectral).coordinates
    : lookupExtent(axis.coordinates, length, selectedIndices, plan.centers)
  const outputs = bcf
    ? plan.outputs
    : plan.outputs.map((output) => {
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
      axis: { ...describeAxis(spectral), length, coordinates },
      selectedIndices,
      centers: plan.centers,
      sampleType,
      sampleUnit: plan.sampleUnit,
      missingSamples,
      inclusion: plan.inclusion,
      invalid: plan.invalid,
      outputs,
    },
  }
  function replay({ samples }: MeasurementArrays, options: AbortOptions) {
    if (!samples) throw invalidInput('Missing spectral subset')
    return reduceSelectedSpectra(
      plan,
      samples,
      { sample: missingSamples[0] ?? Number.NaN, spatial: Number.NaN },
      options.signal,
    )
  }
  return { definition, replay }
}

export type MeasurementProducer = AnalysisProjectV1['createdWith'] & {
  readonly providerId: string
  readonly providerVersion: number
  readonly implementationVersion: string
}

// Keep untrusted paths, URLs and control characters out of verification results.
function identifier(value: unknown) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9.+:_-]{0,127}$/u.test(value))
    throw invalidInput('Invalid measurement producer identifier')
  return value
}

// The package label and build describe the producer. Executability depends on
// the operation contract, the implementation and the project's provider pin.
function recordedImplementation(raw: unknown, project: AnalysisProjectV1) {
  const policy = project.providerPolicy
  if (policy?.mode !== 'pinned') throw invalidInput('Measurement requires a pinned provider')
  if (policy.buildFingerprint !== undefined) identifier(policy.buildFingerprint)
  const entry = recordValue(raw, 'Measurement implementation')
  const producer: MeasurementProducer = Object.freeze({
    packageVersion: identifier(project.createdWith.packageVersion),
    buildFingerprint: identifier(project.createdWith.buildFingerprint),
    providerId: identifier(policy.providerId),
    providerVersion: policy.providerVersion,
    implementationVersion: identifier(entry.implementationVersion),
  })
  requireEqual(raw, producer, 'Measurement producer differs from the project or provider pin')
  let replayIssue: string | null = null
  if (
    producer.providerId !== measurementImplementation.providerId ||
    producer.providerVersion !== measurementImplementation.providerVersion
  )
    replayIssue = 'The pinned measurement provider or version is unavailable'
  else if (
    policy.buildFingerprint !== undefined &&
    policy.buildFingerprint !== measurementImplementation.buildFingerprint
  )
    replayIssue = 'The pinned measurement provider build is unavailable'
  else if (producer.implementationVersion !== measurementImplementation.implementationVersion)
    replayIssue = 'Unsupported measurement implementation version for replay'
  return { producer, policy, replayIssue }
}

export async function restoreMeasurement(
  rawJob: unknown,
  rawProject: unknown,
  implementation: unknown,
) {
  const job = recordValue(rawJob, 'Measurement job')
  measurementKeys(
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
    'measurement job',
  )
  if (job.schemaVersion !== 1) throw invalidInput('Unsupported measurement job version')
  const request = parseMeasurementRequest(job.request)
  requireEqual(job.request, request, 'Noncanonical measurement request')
  const { definition, replay } =
    request.operation === 'ndvi' ? restoreNdvi(job, request) : restoreSpectral(job, request)
  requireEqual(job.reader, definition.reader, 'Unknown measurement reader version')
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
      sampleType: definition.selection.kind === 'ndvi' ? 'float32' : 'float64',
      mask: 'uint8',
      absoluteTolerance: 0,
      relativeTolerance: 0,
    },
    'Measurement output type, shape or tolerance changed',
  )
  const recipe = await measurementGraph(definition)
  const document = recordValue(rawProject, 'Measurement project')
  if (document.schemaVersion !== 1) throw invalidInput('Unsupported measurement project version')
  const graph = recordValue(document.graph, 'Measurement graph')
  if (graph.schemaVersion !== 1) throw invalidInput('Unsupported measurement graph version')
  const nodes = arrayValue(graph.nodes, 'Measurement nodes')
  const node = recordValue(nodes[0], 'Measurement node')
  requireEqual(
    node.operation,
    recipe.graph.nodes[0]?.operation,
    'Unsupported measurement operation or version',
  )
  const { project } = await validateAnalysisProjectV1(rawProject, recipe.context)
  if (!project)
    throw invalidInput('Invalid measurement project. Check bindings, recipe and hashes.')
  const { producer, policy, replayIssue } = recordedImplementation(implementation, project)
  const identity = project.sourceReferences[0]?.identity
  const expected =
    request.operation === 'ndvi'
      ? ['B04', 'B08', ...(request.maskClouds ? ['SCL_20m'] : []), 'primary', 'tile']
      : definition.reader.id === enviReaderDescriptor.id
        ? ['data', 'header']
        : ['primary']
  if (
    identity?.kind !== 'scientific-dataset' ||
    identity.datasetId !== request.datasetId ||
    identity.resources.length !== expected.length ||
    identity.resources.some((r, i) => r.id !== expected[i] || r.identity.kind !== 'content')
  )
    throw invalidInput('Measurement requires a content-addressed source')
  requireEqual(identity.reader, definition.reader, 'Measurement reader differs from project')
  requireEqual(
    rawProject,
    await createMeasurementProject(recipe, identity, {
      createdWith: project.createdWith,
      providerPolicy: policy,
    }),
    'Analysis project differs from measurement',
  )
  if (job.graphHash !== project.hashes.graph || job.roiHash !== recipe.roiIdentity.sha256)
    throw invalidInput('Measurement graph or ROI hash differs')
  return { definition, project, identity, replay, producer, replayIssue }
}

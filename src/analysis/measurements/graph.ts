import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput } from '../../errors.ts'
import { normalizeOperationJsonObject } from '../../operations/descriptor.ts'
import { createOperationProvider } from '../../operations/provider.ts'
import {
  createOperationDefinition,
  createOperationRegistry,
  createValueTypeDefinition,
  createValueTypeRegistry,
} from '../../operations/registry.ts'
import { normalizeScientificDatasetDescriptor } from '../../scientific/dataset.ts'
import type { ScientificDatasetIdentity } from '../../scientific/reader.ts'
import { scientificDatasetValueTypeId } from '../builtin-dataset-operations.ts'
import { scientificDatasetValueTypeDefinition } from '../builtins.ts'
import { hashCanonicalJson } from '../canonical-json.ts'
import { createAnalysisController } from '../controller.ts'
import type { AnalysisGraph } from '../graph.ts'
import {
  type AnalysisProjectV1,
  computeAnalysisProjectHashes,
  normalizeAnalysisProjectV1,
} from '../project.ts'
import {
  canonicalNormalizedRoiSemanticsJson,
  createRoiValueTypeDefinitions,
  normalizeRoi,
  roiValueTypeId,
} from '../roi.ts'
import { measurementBuild } from './build-id.generated.ts'
import type {
  MeasurementArrays,
  MeasurementDefinition,
  MeasurementPlan,
  PreparedMeasurement,
} from './model.ts'
import { type MeasurementRequest, measurementJson } from './request.ts'

export { measurementBuild }
export const measurementPolicy = Object.freeze({
  mode: 'pinned' as const,
  providerId: 'purejsimage.measurements.reference',
  providerVersion: 1,
})
export const measurementImplementation = Object.freeze({
  ...measurementBuild,
  providerId: measurementPolicy.providerId,
  providerVersion: measurementPolicy.providerVersion,
  implementationVersion: '1.0.0',
})
const sourceType = { id: scientificDatasetValueTypeId, version: 1 }
const roiType = { id: roiValueTypeId, version: 1 }
const resultType = { id: 'purejsimage.measurements.planes', version: 1 }
const outputType = createValueTypeDefinition({
  descriptor: {
    ...resultType,
    title: 'Numeric planes and validity mask',
    capabilities: { schemaVersion: 1, payloadJsonSafe: false },
    builtIn: true,
  },
})
const number = { type: 'number', finiteOnly: true }
const bounds = {
  type: 'object',
  properties: { from: number, to: number },
  required: ['from', 'to'],
  closed: true,
}
const text = { type: 'string', minLength: 1, maxLength: 128 }
const spectralParameters = {
  datasetId: text,
  spectralAxis: text,
  unit: text,
  peakA: bounds,
  backgroundA: bounds,
  peakB: bounds,
  backgroundB: bounds,
  selectionHash: text,
}
function defineOperation(
  operation: MeasurementRequest['operation'],
  title: string,
  parameters: Record<string, unknown>,
) {
  return createOperationDefinition({
    descriptor: {
      id: `purejsimage.measurements.${operation}`,
      version: 1,
      title,
      category: 'scientific-analysis',
      tags: ['scientific', 'roi'],
      inputs: [
        { name: 'dataset', valueType: sourceType },
        { name: 'roi', valueType: roiType },
      ],
      outputs: [{ name: 'planes', valueType: resultType }],
      parameters: {
        type: 'object',
        properties: parameters,
        required: Object.keys(parameters),
        closed: true,
      },
      execution: 'reduction',
      reproducibility: { class: 'bit-exact' },
      builtIn: true,
    },
  })
}
const ratio = defineOperation('peak-ratio', 'Background-corrected peak ratio', spectralParameters)
const ndvi = defineOperation('ndvi', 'Normalized difference vegetation index', {
  datasetId: text,
  maskClouds: { type: 'boolean' },
  selectionHash: text,
})
const operations = createOperationRegistry([ratio, ndvi])

/** The ROI lives on the output grid. A spectral window is not a fixed channel. */
export async function measurementGraph({
  reader,
  spatialAxes,
  selection,
  request,
}: MeasurementDefinition) {
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: spatialAxes,
    sampleType: selection.kind === 'spectral' ? 'float64' : 'float32',
    components: [{ id: 'result', kind: 'scalar' }],
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
    },
  })
  const roi = normalizeRoi(
    {
      schemaVersion: 1,
      id: 'selection',
      axisIds: ['x', 'y'],
      fixedIndices: [],
      coordinateSpace: 'pixel',
      geometry: { kind: 'rectangle', ...request.roi },
    },
    descriptor,
  )
  const domain = 'purejsimage.roi-semantics.v1'
  const roiIdentity = Object.freeze({
    kind: 'semantic-json' as const,
    domain,
    sha256: await hashCanonicalJson(domain, canonicalNormalizedRoiSemanticsJson(roi)),
  })
  const selectionHash = await hashCanonicalJson('purejsimage.measurements.selection.v1', {
    reader,
    spatialAxes,
    selection,
  })
  const operation = request.operation === 'ndvi' ? ndvi : ratio
  const { schemaVersion: _schema, operation: _name, roi: _region, ...parameters } = request
  const nodeParameters = normalizeOperationJsonObject({ ...parameters, selectionHash })
  const graph: AnalysisGraph = {
    schemaVersion: 1,
    inputs: [
      { name: 'source', valueType: sourceType },
      { name: 'selection', valueType: roiType },
    ],
    nodes: [
      {
        id: 'measure',
        operation: { id: operation.descriptor.id, version: 1 },
        inputs: [
          { port: 'dataset', source: { kind: 'input', input: 'source' } },
          { port: 'roi', source: { kind: 'input', input: 'selection' } },
        ],
        parameters: nodeParameters,
      },
    ],
    outputs: [{ name: 'planes', source: { kind: 'node', nodeId: 'measure', output: 'planes' } }],
  }
  const valueTypes = createValueTypeRegistry([
    scientificDatasetValueTypeDefinition,
    ...createRoiValueTypeDefinitions(descriptor),
    outputType,
  ])
  return {
    graph,
    roi,
    roiIdentity,
    nodeParameters,
    operation,
    context: { operations, valueTypes, roi: { descriptor } },
  }
}

type Recipe = Awaited<ReturnType<typeof measurementGraph>>

export async function createMeasurementProject(
  recipe: Recipe,
  identity: ScientificDatasetIdentity,
  provenance: {
    readonly createdWith: AnalysisProjectV1['createdWith']
    readonly providerPolicy: Extract<AnalysisProjectV1['providerPolicy'], { mode: 'pinned' }>
  } = { createdWith: measurementBuild, providerPolicy: measurementPolicy },
): Promise<AnalysisProjectV1> {
  const { graph, roi, roiIdentity, context } = recipe
  const content: Omit<AnalysisProjectV1, 'hashes'> = {
    schemaVersion: 1,
    graph,
    roiSet: { schemaVersion: 1, rois: [roi] },
    bindings: [
      {
        input: 'source',
        valueType: sourceType,
        identity,
        value: { kind: 'source', sourceReference: 'acquisition' },
      },
      {
        input: 'selection',
        valueType: roiType,
        identity: roiIdentity,
        value: { kind: 'roi', roiId: roi.id },
      },
    ],
    sourceReferences: [{ id: 'acquisition', identity }],
    providerPolicy: provenance.providerPolicy,
    createdWith: provenance.createdWith,
  }
  return normalizeAnalysisProjectV1(
    { ...content, hashes: await computeAnalysisProjectHashes(content) },
    context,
  )
}

function controllerFor(prepared: PreparedMeasurement, recipe: Recipe, embedSubset: boolean) {
  const {
    specification: { access, costs, withSubset },
    dataset,
  } = prepared
  const estimate = embedSubset && withSubset ? withSubset : { ...access, ...costs }
  const provider = createOperationProvider({
    descriptor: {
      id: measurementPolicy.providerId,
      version: measurementPolicy.providerVersion,
      kind: 'reference',
      buildFingerprint: measurementBuild.buildFingerprint,
    },
    prepare: async () => [
      {
        descriptor: {
          operationId: recipe.operation.descriptor.id,
          operationVersion: 1,
          implementationVersion: measurementImplementation.implementationVersion,
          bitExactConformance: true,
        },
        supportsPlan({ parameters, inputCharacteristics }) {
          return (
            inputCharacteristics.length === 2 &&
            measurementJson(parameters) === measurementJson(recipe.nodeParameters)
          )
        },
        estimatePlan: () => ({
          setupMilliseconds: 0,
          transferMilliseconds: 0,
          computeMilliseconds: 0,
          readbackMilliseconds: 0,
          confidence: 0,
          retainedBytes: 0,
          peakWorkingBytes: estimate.maxKernelBytes,
          transferBytes: estimate.estimatedExecutionBytes ?? 0,
          outputBytes: costs.outputBytesWithMask + (embedSubset ? costs.selectedSampleBytes : 0),
        }),
        validateExecution({ inputs }) {
          if (inputs[0] !== dataset || measurementJson(inputs[1]) !== measurementJson(recipe.roi))
            throw invalidInput('Measurement bindings changed after planning')
        },
        async execute({ signal }) {
          const value = await prepared.execute(embedSubset, { signal })
          return [{ value, release() {} }]
        },
      },
    ],
  })
  return createAnalysisController({
    ...recipe.context,
    providers: [provider],
    library: {
      version: measurementBuild.packageVersion,
      buildFingerprint: measurementBuild.buildFingerprint,
    },
  })
}

function graphOptions(
  prepared: PreparedMeasurement,
  recipe: Recipe,
  identity: ScientificDatasetIdentity,
  options: AbortOptions,
) {
  return {
    policy: measurementPolicy,
    bindings: {
      source: {
        value: prepared.dataset,
        identity,
        characteristics: normalizeOperationJsonObject({
          axes: prepared.dataset.descriptor.axes.map(({ id, length }) => ({ id, length })),
          sampleType: prepared.dataset.descriptor.sampleType,
        }),
      },
      selection: { value: recipe.roi, identity: recipe.roiIdentity },
    },
    ...options,
  }
}

export async function dryRunMeasurement(
  prepared: PreparedMeasurement,
  identity: ScientificDatasetIdentity,
  options: AbortOptions,
): Promise<MeasurementPlan> {
  const recipe = await measurementGraph(prepared.specification)
  throwIfAborted(options.signal)
  const controller = controllerFor(prepared, recipe, false)
  const result = await controller.dryRun(
    recipe.graph,
    graphOptions(prepared, recipe, identity, options),
  )
  // A dry run can report cancellation as a validation issue.
  throwIfAborted(options.signal)
  if (!result.valid || !result.plan)
    throw invalidInput(result.issues[0]?.message ?? 'Measurement graph validation failed')
  const job: MeasurementPlan = {
    schemaVersion: 1,
    ...prepared.specification,
    graphHash: result.plan.graphHash,
    roiHash: recipe.roiIdentity.sha256,
  }
  measurementJson(job)
  return job
}

function outputArrays(value: unknown): value is MeasurementArrays {
  return (
    value !== null &&
    typeof value === 'object' &&
    'values' in value &&
    (value.values instanceof Float64Array || value.values instanceof Float32Array) &&
    'mask' in value &&
    value.mask instanceof Uint8Array &&
    (!('samples' in value) ||
      value.samples instanceof Float32Array ||
      value.samples instanceof Uint32Array ||
      value.samples instanceof Uint16Array) &&
    (!('classes' in value) || value.classes instanceof Uint8Array)
  )
}

export async function executeMeasurement(
  prepared: PreparedMeasurement,
  identity: ScientificDatasetIdentity,
  embedSubset: boolean,
  options: AbortOptions,
) {
  const recipe = await measurementGraph(prepared.specification)
  const project = await createMeasurementProject(recipe, identity)
  const controller = controllerFor(prepared, recipe, embedSubset)
  const plan = await controller.planGraph(
    recipe.graph,
    graphOptions(prepared, recipe, identity, options),
  )
  try {
    const execution = await controller.executeGraph(plan, options).result
    try {
      const arrays = execution.outputs.get('planes')
      if (!outputArrays(arrays)) throw invalidInput('Missing numeric measurement output')
      const { graphHash, bindingHash, invocationHash } = execution.provenance
      if (
        project.hashes.graph !== graphHash ||
        project.hashes.bindings !== bindingHash ||
        project.hashes.invocation !== invocationHash
      )
        throw invalidInput('Measurement project and execution identities differ')
      return { arrays, project }
    } finally {
      await execution.release()
    }
  } finally {
    await plan.dispose()
  }
}

import { invalidInput } from '../../errors.ts'
import { rasterSampleBytes } from '../../raster.ts'
import { arrayValue, positiveInteger, recordValue } from '../../scientific/dataset.ts'
import type { ScientificDatasetIdentity } from '../../scientific/reader.ts'
import { bcfReaderDescriptor } from '../../scientific/readers/bcf-descriptor.ts'
import { enviReaderDescriptor } from '../../scientific/readers/envi-descriptor.ts'
import type { MeasurementDefinition } from './model.ts'
import { ndviSpecification } from './ndvi.ts'
import { maxSubsetBytes, measurementJson, measurementKeys } from './request.ts'
import { identityChunkBytes, savedLimits } from './source.ts'

function count(n: unknown, max = Number.MAX_SAFE_INTEGER) {
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0 || n > max)
    throw invalidInput('Invalid or out-of-budget measurement cost')
  return n
}

function checkReads(value: unknown, maxReads: number, maxBytes: number) {
  const input = recordValue(value, 'Measured reads')
  measurementKeys(input, ['reads', 'bytes', 'largestRead'], 'measured reads')
  const reads = count(input.reads, maxReads)
  const bytes = count(input.bytes, maxBytes)
  const largest = count(input.largestRead, bytes)
  if (largest * reads < bytes || (reads === 0) !== (bytes === 0))
    throw invalidInput('Inconsistent measurement read totals')
  return { reads, bytes, largestRead: largest }
}

/** Validate the recorded limits and measurements. Only a fresh original
 * replay can observe the reader again. Never treat a forecast as a limit. */
export function checkRecordedCost(
  raw: unknown,
  observed: unknown,
  definition: MeasurementDefinition,
  identity: ScientificDatasetIdentity,
  embedded: boolean,
) {
  const job = recordValue(raw, 'Measurement job')
  const limits = savedLimits(job)
  const { width, height } = definition.request.roi
  const { selection, request } = definition
  let source = 0
  let identityReads = 0
  let largestIdentityRead = 0
  for (const resource of identity.resources) {
    const size = positiveInteger(resource.identity.size, 'Identity resource size')
    source += size
    identityReads += Math.ceil(size / identityChunkBytes)
    largestIdentityRead = Math.max(largestIdentityRead, Math.min(size, identityChunkBytes))
  }
  const region =
    selection.kind === 'ndvi' && request.operation === 'ndvi'
      ? ndviSpecification({ ...definition, request, selection }, source, limits)
      : undefined
  if (region) {
    const { schemaVersion: _version, graphHash: _graph, roiHash: _roi, ...specification } = job
    if (measurementJson(specification) !== measurementJson(region))
      throw invalidInput('Recorded NDVI plan differs from the scene and selection')
  }
  const sampleBytes = rasterSampleBytes(selection.sampleType)
  const selected =
    region?.costs.selectedSampleBytes ??
    width * height * selection.selectedIndices.length * sampleBytes
  const output = region?.costs.outputBytesWithMask ?? width * height * selection.outputs.length * 9
  const costs = recordValue(job.costs, 'Measurement costs')
  measurementKeys(
    costs,
    [
      'identityPasses',
      'identityBytesPerPass',
      'selectedSampleBytes',
      'outputBytesWithMask',
      'estimatedMilliseconds',
      'readerWorkingBytes',
      'estimatedExecutionReads',
      'estimatedExecutionBytes',
    ],
    'measurement costs',
  )
  if (
    costs.identityPasses !== 2 ||
    costs.identityBytesPerPass !== source ||
    source > limits.maxIdentityBytes ||
    costs.selectedSampleBytes !== selected ||
    costs.outputBytesWithMask !== output ||
    costs.estimatedMilliseconds !== null ||
    costs.readerWorkingBytes !== null
  )
    throw invalidInput('Recorded costs differ from measurement dimensions')
  if (job.withSubset === null ? embedded : selected > maxSubsetBytes)
    throw invalidInput('Embedded samples exceed the recorded limits')
  const bcf = definition.reader.id === bcfReaderDescriptor.id
  const envi = definition.reader.id === enviReaderDescriptor.id
  if (envi && selection.kind === 'spectral') {
    const [x, y] = definition.spatialAxes
    const payload = x.length * y.length * selection.axis.length * sampleBytes
    const data = identity.resources.find(({ id }) => id === 'data')
    if (!data || !Number.isSafeInteger(payload) || data.identity.size < payload)
      throw invalidInput('Recorded ENVI data cannot contain the declared cube')
  }
  function prediction(estimate: Record<string, unknown>) {
    if (bcf && (estimate.estimatedExecutionReads !== 0 || estimate.estimatedExecutionBytes !== 0))
      throw invalidInput('BCF measurement reads are part of the member scan')
    if (estimate.estimatedExecutionBytes !== null)
      count(estimate.estimatedExecutionBytes, limits.maxExecutionBytes)
    if (estimate.estimatedExecutionReads !== null)
      count(estimate.estimatedExecutionReads, limits.maxExecutionReads)
  }
  prediction(costs)
  if (!region)
    for (const key of ['access', 'withSubset']) {
      if (key === 'withSubset' && job[key] === null) continue
      const access = recordValue(job[key], 'Measurement access')
      const optional =
        key === 'withSubset' ? ['estimatedExecutionBytes', 'estimatedExecutionReads'] : []
      measurementKeys(
        access,
        [
          'strategy',
          'maxTileWidth',
          'maxTileHeight',
          'maxReadBytes',
          'maxKernelBytes',
          'maxInFlight',
          ...optional,
        ],
        'measurement access',
      )
      if (key === 'withSubset') prediction(access)
      if (
        access.maxInFlight !== 1 ||
        typeof access.strategy !== 'string' ||
        !(
          bcf
            ? ['packed-spectra', 'selected-planes']
            : envi
              ? ['interleaved-spectra', 'selected-intervals', 'selected-planes']
              : ['interleaved-spectra', 'selected-intervals']
        ).includes(access.strategy) ||
        positiveInteger(access.maxTileWidth, 'Tile width') > width ||
        positiveInteger(access.maxTileHeight, 'Tile height') > height ||
        positiveInteger(access.maxKernelBytes, 'Kernel bytes') > limits.maxWorkingBytes ||
        positiveInteger(access.maxReadBytes, 'Read bytes') > 1024 * 1024
      )
        throw invalidInput('Recorded access exceeds measurement limits')
    }
  const warnings = arrayValue(job.warnings, 'Measurement warnings')
  if (warnings.length > 32 || warnings.some((w) => typeof w !== 'string' || w.length > 1024))
    throw invalidInput('Invalid measurement warnings')
  const phases = recordValue(observed, 'Observed costs')
  measurementKeys(
    phases,
    ['metadata', 'revalidation', 'identityBefore', 'identityAfter', 'execution', 'kernel'],
    'observed costs',
  )
  for (const step of [phases.metadata, phases.revalidation])
    checkReads(step, limits.maxMetadataReads, limits.maxMetadataBytes)
  const access = recordValue(embedded ? job.withSubset : job.access, 'Active measurement access')
  const execution = checkReads(phases.execution, limits.maxExecutionReads, limits.maxExecutionBytes)
  if (selection.kind === 'ndvi') {
    if (
      execution.bytes < selection.minimumExecutionBytes ||
      execution.reads < selection.minimumExecutionReads
    )
      throw invalidInput('Recorded reads are below the JP2 scan lower bound')
  } else if (bcf) {
    if (execution.bytes !== 0) throw invalidInput('Unexpected BCF reads after the member scan')
  } else if (
    execution.bytes < selected ||
    execution.bytes % sampleBytes !== 0 ||
    execution.largestRead % sampleBytes !== 0 ||
    execution.reads > selected / sampleBytes ||
    (envi && access.strategy !== 'interleaved-spectra' && execution.bytes !== selected)
  ) {
    // Interleaved reads can span gaps. Every call supplies at least one new sample.
    throw invalidInput(`Recorded ${envi ? 'ENVI' : 'WDF'} reads disagree with the selected samples`)
  }
  if (execution.largestRead > positiveInteger(access.maxReadBytes, 'Read bytes'))
    throw invalidInput('Recorded read exceeds the active measurement plan')
  for (const step of [phases.identityBefore, phases.identityAfter]) {
    const pass = checkReads(step, Number.MAX_SAFE_INTEGER, limits.maxIdentityBytes)
    if (
      pass.bytes !== source ||
      pass.reads !== identityReads ||
      pass.largestRead !== largestIdentityRead
    )
      throw invalidInput('Recorded identity pass differs from source size or chunking')
  }
  const kernel = recordValue(phases.kernel, 'Kernel evidence')
  measurementKeys(
    kernel,
    ['peakManagedBytes', 'liveLeases', 'droppedAllocations'],
    'kernel evidence',
  )
  count(kernel.peakManagedBytes, positiveInteger(access.maxKernelBytes, 'Kernel bytes'))
  count(kernel.liveLeases, 0)
  count(kernel.droppedAllocations)
}

import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { ImageError, invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import type { EvidenceContext } from '../../evidence.ts'
import type { ScientificDataset } from '../../scientific/dataset.ts'
import type { SpectralWindowRequest } from '../../scientific/spectral-window-plan.ts'
import {
  type PreparedSpectralWindows,
  prepareSpectralWindows,
  type SpectralWindowPlan,
} from '../../scientific/spectral-windows.ts'
import { planSpectrumRuns } from '../../scientific/spectrum-runs.ts'
import { describeAxis } from './inspect.ts'
import type {
  MeasurementAccess,
  MeasurementArrays,
  MeasurementInspection,
  PreparedMeasurement,
} from './model.ts'
import { maxChannels, maxPixels, maxSubsetBytes, type PeakRatioRequest } from './request.ts'

export function spectralRequest(
  request: PeakRatioRequest,
  maxWorkingBytes: number,
  retainSamples = false,
): SpectralWindowRequest {
  const { roi, spectralAxis, unit, peakA, peakB, backgroundA, backgroundB } = request
  return {
    selection: { ...roi, displayAxes: ['x', 'y'], fixedIndices: [] },
    spectralAxis,
    unit,
    windows: [
      { name: 'sumA', ...peakA, reduction: 'sum' },
      { name: 'meanA', ...backgroundA, reduction: 'mean' },
      { name: 'sumB', ...peakB, reduction: 'sum' },
      { name: 'meanB', ...backgroundB, reduction: 'mean' },
    ],
    corrections: [
      { name: 'netA', peak: 'sumA', background: 'meanA' },
      { name: 'netB', peak: 'sumB', background: 'meanB' },
    ],
    ratios: [{ name: 'ratio', numerator: 'netA', denominator: 'netB' }],
    limits: { maxSelectedChannels: maxChannels, maxWorkingBytes },
    retainSamples,
  }
}

function estimate(dataset: ScientificDataset, plan: SpectralWindowPlan) {
  // The native BCF reader already holds the packed map in memory. Decoding
  // its events takes CPU time but requires no additional ImageSource reads.
  if (dataset.descriptor.metadata?.bcf)
    return { estimatedExecutionBytes: 0, estimatedExecutionReads: 0 }
  const { spectralAxis, selectedIndices: indices, selection, tileWidth, tileHeight } = plan
  const { width, height } = selection
  const runs = planSpectrumRuns(dataset, spectralAxis, selection, indices, plan.maximumReadBytes)
  if (plan.access === 'selected-intervals') {
    let intervals = 0
    let span = 0
    for (let i = 0; i < indices.length; i++) {
      if (
        span * 4 >= plan.maximumReadBytes ||
        i === 0 ||
        indices[i] !== (indices[i - 1] ?? 0) + 1
      ) {
        intervals++
        span = 0
      }
      span++
    }
    return {
      estimatedExecutionBytes: width * height * indices.length * 4,
      estimatedExecutionReads: width * height * intervals,
    }
  }
  if (plan.access !== 'interleaved-spectra' || !runs)
    return { estimatedExecutionBytes: null, estimatedExecutionReads: null }
  const fastY = runs.layout.fastAxis === 'y'
  const length = fastY ? height : width
  const lines = fastY ? width : height
  const tile = fastY ? tileHeight : tileWidth
  const calls =
    Math.floor(length / tile) * Math.ceil(tile / runs.batch) +
    Math.ceil((length % tile) / runs.batch)
  return {
    estimatedExecutionBytes:
      lines * ((length - calls) * runs.layout.bands + calls * runs.span) * runs.bytes,
    estimatedExecutionReads: lines * calls,
  }
}

export async function collectSpectral(
  prepared: PreparedSpectralWindows,
  options: AbortOptions & { readonly evidence?: EvidenceContext },
): Promise<MeasurementArrays> {
  throwIfAborted(options.signal)
  const { selection, outputs, selectedIndices, sampleType, retainSamples } = prepared.plan
  const { width, height } = selection
  const pixels = width * height
  const channels = selectedIndices.length
  if (retainSamples && pixels * channels * 4 > maxSubsetBytes)
    throw limitExceeded('Numeric subset exceeds maxSubsetBytes')
  const values = new Float64Array(pixels * outputs.length)
  const mask = new Uint8Array(values.length)
  const samples = retainSamples
    ? sampleType === 'float32'
      ? new Float32Array(pixels * channels)
      : new Uint32Array(pixels * channels)
    : undefined
  let received = 0
  for await (const tile of prepared.read(options)) {
    try {
      throwIfAborted(options.signal)
      const input = tile.samples
      if (samples && !input) throw invalidInput('Measurement tile is missing samples')
      for (let row = 0; row < tile.height; row++) {
        const target = (tile.y - selection.y + row) * width + tile.x - selection.x
        const start = row * tile.rowStrideElements
        for (let plane = 0; plane < outputs.length; plane++) {
          const from = plane * tile.planeStrideElements + start
          const dest = plane * pixels + target
          values.set(tile.data.subarray(from, from + tile.width), dest)
          mask.set(tile.valid.subarray(from, from + tile.width), dest)
        }
        if (samples && input) {
          const from = row * tile.width * channels
          samples.set(input.subarray(from, from + tile.width * channels), target * channels)
        }
      }
      received += tile.width * tile.height
    } finally {
      tile.release()
    }
  }
  if (received !== pixels) throw invalidInput('Incomplete measurement tile coverage')
  return Object.freeze({ values, mask, ...(samples ? { samples } : {}) })
}

function access(plan: SpectralWindowPlan): MeasurementAccess {
  return {
    strategy: plan.access,
    maxTileWidth: plan.tileWidth,
    maxTileHeight: plan.tileHeight,
    maxReadBytes: plan.maximumReadBytes,
    maxKernelBytes: plan.maximumWorkingBytes,
    maxInFlight: 1,
  }
}

export function prepareSpectralMeasurement(
  request: PeakRatioRequest,
  dataset: ScientificDataset,
  inspection: MeasurementInspection,
  evidence?: EvidenceContext,
): PreparedMeasurement {
  const { reader, limits, sourceBytes } = inspection
  const { axes } = dataset.descriptor
  const x = axes.find((a) => a.id === 'x')
  const y = axes.find((a) => a.id === 'y')
  const axis = axes.find((a) => a.id === request.spectralAxis)
  if (!x || !y) throw unsupportedOperation('Measurement requires a spatial map')
  if (!axis) throw invalidInput('Requested spectral axis is unavailable')
  const prepared = prepareSpectralWindows(dataset, spectralRequest(request, limits.maxWorkingBytes))
  const { plan } = prepared
  const {
    sampleType,
    selectedIndices,
    centers,
    missingSamples,
    sampleUnit,
    outputs,
    inclusion,
    invalid,
  } = plan
  if (sampleType !== 'float32' && sampleType !== 'uint32')
    throw unsupportedOperation('Unsupported measurement sample type')
  const { width, height } = request.roi
  const selectedSampleBytes = width * height * selectedIndices.length * 4
  const prediction = estimate(dataset, plan)
  const warnings = [
    ...inspection.warnings,
    'Strong identity requires two complete source passes. Reader memory and wall time are unknown.',
  ]
  if (inspection.bcfCounts)
    warnings.push(
      plan.access === 'packed-spectra'
        ? 'BCF decodes the packed events once per selected pixel during calculation.'
        : `BCF decodes the packed events at each selected pixel for each of ${selectedIndices.length} channels.`,
    )
  if (sourceBytes > limits.maxIdentityBytes)
    throw limitExceeded('Measurement exceeds maxIdentityBytes')
  if (
    (prediction.estimatedExecutionBytes ?? 0) > limits.maxExecutionBytes ||
    (prediction.estimatedExecutionReads ?? 0) > limits.maxExecutionReads
  )
    throw limitExceeded('Predicted measurement reads exceed the execution budget')
  let subset: PreparedSpectralWindows | undefined
  let withSubset: PreparedMeasurement['specification']['withSubset'] = null
  try {
    if (selectedSampleBytes > maxSubsetBytes)
      throw limitExceeded('Numeric subset exceeds maxSubsetBytes')
    const candidate = prepareSpectralWindows(
      dataset,
      spectralRequest(request, limits.maxWorkingBytes, true),
    )
    const costs = estimate(dataset, candidate.plan)
    if (
      (costs.estimatedExecutionBytes ?? 0) > limits.maxExecutionBytes ||
      (costs.estimatedExecutionReads ?? 0) > limits.maxExecutionReads
    )
      throw limitExceeded('Embedding would exceed the execution budget')
    subset = candidate
    withSubset = { ...access(candidate.plan), ...costs }
    if (inspection.bcfCounts && plan.access !== candidate.plan.access)
      warnings.push('Embedding uses a separate plane per channel to fit the working budget.')
  } catch (error) {
    if (!(error instanceof ImageError) || error.code !== 'LIMIT_EXCEEDED') throw error
    warnings.push(`Embedding unavailable. ${error.message}`)
  }
  const specification: PreparedMeasurement['specification'] = {
    reader,
    request,
    spatialAxes: [x, y],
    selection: {
      kind: 'spectral',
      axis: describeAxis(axis),
      selectedIndices,
      centers,
      sampleType,
      sampleUnit,
      missingSamples,
      inclusion,
      invalid,
      outputs,
    },
    output: {
      axes: ['product', 'y', 'x'],
      shape: [outputs.length, height, width],
      sampleType: 'float64',
      mask: 'uint8',
      absoluteTolerance: 0,
      relativeTolerance: 0,
    },
    access: access(plan),
    withSubset,
    costs: {
      identityBytesPerPass: sourceBytes,
      identityPasses: 2,
      selectedSampleBytes,
      outputBytesWithMask: outputs.length * width * height * 9,
      ...prediction,
      estimatedMilliseconds: null,
      readerWorkingBytes: null,
    },
    limits: { ...limits, maxPixels, maxSelectedChannels: maxChannels, maxSubsetBytes },
    warnings,
  }
  return {
    dataset,
    specification,
    execute(embedSubset, options) {
      const source = embedSubset ? subset : prepared
      if (!source) throw limitExceeded('Numeric subset exceeds the active budget')
      return collectSpectral(source, evidence ? { ...options, evidence } : options)
    },
  }
}

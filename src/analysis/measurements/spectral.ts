import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { ImageError, invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import type { EvidenceContext } from '../../evidence.ts'
import { rasterSampleBytes } from '../../raster.ts'
import type { ScientificDataset } from '../../scientific/dataset.ts'
import { enviReaderDescriptor } from '../../scientific/readers/envi-descriptor.ts'
import {
  resolveSpectralWindows,
  type SpectralWindowRequest,
} from '../../scientific/spectral-window-plan.ts'
import {
  type PreparedSpectralWindows,
  prepareResolvedSpectralWindows,
  type SpectralWindowPlan,
} from '../../scientific/spectral-windows.ts'
import { planSpectrumRuns, spectrumIntervalLength } from '../../scientific/spectrum-runs.ts'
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
  }
}

function interleavedScan(dataset: ScientificDataset, plan: SpectralWindowPlan) {
  const { spectralAxis, selection, selectedIndices, maximumReadBytes } = plan
  const runs = planSpectrumRuns(dataset, spectralAxis, selection, selectedIndices, maximumReadBytes)
  if (!runs) throw invalidInput('Missing interleaved spectrum layout')
  const fastY = runs.layout.fastAxis === 'y'
  return {
    length: fastY ? selection.height : selection.width,
    lines: fastY ? selection.width : selection.height,
    tile: fastY ? plan.tileHeight : plan.tileWidth,
    stride: runs.layout.bands * runs.bytes,
    span: runs.span * runs.bytes,
    selected: selectedIndices.length * runs.bytes,
    batch: runs.batch,
  }
}

function scanLineReads(length: number, tile: number, batch: number) {
  return Math.floor(length / tile) * Math.ceil(tile / batch) + Math.ceil((length % tile) / batch)
}

function estimate(dataset: ScientificDataset, plan: SpectralWindowPlan) {
  // The native BCF reader already holds the packed map in memory. Decoding
  // its events takes CPU time but requires no additional ImageSource reads.
  if (dataset.descriptor.metadata?.bcf)
    return { estimatedExecutionBytes: 0, estimatedExecutionReads: 0 }
  if (plan.access === 'selected-intervals' || plan.access === 'selected-planes') {
    const { selectedIndices: indices } = plan
    const { width, height } = plan.selection
    const bytes = rasterSampleBytes(plan.sampleType)
    const estimatedExecutionBytes = width * height * indices.length * bytes
    // BIL and BSQ can coalesce adjacent lines or whole bands. The total
    // sample bytes stay exact. The read meter enforces the call budget.
    if (plan.access === 'selected-planes')
      return { estimatedExecutionBytes, estimatedExecutionReads: null }
    let intervals = 0
    for (let start = 0; start < indices.length; intervals++) {
      start += spectrumIntervalLength(indices, start, bytes, plan.maximumReadBytes)
    }
    return {
      estimatedExecutionBytes,
      estimatedExecutionReads: width * height * intervals,
    }
  }
  if (plan.access !== 'interleaved-spectra')
    return { estimatedExecutionBytes: null, estimatedExecutionReads: null }
  const { length, lines, tile, stride, span, batch } = interleavedScan(dataset, plan)
  const calls = scanLineReads(length, tile, batch)
  return {
    estimatedExecutionBytes: lines * ((length - calls) * stride + calls * span),
    estimatedExecutionReads: lines * calls,
  }
}

/** Called only when the default interleaved reads would exceed the byte budget. */
function tighterReadLimit(dataset: ScientificDataset, plan: SpectralWindowPlan, budget: number) {
  const { length, lines, tile, stride, span, selected } = interleavedScan(dataset, plan)
  const pixels = length * lines
  // If even one span per point overreads, use contiguous selected intervals.
  if (pixels * span > budget) return selected
  // Every read skips one gap after its last point. Find the largest uniform
  // batch that skips enough gaps per line, counting the last partial tile.
  const minimumCalls = Math.ceil((pixels * stride - budget) / (lines * (stride - span)))
  let low = 1
  let high = tile
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (scanLineReads(length, tile, mid) >= minimumCalls) low = mid
    else high = mid - 1
  }
  // Balance reads within each tile to reduce scratch at the same cost.
  const tail = length % tile
  const batch = Math.max(
    Math.ceil(tile / Math.ceil(tile / low)),
    tail ? Math.ceil(tail / Math.ceil(tail / low)) : 0,
  )
  return span + (batch - 1) * stride
}

function spectralSamples(type: SpectralWindowPlan['sampleType'], length: number) {
  if (type === 'float32') return new Float32Array(length)
  if (type === 'uint32') return new Uint32Array(length)
  if (type === 'int16') return new Int16Array(length)
  if (type === 'uint16') return new Uint16Array(length)
  throw unsupportedOperation('Unsupported measurement sample type')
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
  if (retainSamples && pixels * channels * rasterSampleBytes(sampleType) > maxSubsetBytes)
    throw limitExceeded('Numeric subset exceeds maxSubsetBytes')
  const values = new Float64Array(pixels * outputs.length)
  const mask = new Uint8Array(values.length)
  const samples = retainSamples ? spectralSamples(sampleType, pixels * channels) : undefined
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
  scope: 'full' | 'preview' = 'full',
): PreparedMeasurement {
  const { reader, limits, sourceBytes } = inspection
  const { axes } = dataset.descriptor
  const x = axes.find((a) => a.id === 'x')
  const y = axes.find((a) => a.id === 'y')
  const axis = axes.find((a) => a.id === request.spectralAxis)
  if (!x || !y) throw unsupportedOperation('Measurement requires a spatial map')
  if (!axis) throw invalidInput('Requested spectral axis is unavailable')
  let resolved = resolveSpectralWindows(
    dataset.descriptor,
    spectralRequest(request, limits.maxWorkingBytes),
  )
  let prepared = prepareResolvedSpectralWindows(dataset, resolved)
  let prediction = estimate(dataset, prepared.plan)
  const { width, height } = request.roi
  const pixels = width * height
  const selectedSampleBytes =
    pixels * resolved.selectedIndices.length * rasterSampleBytes(resolved.sampleType)
  const warnings = [
    ...inspection.warnings,
    'Strong identity requires two complete source passes. Reader memory and wall time are unknown.',
  ]
  if (
    prepared.plan.access === 'interleaved-spectra' &&
    (prediction.estimatedExecutionBytes ?? 0) > limits.maxExecutionBytes &&
    selectedSampleBytes <= limits.maxExecutionBytes
  ) {
    const maxReadBytes = tighterReadLimit(dataset, prepared.plan, limits.maxExecutionBytes)
    resolved = { ...resolved, limits: Object.freeze({ ...resolved.limits, maxReadBytes }) }
    prepared = prepareResolvedSpectralWindows(dataset, resolved)
    prediction = estimate(dataset, prepared.plan)
    warnings.push(
      `The ${reader.id === enviReaderDescriptor.id ? 'ENVI' : 'WDF'} byte limit requires shorter reads during execution.`,
    )
  }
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
  if (
    sampleType !== 'float32' &&
    sampleType !== 'uint32' &&
    sampleType !== 'int16' &&
    sampleType !== 'uint16'
  )
    throw unsupportedOperation('Unsupported measurement sample type')
  if (inspection.bcfCounts)
    warnings.push(
      plan.access === 'packed-spectra'
        ? 'BCF decodes the packed events once per selected pixel during calculation.'
        : `BCF decodes the packed events at each selected pixel for each of ${selectedIndices.length} channels.`,
    )
  if (scope === 'full' && sourceBytes > limits.maxIdentityBytes)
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
    const candidate = prepareResolvedSpectralWindows(dataset, { ...resolved, retainSamples: true })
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
      outputBytesWithMask: outputs.length * pixels * 9,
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

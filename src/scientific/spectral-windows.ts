import { throwIfAborted } from '../abort.ts'
import { invalidInput, limitExceeded } from '../errors.ts'
import type { EvidenceContext } from '../evidence.ts'
import { rasterSampleBytes } from '../raster.ts'
import {
  type NormalizedScientificPlaneReadRequest,
  normalizeScientificPlaneReadRequest,
  type ScientificDataset,
} from './dataset.ts'
import {
  bindNumericPlaneReader,
  type NumericArray,
  type NumericTile,
  nativeView,
} from './numeric-tile.ts'
import { type ScalarNoData, scalarNoData, usableScalar } from './scalar-no-data.ts'
import { accumulateScalarStrip, readScalarStrips, type ScalarStrip } from './scalar-strips.ts'
import { packedSpectra, spectralChunkGrids } from './spectra-source.ts'
import { resolveSpectralWindows, type SpectralWindowRequest } from './spectral-window-plan.ts'
import {
  planSpectralPlanes,
  type planSpectrumRuns,
  readSpectralPlanes,
  readSpectrumRuns,
  selectSpectrumRuns,
  spectralTileRows,
  spectrumInterval,
  withSpectralSession,
} from './spectrum-runs.ts'

type Samples = Exclude<NumericArray, BigInt64Array | BigUint64Array>
type Resolved = ReturnType<typeof resolveSpectralWindows>
type Runs = NonNullable<ReturnType<typeof planSpectrumRuns>>

export interface SpectralWindowPlan extends Resolved {
  readonly access:
    | 'interleaved-spectra'
    | 'packed-spectra'
    | 'selected-intervals'
    | 'selected-planes'
    | 'chunk-aligned-planes'
  readonly tileWidth: number
  readonly tileHeight: number
  readonly maximumWorkingBytes: number
  readonly maximumReadBytes: number
  readonly maxInFlight: 1
  readonly missingSamples: readonly number[]
}

export interface SpectralWindowTile extends NumericTile {
  readonly sampleType: 'float64'
  readonly layout: 'planar'
  readonly planeStrideElements: number
  /** Components in plan.outputs order. Invalid results are NaN. */
  readonly data: Float64Array
  /** Same indexing as data. 1 for a valid result, 0 for an invalid result. */
  readonly valid: Uint8Array
  /** If requested, samples in pixel-major order, then plan.selectedIndices order. */
  readonly samples?: Samples
}

export interface PreparedSpectralWindows {
  readonly plan: SpectralWindowPlan
  /** One reader and one lease at a time. Release each tile before requesting the next. */
  read(options?: {
    readonly signal?: AbortSignal
    readonly evidence?: EvidenceContext
  }): AsyncGenerator<SpectralWindowTile>
}

function sampleTypeOf(type: Resolved['sampleType']) {
  if (type === 'float16') return 'float32'
  if (type === 'int64' || type === 'uint64') return 'float64'
  return type
}

// Consecutive planes of a signal can use the same decoded spatial chunks.
// Finish each group while it fits, including a partial first row or column.
function planeGroup(
  dataset: ScientificDataset,
  { selection, spectralAxis, selectedIndices }: Resolved,
  pixels: number,
) {
  const grid = spectralChunkGrids.get(dataset.descriptor)
  if (!grid) return
  const x = grid.lengths.get(selection.displayAxes[0])
  const y = grid.lengths.get(selection.displayAxes[1])
  const k = grid.lengths.get(spectralAxis)
  if (!x || !y || !k) return
  const across = Math.ceil(((selection.x % x) + selection.width) / x)
  const down = Math.ceil(((selection.y % y) + selection.height) / y)
  const shared =
    k > 1 &&
    selectedIndices.some(
      (value, i) => Math.floor(value / k) === Math.floor((selectedIndices[i - 1] ?? -1) / k),
    )
  // Disjoint planes only need to respect the tile boundaries. Nothing
  // needs to stay resident between their channel reads.
  const chunks = shared ? grid.capacity : across * down
  if (
    across * down <= chunks &&
    selection.height <= spectralTileRows &&
    selection.width * selection.height <= pixels
  )
    return
  // A tile spanning the whole row can leave too little room for even one
  // chunk in Y. Reserve that height first, then take whole chunks in X.
  const rows = Math.min(y, selection.height, spectralTileRows)
  if (across > chunks || selection.width * rows > pixels) {
    const columns = Math.min(chunks, Math.max(1, Math.floor(pixels / (x * rows))))
    return { width: columns * x, height: y }
  }
  const lines = Math.min(spectralTileRows, Math.floor(pixels / selection.width))
  const bands = Math.max(1, Math.floor(lines / y))
  return { width: undefined, height: Math.min(Math.floor(chunks / across), bands) * y }
}

function packedInterval(
  dataset: ScientificDataset,
  { selection, spectralAxis, sampleType, selectedIndices, outputs, retainSamples }: Resolved,
  readLimit: number,
  remaining: number,
) {
  const source = packedSpectra.get(dataset)
  if (
    !source ||
    source.axisId !== spectralAxis ||
    sampleType !== 'uint32' ||
    selection.resolutionLevel !== 0 ||
    selection.displayAxes[0] !== 'x' ||
    selection.displayAxes[1] !== 'y' ||
    selection.fixedIndices.length
  )
    return
  const first = selectedIndices[0] ?? 0
  const span = (selectedIndices.at(-1) ?? first) - first + 1
  // Clearing and expanding a wide gap costs more than reading a few
  // selective planes on compressed count runs. See BCF-002.
  if (span > 128 * selectedIndices.length || span * 4 > readLimit) return
  const pixel = outputs.length * 9 + (retainSamples ? selectedIndices.length * 4 : 0)
  if (span * 4 + pixel > remaining) return
  return { source, first, span }
}

function storage(dataset: ScientificDataset, resolved: Resolved) {
  const { selection, spectralAxis, selectedIndices, limits, outputs, retainSamples } = resolved
  const sampleType = sampleTypeOf(resolved.sampleType)
  const size = rasterSampleBytes(sampleType)
  let kernelBytes = 0
  let integral = false
  for (const output of outputs) {
    if (output.kind !== 'window') continue
    kernelBytes += output.indices.length * 4
    if (output.reduction === 'integral' && output.indices.length > 1) {
      kernelBytes += output.indices.length * 8
      integral = true
    }
  }
  const remaining = limits.maxWorkingBytes - kernelBytes
  const readLimit = Math.min(limits.maxReadBytes, Math.floor(remaining / 4))
  if (readLimit < size)
    throw limitExceeded('Spectral maxWorkingBytes or maxReadBytes cannot fit one sample')
  const { native, runs, fastLength, intervals } = selectSpectrumRuns(
    dataset,
    spectralAxis,
    selection,
    selectedIndices,
    readLimit,
  )
  const packed = native ? undefined : packedInterval(dataset, resolved, readLimit, remaining)
  // Integrals follow calibrated coordinate order, which can differ from storage order.
  const stage = retainSamples || intervals || (!native && !packed && integral)
  const sampleBytes = stage ? size * selectedIndices.length : 0
  const bytesPerPixel = 9 * outputs.length + sampleBytes
  const planes =
    native || packed
      ? undefined
      : planSpectralPlanes(dataset, spectralAxis, selection, selectedIndices, readLimit)
  const planar = planes && bytesPerPixel + 2 * planes.maximum <= remaining ? planes : undefined
  const direct = native || packed || planar
  const maxSpan =
    runs && !intervals
      ? ((Math.min(fastLength, runs.batch) - 1) * runs.layout.bands + runs.span) * size
      : Math.min(readLimit, selectedIndices.length * size)
  // Allow a borrowed native span and an aligned copy. Scalar strips can
  // briefly hold a converted plane and both sides of a growing TileBand.
  // All packed records share one count buffer, including disjoint windows.
  if (packed) kernelBytes += packed.span * size
  const fixedBytes = kernelBytes + 2 * (native ? maxSpan : (planar?.maximum ?? 0))
  const perPoint = bytesPerPixel + (direct ? 0 : 4 * size)
  const capacity = Math.min(
    1_048_576,
    Math.floor((limits.maxWorkingBytes - fixedBytes) / perPoint),
    direct ? 1_048_576 : Math.floor(readLimit / size),
  )
  if (capacity < 1)
    throw limitExceeded('Spectral maxWorkingBytes cannot fit a pixel and its products')
  const group = direct ? undefined : planeGroup(dataset, resolved, capacity)
  const access = packed
    ? 'packed-spectra'
    : intervals
      ? 'selected-intervals'
      : runs
        ? 'interleaved-spectra'
        : group
          ? 'chunk-aligned-planes'
          : 'selected-planes'
  const tileWidth = Math.min(selection.width, capacity, group?.width ?? selection.width)
  const tileHeight = Math.min(
    spectralTileRows,
    selection.height,
    Math.floor(capacity / tileWidth),
    group?.height ?? spectralTileRows,
  )
  const maximumReadBytes = packed
    ? packed.span * size
    : native
      ? maxSpan
      : (planar?.maximum ?? size * tileWidth * tileHeight)
  const missing = scalarNoData(dataset.descriptor, selection.resolutionLevel)
  const plan: SpectralWindowPlan = Object.freeze({
    ...resolved,
    access,
    tileWidth,
    tileHeight,
    maximumWorkingBytes: fixedBytes + tileWidth * tileHeight * perPoint,
    maximumReadBytes,
    maxInFlight: 1,
    missingSamples: Object.freeze([
      ...new Set([missing.sample, missing.spatial].filter(Number.isFinite)),
    ]),
  })
  return {
    plan,
    native,
    runs,
    planar,
    packed,
    missing,
    kernelBytes,
    bytesPerPixel,
    sampleType,
    sampleBytes,
    group,
  }
}

interface Kernel {
  readonly initial: number
  readonly offsets: Int32Array
  readonly deltas?: Float64Array
  readonly divisor: number
}

// Storage indices for the union and non-integral windows are sorted and unique.
function positionOf(sorted: ArrayLike<number>, index: number): number {
  let low = 0
  let high = sorted.length
  while (low < high) {
    const mid = (low + high) >>> 1
    const value = sorted[mid] ?? -1
    if (index === value) return mid
    if (index < value) high = mid
    else low = mid + 1
  }
  return -1
}

function kernels(plan: Resolved & Pick<SpectralWindowPlan, 'access'>) {
  const raw: Kernel[] = []
  for (const output of plan.outputs) {
    if (output.kind !== 'window') break
    const indices = output.indices
    const offsets = new Int32Array(indices.length)
    const deltas =
      output.reduction === 'integral' && indices.length > 1
        ? new Float64Array(indices.length)
        : undefined
    let previous = 0
    for (let i = 0; i < indices.length; i++) {
      const k = indices[i] ?? 0
      const position = positionOf(plan.selectedIndices, k)
      offsets[i] =
        plan.access === 'interleaved-spectra' || plan.access === 'packed-spectra' ? k : position
      if (deltas) {
        const center = plan.centers[position] ?? 0
        if (i > 0) deltas[i] = center - previous
        previous = center
      }
    }
    raw.push({
      // An integral over one center returns its sample, including -0.
      // Adding -0 preserves both signs. Sums and means still start at +0.
      initial: output.reduction === 'integral' && indices.length === 1 ? -0 : 0,
      offsets,
      ...(deltas ? { deltas } : {}),
      divisor: output.reduction === 'mean' ? indices.length : 1,
    })
  }
  return raw
}

function reduceWindow(
  samples: Samples,
  start: number,
  kernel: Kernel,
  missing: ScalarNoData,
): number {
  const { offsets, deltas, divisor } = kernel
  let sum = kernel.initial
  let previous = 0
  for (let i = 0; i < offsets.length; i++) {
    const value = samples[start + (offsets[i] ?? 0)] ?? Number.NaN
    if (!usableScalar(value, missing)) return Number.NaN
    if (deltas) {
      if (i > 0) sum += (previous + value) * 0.5 * (deltas[i] ?? 0)
      previous = value
    } else sum += value
  }
  return sum / divisor
}

function reduceRun(
  kernels: readonly Kernel[],
  missing: ScalarNoData,
  output: Float64Array,
  pixels: number,
  source: Samples,
  count: number,
  bands: number,
  first: number,
  target: number,
  stride: number,
) {
  let plane = 0
  for (const kernel of kernels) {
    let dst = plane + target
    for (let i = 0; i < count; i++, dst += stride) {
      output[dst] = reduceWindow(source, i * bands - first, kernel, missing)
    }
    plane += pixels
  }
}

function finish(plan: Resolved, data: Float64Array, valid: Uint8Array, pixels: number) {
  const offset = (name: string) => plan.outputs.findIndex((item) => item.name === name) * pixels
  let start = 0
  for (const product of plan.outputs) {
    if (product.kind === 'correction') {
      const a = offset(product.peak)
      const b = offset(product.background)
      for (let p = 0; p < pixels; p++)
        data[start + p] = (data[a + p] ?? 0) - product.peakChannels * (data[b + p] ?? 0)
    } else if (product.kind === 'ratio') {
      const a = offset(product.numerator)
      const b = offset(product.denominator)
      for (let p = 0; p < pixels; p++) {
        const denominator = data[b + p] ?? 0
        data[start + p] = denominator === 0 ? Number.NaN : (data[a + p] ?? 0) / denominator
      }
    }
    for (let p = start; p < start + pixels; p++) {
      if (Number.isFinite(data[p])) valid[p] = 1
      else data[p] = Number.NaN
    }
    start += pixels
  }
}

/** Internal replay of a bounded, validated measurement subset. The same kernels
 * consume pixel-major samples in selectedIndices order without a reader. */
export function reduceSelectedSpectra(
  plan: Resolved,
  samples: Float32Array | Uint32Array | Int16Array | Uint16Array,
  missing: ScalarNoData,
  signal?: AbortSignal,
) {
  throwIfAborted(signal)
  const pixels = plan.selection.width * plan.selection.height
  const bands = plan.selectedIndices.length
  if (samples.length !== pixels * bands) throw invalidInput('Incomplete measurement samples')
  const raw = kernels({ ...plan, access: 'selected-intervals' })
  const values = new Float64Array(pixels * plan.outputs.length)
  const mask = new Uint8Array(values.length)
  reduceRun(raw, missing, values, pixels, samples, pixels, bands, 0, 0, 1)
  finish(plan, values, mask, pixels)
  throwIfAborted(signal)
  return { values, mask }
}

// Disjoint point measurements and tiny read budgets must not pull a whole spectrum.
async function readIntervals(
  native: Runs,
  plan: SpectralWindowPlan,
  region: NormalizedScientificPlaneReadRequest,
  samples: Samples,
  evidence?: EvidenceContext,
) {
  const { selectedIndices: indices } = plan
  for (let start = 0; start < indices.length; ) {
    const interval = spectrumInterval(native, indices, start, plan.maximumReadBytes)
    for await (const run of readSpectrumRuns(interval, region, evidence)) {
      samples.set(run.data, run.target * indices.length + start)
    }
    start += interval.span
  }
}

async function readPlanes(
  dataset: ScientificDataset,
  region: NormalizedScientificPlaneReadRequest,
  storagePlan: ReturnType<typeof storage>,
  kernels: readonly Kernel[],
  data: Float64Array,
  samples?: Samples,
  evidence?: EvidenceContext,
) {
  const { plan, planar, missing } = storagePlan
  const { selectedIndices, spectralAxis } = plan
  const { width, height, signal } = region
  const pixels = width * height
  if (!samples) {
    let start = 0
    for (const kernel of kernels) {
      if (Object.is(kernel.initial, -0)) data.fill(-0, start, start + pixels)
      start += pixels
    }
  }
  function accept(tile: ScalarStrip, i: number) {
    throwIfAborted(signal)
    const start = (tile.y - region.y) * width
    if (samples) {
      let target = start * selectedIndices.length + i
      for (let row = 0; row < tile.height; row++) {
        let src = row * tile.rowStrideElements
        for (let x = 0; x < width; x++, target += selectedIndices.length)
          samples[target] = tile.data[src++] ?? Number.NaN
      }
    } else {
      let dst = start
      for (const kernel of kernels) {
        if (positionOf(kernel.offsets, i) >= 0) {
          accumulateScalarStrip(tile, missing, data, dst)
        }
        dst += pixels
      }
    }
  }
  if (planar) {
    for await (const tile of readSpectralPlanes(planar, region, selectedIndices, evidence))
      accept(tile, tile.position)
  } else {
    for (let i = 0; i < selectedIndices.length; i++) {
      throwIfAborted(signal)
      const request = normalizeScientificPlaneReadRequest(dataset.descriptor, {
        ...region,
        fixedIndices: [...region.fixedIndices, { axisId: spectralAxis, index: selectedIndices[i] }],
      })
      for await (const tile of readScalarStrips(dataset, request, evidence)) accept(tile, i)
    }
  }
  if (!samples) {
    let start = 0
    for (const kernel of kernels) {
      if (kernel.divisor > 1) {
        for (let p = start; p < start + pixels; p++) data[p] = (data[p] ?? 0) / kernel.divisor
      }
      start += pixels
    }
  }
}

async function measure(
  dataset: ScientificDataset,
  region: NormalizedScientificPlaneReadRequest,
  storagePlan: ReturnType<typeof storage>,
  raw: readonly Kernel[],
  data: Float64Array,
  bins?: Uint32Array,
  samples?: Samples,
  evidence?: EvidenceContext,
) {
  const { plan, runs, native, packed, missing } = storagePlan
  const pixels = region.width * region.height
  const { selectedIndices } = plan
  if (packed) {
    if (!bins) throw invalidInput('Missing packed spectrum buffer')
    const { first, source } = packed
    let pixel = 0
    let dest = 0
    for (let y = region.y; y < region.y + region.height; y++) {
      throwIfAborted(region.signal)
      for (let x = region.x; x < region.x + region.width; x++, pixel++) {
        source.readCounts(x, y, first, bins)
        reduceRun(raw, missing, data, pixels, bins, 1, bins.length, first, pixel, 1)
        if (samples)
          for (let i = 0; i < selectedIndices.length; i++)
            samples[dest++] = bins[(selectedIndices[i] ?? 0) - first] ?? 0
      }
    }
    source.recordBlock?.()
    return
  }
  if (plan.access === 'interleaved-spectra' && runs) {
    for await (const run of readSpectrumRuns(runs, region, evidence)) {
      reduceRun(
        raw,
        missing,
        data,
        pixels,
        run.data,
        run.count,
        runs.layout.bands,
        runs.first,
        run.target,
        run.targetStride,
      )
      if (samples) {
        let target = run.target * selectedIndices.length
        for (let i = 0; i < run.count; i++, target += run.targetStride * selectedIndices.length) {
          const start = i * runs.layout.bands - runs.first
          for (let k = 0; k < selectedIndices.length; k++)
            samples[target + k] = run.data[start + (selectedIndices[k] ?? 0)] ?? Number.NaN
        }
      }
    }
    return
  }
  if (native && samples) await readIntervals(native, plan, region, samples, evidence)
  else await readPlanes(dataset, region, storagePlan, raw, data, samples, evidence)
  if (samples)
    reduceRun(raw, missing, data, pixels, samples, pixels, selectedIndices.length, 0, 0, 1)
}

/** Pure planning. The dataset stays bound to this execution and is never serialized. */
export function prepareSpectralWindows(
  dataset: ScientificDataset,
  request: Readonly<SpectralWindowRequest>,
): PreparedSpectralWindows {
  return prepareResolvedSpectralWindows(
    dataset,
    resolveSpectralWindows(dataset.descriptor, request),
  )
}

/** Job variants can change storage budgets without selecting calibrated centers again. */
export function prepareResolvedSpectralWindows(
  dataset: ScientificDataset,
  resolved: Resolved,
): PreparedSpectralWindows {
  const s = storage(dataset, resolved)
  const { plan } = s
  const source = s.native || s.packed || s.planar ? dataset : bindNumericPlaneReader(dataset)
  const { selection: region, outputs, tileWidth, tileHeight } = plan
  let active = false
  let held = false
  return Object.freeze({
    plan,
    async *read({
      signal,
      evidence,
    }: {
      readonly signal?: AbortSignal
      readonly evidence?: EvidenceContext
    } = {}) {
      if (active || held) throw limitExceeded('Only one spectral reader or tile may be in flight')
      throwIfAborted(signal)
      const raw = kernels(plan)
      const kernelLease = evidence?.allocate('spectral-window-offsets', s.kernelBytes)
      active = true
      try {
        const bins = s.packed ? new Uint32Array(s.packed.span) : undefined
        for (let y = region.y; y < region.y + region.height; ) {
          const height = Math.min(
            tileHeight,
            region.y + region.height - y,
            s.group ? s.group.height - (y % s.group.height) : tileHeight,
          )
          for (let x = region.x; x < region.x + region.width; ) {
            throwIfAborted(signal)
            const width = Math.min(
              tileWidth,
              region.x + region.width - x,
              s.group?.width ? s.group.width - (x % s.group.width) : tileWidth,
            )
            const pixels = width * height
            const lease = evidence?.allocate('spectral-window-products', pixels * s.bytesPerPixel)
            let released = false
            const release = () => {
              if (released) return
              released = true
              held = false
              lease?.release()
            }
            try {
              const data = new Float64Array(pixels * outputs.length)
              const valid = new Uint8Array(data.length)
              const samples = s.sampleBytes
                ? nativeView(new Uint8Array(pixels * s.sampleBytes), s.sampleType)
                : undefined
              if (samples instanceof BigUint64Array || samples instanceof BigInt64Array)
                throw invalidInput('Expected real spectral samples')
              const block = { ...region, x, y, width, height, ...(signal ? { signal } : {}) }
              await withSpectralSession(s.native ?? s.planar, () =>
                measure(source, block, s, raw, data, bins, samples, evidence),
              )
              throwIfAborted(signal)
              finish(plan, data, valid, pixels)
              held = true
              yield {
                x,
                y,
                width,
                height,
                sampleType: 'float64' as const,
                componentCount: outputs.length,
                layout: 'planar' as const,
                rowStrideElements: width,
                planeStrideElements: pixels,
                data,
                valid,
                ...(plan.retainSamples && samples ? { samples } : {}),
                release,
              }
            } finally {
              // Once yielded, ownership stays with the caller even on iterator.return().
              if (!held) release()
            }
            if (held) throw limitExceeded('Release the spectral tile before requesting another')
            x += width
          }
          y += height
        }
      } finally {
        kernelLease?.release()
        active = false
      }
    },
  })
}

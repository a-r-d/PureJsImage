import { throwIfAborted } from '../abort.ts'
import { invalidInput, limitExceeded } from '../errors.ts'
import type { EvidenceContext, EvidenceManagedLease } from '../evidence.ts'
import { rasterSampleBytes } from '../raster.ts'
import { localPageBytes, withSourceSession } from '../source.ts'
import type { NormalizedScientificPlaneReadRequest, ScientificDataset } from './dataset.ts'
import { type NumericArray, nativeLittleEndian, nativeView } from './numeric-tile.ts'
import { type ScalarNoData, usableScalar } from './scalar-no-data.ts'
import { spectralStorage } from './spectra-source.ts'

export const maximumSpectrumReadBytes = 1_048_576
export const spectralTileRows = 64

/** A read can include only whole adjacent samples, even with an odd byte limit. */
export function spectrumIntervalLength(
  indices: readonly number[],
  start: number,
  sampleBytes: number,
  maxReadBytes: number,
) {
  const first = indices[start] ?? 0
  const limit = Math.floor(maxReadBytes / sampleBytes)
  let span = 1
  while (span < limit && indices[start + span] === first + span) span++
  return span
}

/** Only registered native XY layouts can bypass the scalar plane reader. */
function mapStorage(
  dataset: ScientificDataset,
  axisId: string,
  request: NormalizedScientificPlaneReadRequest,
  indices: readonly number[],
) {
  const layout = spectralStorage.get(dataset)
  const { sampleType, components } = dataset.descriptor
  if (
    !layout ||
    layout.axisId !== axisId ||
    request.resolutionLevel !== 0 ||
    request.displayAxes[0] !== 'x' ||
    request.displayAxes[1] !== 'y' ||
    request.fixedIndices.length !== 0 ||
    components.length !== 1 ||
    sampleType === 'int64' ||
    sampleType === 'uint64' ||
    sampleType === 'float16'
  )
    return undefined
  const first = indices[0]
  const last = indices[indices.length - 1]
  if (
    first === undefined ||
    last === undefined ||
    first < 0 ||
    last >= layout.bands ||
    last < first
  )
    throw invalidInput('Invalid spectral channel interval')
  const bytes = rasterSampleBytes(sampleType)
  return { layout, sampleType, first, last, bytes }
}

/** All indices are in storage order. An unsupported layout uses ordinary scalar plane reads. */
export function planSpectrumRuns(
  dataset: ScientificDataset,
  axisId: string,
  request: NormalizedScientificPlaneReadRequest,
  indices: readonly number[],
  maxReadBytes = maximumSpectrumReadBytes,
) {
  const storage = mapStorage(dataset, axisId, request, indices)
  if (!storage || !('fastAxis' in storage.layout)) return
  const { layout, sampleType, bytes, first, last } = storage
  if (layout.maxDecodedBytes !== undefined && request.width * bytes > layout.maxDecodedBytes)
    throw limitExceeded('ENVI selected raster row exceeds maxDecodedBytes')
  const span = last - first + 1
  const limit = Math.min(maximumSpectrumReadBytes, maxReadBytes)
  const batch = 1 + Math.floor((limit / bytes - span) / layout.bands)
  if (batch < 1) return undefined
  return { layout, sampleType, first, span, bytes, batch }
}

type Plan = NonNullable<ReturnType<typeof planSpectrumRuns>>

// One physical window can select disjoint detector ranges. If the crop
// has only one point on the fast axis, no neighboring spectrum needs
// the bytes in those gaps. A long spectrum may also exceed the read cap.
export function selectSpectrumRuns(
  dataset: ScientificDataset,
  axisId: string,
  request: NormalizedScientificPlaneReadRequest,
  indices: readonly number[],
  maxReadBytes = maximumSpectrumReadBytes,
) {
  const runs = planSpectrumRuns(dataset, axisId, request, indices, maxReadBytes)
  const native = runs ?? planSpectrumRuns(dataset, axisId, request, [indices[0] ?? 0], maxReadBytes)
  const fastLength = native?.layout.fastAxis === 'y' ? request.height : request.width
  const intervals = native && (!runs || (fastLength === 1 && runs.span > indices.length))
  return { native, runs, fastLength, intervals }
}

export function spectrumInterval(
  plan: Plan,
  indices: readonly number[],
  start: number,
  maxReadBytes = maximumSpectrumReadBytes,
): Plan {
  const first = indices[start] ?? 0
  const span = spectrumIntervalLength(indices, start, plan.bytes, maxReadBytes)
  return { ...plan, first, span, batch: 1 }
}

export function planSpectralPlanes(
  dataset: ScientificDataset,
  axisId: string,
  request: NormalizedScientificPlaneReadRequest,
  indices: readonly number[],
  maxReadBytes = maximumSpectrumReadBytes,
) {
  const storage = mapStorage(dataset, axisId, request, indices)
  if (!storage || !('order' in storage.layout)) return
  const { layout, sampleType, bytes, first, last } = storage
  const rowBytes = request.width * bytes
  const limit = Math.min(maxReadBytes, layout.maxDecodedBytes ?? maximumSpectrumReadBytes)
  if (rowBytes > limit) return
  const lineOrder = layout.order === 'bil'
  const height = Math.min(spectralTileRows, request.height)
  // A BIL line can join selected adjacent bands. BSQ can join bands only
  // when the entire plane fits in the requested rows and the read budget.
  const rows = lineOrder
    ? indices.length
    : height === layout.height
      ? indices.length * height
      : height
  const maximum =
    request.width === layout.width
      ? rowBytes * Math.min(rows, Math.floor(limit / rowBytes))
      : rowBytes
  return { layout, sampleType, bytes, maximum, limit, bandSpan: last - first + 1 }
}

type PlanePlan = NonNullable<ReturnType<typeof planSpectralPlanes>>

// One session per output tile. Close the native file before yielding even
// when the caller stops at the first tile or the binary companion changes.
export function withSpectralSession(
  plan: Plan | PlanePlan | undefined,
  measure: () => Promise<void>,
) {
  const resource = plan?.layout.resource
  return resource ? withSourceSession(resource, measure) : measure()
}

// Reuse at most one aligned, endian-correct scratch span per traversal.
function spanBuffer(
  { layout, sampleType, bytes }: Plan | PlanePlan,
  maximum: number,
  evidence?: EvidenceContext,
) {
  const swap = bytes > 1 && layout.littleEndian !== nativeLittleEndian
  let scratch: Uint8Array | undefined
  let lease: EvidenceManagedLease | undefined
  return {
    view(input: Uint8Array) {
      const size = input.length
      let native = input
      if (swap || input.byteOffset % bytes !== 0) {
        if (!scratch) {
          scratch = new Uint8Array(maximum)
          lease = evidence?.allocate('scientific-spectrum-alignment', maximum)
        }
        if (swap) {
          for (let i = 0; i < size; i += bytes)
            for (let j = 0; j < bytes; j++) scratch[i + j] = input[i + bytes - j - 1] ?? 0
        } else scratch.set(input)
        native = scratch.subarray(0, size)
      }
      const data = nativeView(native, sampleType)
      if (data instanceof BigInt64Array || data instanceof BigUint64Array)
        throw invalidInput('Expected real-valued spectral samples')
      return data
    },
    release() {
      lease?.release()
    },
  }
}

/** One strip of a selected plane, borrowed through the next read. */
export async function* readSpectralPlanes(
  plan: PlanePlan,
  request: NormalizedScientificPlaneReadRequest,
  indices: readonly number[],
  evidence: EvidenceContext | undefined = plan.layout.evidence,
) {
  const { layout, maximum, bytes } = plan
  const { x, y, width, height, signal } = request
  const rowBytes = width * bytes
  const lineOrder = layout.order === 'bil'
  const full = width === layout.width
  const maxRows = full ? Math.floor(maximum / rowBytes) : 1
  const groupBands = lineOrder || (height === layout.height && maxRows >= height)
  const bandRows = lineOrder ? 1 : height
  const lines = groupBands ? height / bandRows : indices.length
  const length = groupBands ? indices.length : height
  const buffers = spanBuffer(plan, maximum, evidence)
  // For a partial line, keep every logical request exact. Allow the file
  // session to reuse pages only for nearby reads. Even with rounding at
  // both ends the physical range must fit in four times the selected bytes.
  const stride = layout.width * bytes
  const span = lineOrder ? plan.bandSpan : height
  const selectedRows = lineOrder ? indices.length : height
  const nearby =
    !full &&
    indices.length > 1 &&
    plan.limit >= localPageBytes &&
    stride <= localPageBytes / 4 &&
    span * stride + 2 * localPageBytes <= 4 * selectedRows * rowBytes
  const readAhead = nearby ? {} : undefined
  try {
    for (let line = 0; line < lines; line++) {
      for (let start = 0; start < length; ) {
        throwIfAborted(signal)
        const index = groupBands ? start : line
        const top = y + (groupBands ? line * bandRows : start)
        const rows = groupBands ? bandRows : Math.min(maxRows, height - start)
        const unitBytes = rows * rowBytes
        const count =
          groupBands && full ? spectrumIntervalLength(indices, index, unitBytes, maximum) : 1
        const input = await layout.read(
          x,
          top,
          indices[index] ?? 0,
          count * unitBytes,
          signal,
          readAhead,
        )
        throwIfAborted(signal)
        const data = buffers.view(input)
        const planeSamples = rows * width
        for (let i = 0; i < count; i++) {
          throwIfAborted(signal)
          yield {
            x,
            y: top,
            width,
            height: rows,
            rowStrideElements: width,
            position: index + i,
            data: count === 1 ? data : data.subarray(i * planeSamples, (i + 1) * planeSamples),
          }
        }
        start += groupBands ? count : rows
      }
    }
  } finally {
    buffers.release()
  }
}

/** Borrowed until the next run. Targets index a local, row-major output strip. */
interface SpectrumRun {
  readonly data: Exclude<NumericArray, BigUint64Array | BigInt64Array>
  readonly count: number
  readonly target: number
  readonly targetStride: number
}

/** Keep the inner sum synchronous across all points in one borrowed run. */
export function accumulateSpectrumRun(
  run: SpectrumRun,
  plan: Plan,
  indices: readonly number[],
  left: number,
  end: number,
  missing: ScalarNoData,
  sums: Float64Array,
) {
  // Source indices are unique and increasing. A run without gaps needs no index lookup.
  const dense = end - left === plan.span
  let target = run.target
  for (let point = 0; point < run.count; point++) {
    const base = point * plan.layout.bands
    const start = base - (dense ? left : plan.first)
    // Keep adding to the same accumulator, even across a gap.
    let sum = left === 0 ? 0 : (sums[target] ?? 0)
    for (let i = left; i < end; i++) {
      const value = run.data[start + (dense ? i : (indices[i] ?? 0))] ?? Number.NaN
      if (!usableScalar(value, missing)) {
        sum = Number.NaN
        break
      }
      sum += value
    }
    sums[target] = sum
    target += run.targetStride
  }
}

export async function* readSpectrumRuns(
  plan: Plan,
  request: NormalizedScientificPlaneReadRequest,
  evidence: EvidenceContext | undefined = plan.layout.evidence,
): AsyncGenerator<SpectrumRun> {
  const { layout, first, span, bytes, batch } = plan
  const { x, y, width, height, signal } = request
  const yFast = layout.fastAxis === 'y'
  const length = yFast ? height : width
  const lines = yFast ? width : height
  const maximum = ((Math.min(length, batch) - 1) * layout.bands + span) * bytes
  const buffers = spanBuffer(plan, maximum, evidence)
  try {
    for (let line = 0; line < lines; line++) {
      for (let start = 0; start < length; start += batch) {
        throwIfAborted(signal)
        const column = yFast ? line : start
        const row = yFast ? start : line
        const count = Math.min(batch, length - start)
        // Trim unused channels at both ends, including an exact interval at a single point.
        const size = ((count - 1) * layout.bands + span) * bytes
        const input = await layout.read(x + column, y + row, first, size, signal)
        throwIfAborted(signal)
        const data = buffers.view(input)
        yield { data, count, target: row * width + column, targetStride: yFast ? width : 1 }
      }
    }
  } finally {
    buffers.release()
  }
}

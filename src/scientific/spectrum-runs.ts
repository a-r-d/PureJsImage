import { throwIfAborted } from '../abort.ts'
import { invalidInput, limitExceeded } from '../errors.ts'
import type { EvidenceContext, EvidenceManagedLease } from '../evidence.ts'
import { rasterSampleBytes } from '../raster.ts'
import type { NormalizedScientificPlaneReadRequest, ScientificDataset } from './dataset.ts'
import { type NumericArray, nativeLittleEndian, nativeView } from './numeric-tile.ts'
import { interleavedSpectra } from './spectra-source.ts'

export const maximumSpectrumReadBytes = 1_048_576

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

/** All indices are in storage order. An unsupported layout uses ordinary scalar plane reads. */
export function planSpectrumRuns(
  dataset: ScientificDataset,
  axisId: string,
  request: NormalizedScientificPlaneReadRequest,
  indices: readonly number[],
  maxReadBytes = maximumSpectrumReadBytes,
) {
  const layout = interleavedSpectra.get(dataset)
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

/** Borrowed until the next run. Targets index a local, row-major output strip. */
interface SpectrumRun {
  readonly data: Exclude<NumericArray, BigUint64Array | BigInt64Array>
  readonly count: number
  readonly target: number
  readonly targetStride: number
}

export async function* readSpectrumRuns(
  plan: Plan,
  request: NormalizedScientificPlaneReadRequest,
  evidence: EvidenceContext | undefined = plan.layout.evidence,
): AsyncGenerator<SpectrumRun> {
  const { layout, sampleType, first, span, bytes, batch } = plan
  const { x, y, width, height, signal } = request
  const yFast = layout.fastAxis === 'y'
  const length = yFast ? height : width
  const lines = yFast ? width : height
  const swap = bytes > 1 && layout.littleEndian !== nativeLittleEndian
  const maximum = ((Math.min(length, batch) - 1) * layout.bands + span) * bytes
  let scratch: Uint8Array | undefined
  let lease: EvidenceManagedLease | undefined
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
        let native = input
        if (swap || input.byteOffset % bytes !== 0) {
          if (!scratch) {
            scratch = new Uint8Array(maximum)
            lease = evidence?.allocate('scientific-spectrum-alignment', maximum)
          }
          if (swap) {
            for (let i = 0; i < size; i += bytes) {
              for (let j = 0; j < bytes; j++) scratch[i + j] = input[i + bytes - j - 1] ?? 0
            }
          } else scratch.set(input)
          native = scratch.subarray(0, size)
        }
        const data = nativeView(native, sampleType)
        if (data instanceof BigInt64Array || data instanceof BigUint64Array)
          throw invalidInput('Expected real-valued spectral samples')
        yield { data, count, target: row * width + column, targetStride: yFast ? width : 1 }
      }
    }
  } finally {
    lease?.release()
  }
}

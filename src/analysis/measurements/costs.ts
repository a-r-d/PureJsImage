import { invalidInput } from '../../errors.ts'
import type { MeasurementFiles } from './bundle.ts'
import type { MeasurementResult } from './session.ts'
import type { MeasurementReads } from './source.ts'

function sumReads(...phases: readonly MeasurementReads[]): MeasurementReads {
  let reads = 0
  let bytes = 0
  let largestRead = 0
  for (const phase of phases) {
    reads += phase.reads
    bytes += phase.bytes
    largestRead = Math.max(largestRead, phase.largestRead)
  }
  return { reads, bytes, largestRead }
}

/**
 * Count logical source reads for a completed job. `run` excludes the one-time
 * opening cost. `total` includes it once. Output sizes exclude storage overhead.
 * Transport and process costs require separate measurements by the caller.
 */
export function measurementCosts(result: MeasurementResult, files?: MeasurementFiles) {
  if (!result?.job || !result.project) throw invalidInput('Measurement costs require a full run')
  const { metadata, identityBefore, revalidation, execution, identityAfter, kernel } =
    result.observed
  const identity = sumReads(identityBefore, identityAfter)
  const run = sumReads(identity, revalidation, execution)
  const valuesBytes = result.values.byteLength
  const maskBytes = result.mask.byteLength
  const samplesBytes = result.samples?.byteLength ?? 0
  const classesBytes = result.classes?.byteLength ?? 0
  // An ArrayBuffer transfer leaves zero-length views behind. Every plane in
  // a completed measurement has at least one element.
  if (
    !valuesBytes ||
    !maskBytes ||
    result.samples?.byteLength === 0 ||
    result.classes?.byteLength === 0
  )
    throw invalidInput('Count measurement output before transferring its arrays')
  let bundleBytes: number | null = null
  if (files) {
    bundleBytes = 0
    for (const file of files.values()) bundleBytes += file.byteLength
  }
  return {
    logical: {
      metadata,
      identityBefore,
      revalidation,
      execution,
      identityAfter,
      identity,
      run,
      total: sumReads(metadata, run),
    },
    output: {
      valuesBytes,
      maskBytes,
      samplesBytes,
      classesBytes,
      arrayBytes: valuesBytes + maskBytes + samplesBytes + classesBytes,
      bundleBytes,
    },
    memory: {
      peakManagedKernelBytes: kernel.peakManagedBytes,
      readerWorkingBytes: null,
      peakRssBytes: null,
    },
    transport: { requests: null, bytes: null },
  }
}

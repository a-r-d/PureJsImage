import type { BenchmarkSample, BenchmarkSummary, TimedSample } from '../types.ts'

// A validated scientific report can be published even if every timing is noisy.
// Use the older documentation flag only when no performance decision was recorded.
export const performanceHeadlineEligible = (
  report: Readonly<Record<string, unknown>>,
  profile: string,
  passed: boolean,
): boolean => {
  if (typeof report.eligibleForPerformanceHeadline === 'boolean') {
    return report.eligibleForPerformanceHeadline
  }
  return (
    (report.eligibleForDocumentationHeadlines === true &&
      profile !== 'scientific-readers-baseline') ||
    (passed && (profile === 'competitors' || profile === 'web-codecs'))
  )
}

const percentile = (values: readonly number[], fraction: number): number => {
  if (values.length === 0) throw new Error('Cannot calculate a percentile without values')
  const sorted = [...values].sort((left, right) => left - right)
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)
  const value = sorted[index]
  if (value === undefined) throw new Error('Percentile index was outside the sample set')
  return value
}

export const isSuccessfulSample = (
  sample: BenchmarkSample,
): sample is TimedSample & { status: 'pass' } => sample.status === 'pass'

export const summarizeSamples = (samples: readonly BenchmarkSample[]): BenchmarkSummary => {
  const successful = samples.filter(isSuccessfulSample)
  const failed = samples.find((sample) => sample.status !== 'pass')
  if (failed) {
    return {
      status: failed.status,
      errors: samples.flatMap((sample) => sample.errors),
      ...(successful.length > 0
        ? { samples: samples.length, successfulSamples: successful.length }
        : {}),
    }
  }
  if (successful.length === 0) {
    return { status: 'error', errors: ['benchmark produced no samples'] }
  }

  const wall = successful.map((sample) => sample.wallMilliseconds)
  const cpu = successful.map((sample) => sample.cpuMilliseconds)
  const peakAbsolute = successful.map((sample) => sample.peakRssBytes)
  const peakDelta = successful.map((sample) => sample.peakRssDeltaBytes)
  const outputBytes = successful.map((sample) => sample.outputBytes)
  const finalExternal = successful.map((sample) => sample.finalMemory.external)
  const finalArrayBuffers = successful.map((sample) => sample.finalMemory.arrayBuffers)
  const sourceBytesRead = successful.flatMap((sample) =>
    sample.sourceBytesRead === undefined ? [] : [sample.sourceBytesRead],
  )
  const maximumDecodedBlockBytes = successful.flatMap((sample) =>
    sample.maximumDecodedBlockBytes === undefined ? [] : [sample.maximumDecodedBlockBytes],
  )
  const output = successful[0]?.output
  const qualityPsnrDb = successful.find(
    (sample) => sample.qualityPsnrDb !== undefined,
  )?.qualityPsnrDb
  return {
    status: 'pass',
    samples: samples.length,
    successfulSamples: successful.length,
    wallMilliseconds: {
      median: percentile(wall, 0.5),
      p95: percentile(wall, 0.95),
      minimum: Math.min(...wall),
      maximum: Math.max(...wall),
    },
    cpuMilliseconds: { median: percentile(cpu, 0.5) },
    peakRssBytes: {
      median: percentile(peakAbsolute, 0.5),
      maximum: Math.max(...peakAbsolute),
    },
    peakRssDeltaBytes: {
      median: percentile(peakDelta, 0.5),
      maximum: Math.max(...peakDelta),
    },
    outputBytes: { median: percentile(outputBytes, 0.5) },
    finalExternalBytes: { median: percentile(finalExternal, 0.5) },
    finalArrayBuffersBytes: { median: percentile(finalArrayBuffers, 0.5) },
    ...(sourceBytesRead.length === 0
      ? {}
      : { sourceBytesRead: { median: percentile(sourceBytesRead, 0.5) } }),
    ...(maximumDecodedBlockBytes.length === 0
      ? {}
      : {
          maximumDecodedBlockBytes: {
            median: percentile(maximumDecodedBlockBytes, 0.5),
            maximum: Math.max(...maximumDecodedBlockBytes),
          },
        }),
    ...(output ? { output } : {}),
    ...(qualityPsnrDb !== undefined ? { qualityPsnrDb } : {}),
    errors: [],
  }
}

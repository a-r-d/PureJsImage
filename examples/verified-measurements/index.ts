import {
  createMeasurementBundle,
  openMeasurement,
  parseMeasurementRequest,
  verifyMeasurement,
} from 'purejsimage/analysis/measurements'
import { BlobSource } from 'purejsimage/browser'

/**
 * Pair a WDF or BCF File with a parsed request for that acquisition.
 * Save only jobJson to share a selection. The recipient binds their own source.
 * This example deliberately retains the selected samples for offline verification.
 */
export async function measureSpectralFile(
  kind: 'wdf' | 'bcf',
  file: File,
  selection: unknown,
  signal?: AbortSignal,
) {
  const request = parseMeasurementRequest(selection)
  const options = signal ? { signal } : {}
  const session = await openMeasurement({ kind, source: new BlobSource(file) }, options)
  try {
    const job = await session.plan(request, options)
    const result = await session.run(job, { ...options, embedSubset: true })
    const bundle = await createMeasurementBundle(result, options)
    const verification = await verifyMeasurement(bundle.files, { ...options, mode: 'subset' })
    if (!verification.verified) throw new Error('Saved samples did not reproduce the result')
    return {
      inspection: session.inspection,
      jobJson: JSON.stringify(job),
      files: bundle.files,
      summary: bundle.summary,
      observed: result.observed,
    }
  } finally {
    await session.close()
  }
}

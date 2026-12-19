import {
  createMeasurementBundle,
  type MeasurementInput,
  openMeasurement,
  parseMeasurementRequest,
  verifyMeasurement,
} from 'purejsimage/analysis/measurements'
import { canonicalJson } from 'purejsimage/analysis/project'
import { BlobSource } from 'purejsimage/browser'
import { createScientificFileContext } from 'purejsimage/scientific/browser'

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
  return measure({ kind, source: new BlobSource(file) }, selection, signal)
}

/** Pass the SAFE directory from a file picker. Keep relative paths intact. */
export async function measureSentinelScene(
  files: Iterable<File>,
  selection: unknown,
  signal?: AbortSignal,
) {
  const inputs = Array.from(files)
  const products = inputs.filter((f) => f.name.split('/').pop() === 'MTD_MSIL2A.xml')
  const product = products[0]
  if (!product || products.length !== 1)
    throw new Error('Select one SAFE directory containing MTD_MSIL2A.xml')
  const { primary, companions } = createScientificFileContext(product, {
    companions: inputs.filter((f) => f !== product),
  })
  return measure(
    {
      kind: 'sentinel2',
      source: primary.source,
      ...(primary.name ? { primaryName: primary.name } : {}),
      ...(companions ? { companions } : {}),
    },
    selection,
    signal,
  )
}

async function measure(input: MeasurementInput, selection: unknown, signal?: AbortSignal) {
  const request = parseMeasurementRequest(selection)
  const options = signal ? { signal } : {}
  const session = await openMeasurement(input, options)
  try {
    const job = await session.plan(request, options)
    const result = await session.run(job, { ...options, embedSubset: true })
    const bundle = await createMeasurementBundle(result, options)
    const verification = await verifyMeasurement(bundle.files, { ...options, mode: 'subset' })
    if (!verification.verified) throw new Error('Saved samples did not reproduce the result')
    return {
      inspection: session.inspection,
      jobJson: `${canonicalJson(job)}\n`,
      files: bundle.files,
      summary: bundle.summary,
      observed: result.observed,
    }
  } finally {
    await session.close()
  }
}

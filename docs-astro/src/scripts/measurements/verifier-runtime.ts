import {
  bundleNames,
  fileLimit,
  openMeasurementBundle,
  parseMeasurementJson,
  requireFile,
} from '../../../../src/analysis/measurements/bundle.ts'
import {
  type MeasurementInput,
  openMeasurement,
} from '../../../../src/analysis/measurements/index.ts'
import { savedLimits } from '../../../../src/analysis/measurements/source.ts'
import { verifyOpenedMeasurement } from '../../../../src/analysis/measurements/verify.ts'
import { ImageError, invalidInput } from '../../../../src/errors.ts'
import { finiteNumber, recordValue, requiredString } from '../../../../src/scientific/dataset.ts'
import { normalizeScientificRelativeName } from '../../../../src/scientific/reader.ts'
import { BlobSource } from '../../../../src/source.ts'
import { maxZipBytes, readZip } from './archive.ts'
import type {
  BundleInput,
  BundleView,
  Pixel,
  SourceFile,
  VerificationMode,
  VerifierReply,
} from './verifier-types.ts'
import { verifierCommand } from './worker-commands.ts'

type Saved = Awaited<ReturnType<typeof openMeasurementBundle>>
let current: Saved | undefined
const send = (reply: VerifierReply) => self.postMessage(reply)

async function load(input: BundleInput) {
  if (input.kind === 'memory') return input.files
  const files = input.files
  const first = files[0]
  if (!first || files.length > bundleNames.length)
    throw invalidInput('Choose one ZIP or the files inside a CLI result.')
  if (files.length === 1 && !bundleNames.includes(first.name)) {
    if (first.size > maxZipBytes) throw invalidInput('The browser accepts archives up to 64 MiB.')
    return readZip(new Uint8Array(await first.arrayBuffer()))
  }
  const result = new Map<string, Uint8Array>()
  for (const file of files) {
    if (result.has(file.name) || !bundleNames.includes(file.name))
      throw invalidInput('Choose only the files from one result directory.')
    if (file.size > fileLimit(file.name))
      throw invalidInput(`Oversized measurement file ${file.name}`)
    result.set(file.name, new Uint8Array(await file.arrayBuffer()))
  }
  return result
}

function pixel(saved: Saved, x: number, y: number): Pixel {
  const {
    arrays,
    definition: { selection },
    summary,
  } = saved
  const { roi } = summary
  const dx = x - roi.x
  const dy = y - roi.y
  if (
    !Number.isInteger(dx) ||
    !Number.isInteger(dy) ||
    dx < 0 ||
    dx >= roi.width ||
    dy < 0 ||
    dy >= roi.height
  )
    throw invalidInput('Choose a point in the result rectangle.')
  const p = dy * roi.width + dx
  const values = summary.products.map((_, plane) => {
    const offset = p + plane * roi.width * roi.height
    return arrays.mask[offset] ? (arrays.values[offset] ?? null) : null
  })
  const n = selection.selectedIndices.length
  const samples = arrays.samples ? [...arrays.samples.subarray(p * n, (p + 1) * n)] : []
  const q = selection.kind === 'ndvi' ? selection.quality?.roi : undefined
  const sceneClass = q
    ? arrays.classes?.[(Math.floor(y / 2) - q.y) * q.width + Math.floor(x / 2) - q.x]
    : undefined
  return { x, y, values, samples, sceneClass }
}

async function describe(saved: Saved): Promise<BundleView> {
  const integrity = await verifyOpenedMeasurement(saved, { mode: 'integrity' })
  const { files, definition, identity, summary } = saved
  // Both envelopes and all numerical arrays have already passed the library's integrity check.
  const manifest = recordValue(
    parseMeasurementJson(requireFile(files, 'measurement.json')),
    'Manifest',
  )
  const completion = recordValue(
    parseMeasurementJson(requireFile(files, 'complete.json')),
    'Completion',
  )
  const index = recordValue(manifest.files, 'Payload index')
  const phases = recordValue(manifest.observed, 'Read counts')
  const kernel = recordValue(phases.kernel, 'Kernel')
  // For tiny maps the preview alone may be a single shade of gray.
  const { width, height } = summary.roi
  const labels: (number | null)[] = []
  if (width <= 2 && height <= 2) {
    const { values, mask } = saved.arrays
    for (let i = values.length - width * height; i < values.length; i++)
      labels.push(mask[i] ? (values[i] ?? null) : null)
  }
  return {
    selection: definition.selection,
    reader: definition.reader,
    summary,
    integrity,
    labels,
    preview: new Blob([Uint8Array.from(requireFile(files, 'preview.bmp'))], { type: 'image/bmp' }),
    files: [...files]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, data]) => {
        const entry = name === 'measurement.json' ? completion.manifest : index[name]
        const digest =
          name === 'complete.json'
            ? ''
            : requiredString(recordValue(entry, 'File').sha256, 'Digest')
        return { name, size: data.byteLength, digest }
      }),
    resources: identity.resources.map(({ id, identity: source }) => {
      if (source.kind !== 'content') throw invalidInput('Expected a content identity.')
      return { id, size: source.size, digest: source.digest }
    }),
    reads: ['metadata', 'identityBefore', 'revalidation', 'execution', 'identityAfter'].map(
      (phase) => {
        const step = recordValue(phases[phase], phase)
        return {
          phase,
          bytes: finiteNumber(step.bytes, 'Bytes'),
          reads: finiteNumber(step.reads, 'Reads'),
        }
      },
    ),
    kernelBytes: finiteNumber(kernel.peakManagedBytes, 'Kernel bytes'),
    profile: requiredString(manifest.profile, 'Profile'),
    pixel: pixel(saved, summary.roi.x, summary.roi.y),
  }
}

function sourceInput(reader: string, originals: readonly SourceFile[]): MeasurementInput {
  const first = originals[0]
  if (!first) throw invalidInput('Choose the original acquisition.')
  if (reader === 'purejsimage/wdf' || reader === 'purejsimage/bcf') {
    if (originals.length !== 1) throw invalidInput('Choose one original acquisition.')
    return {
      kind: reader === 'purejsimage/wdf' ? 'wdf' : 'bcf',
      source: new BlobSource(first.file),
    }
  }
  const envi = reader === 'purejsimage/envi'
  if (!envi && reader !== 'purejsimage/geo/sentinel2')
    throw invalidInput('Unknown measurement reader version')
  const primaries = originals.filter(({ file }) =>
    envi ? file.name.toLowerCase().endsWith('.hdr') : file.name === 'MTD_MSIL2A.xml',
  )
  const primary = primaries[0]
  if (!primary || primaries.length !== 1)
    throw invalidInput(
      envi
        ? 'Choose exactly one ENVI .hdr file together with its binary companion.'
        : 'Choose one SAFE directory with MTD_MSIL2A.xml and the matching companions.',
    )
  // Preserve relative paths across browsers that omit webkitRelativePath when cloning File objects.
  const files = new Map(
    originals.map(({ name, file }) => [normalizeScientificRelativeName(name), file]),
  )
  if (files.size !== originals.length)
    throw invalidInput('Duplicate companion. Select files from one acquisition.')
  return {
    kind: envi ? 'envi' : 'sentinel2',
    primaryName: normalizeScientificRelativeName(primary.name),
    source: new BlobSource(primary.file),
    companions: {
      async resolve(request) {
        const name = request.kind === 'relative-name' ? request.name : request.relativeName
        if (!name) return
        const file = files.get(name)
        if (file && file !== primary.file) return { id: name, name, source: new BlobSource(file) }
      },
    },
  }
}

async function verifyOriginal(saved: Saved, originals: readonly SourceFile[]) {
  const input = sourceInput(saved.definition.reader.id, originals)
  const limits = savedLimits(saved.job)
  if (input.source.size > limits.maxIdentityBytes)
    throw invalidInput('Original exceeds the saved identity byte limit.')
  const session = await openMeasurement(input, { limits })
  try {
    return await verifyOpenedMeasurement(saved, { mode: 'original', source: session })
  } finally {
    await session.close()
  }
}

function failure(mode: VerificationMode, error: unknown): VerifierReply {
  const fallback =
    mode === 'original'
      ? 'Cannot read the original. Check its format, calibration and companion files.'
      : 'Cannot read this result. Choose a lab ZIP or all files inside one CLI result.'
  // Do not echo arbitrary text from file-system errors, unknown form fields or acquisition metadata.
  let message =
    error instanceof Error && error.message.startsWith('Invalid lab ZIP.')
      ? error.message
      : fallback
  if (error instanceof ImageError && !/[/:\\\p{Cc}]/u.test(error.message)) message = error.message
  if (message.startsWith('Original source identity mismatch'))
    message += '. The acquisition bytes differ from the saved SHA-256.'
  if (mode === 'original' && current?.definition.reader.id === 'purejsimage/envi') {
    if (message.includes('binary companion is missing'))
      message =
        'Incomplete ENVI pair. Missing binary companion. Choose the .hdr and its matching binary in the same folder.'
    if (
      /unique ENVI|ENVI binary companion is ambiguous|ENVI requires one distinct binary companion/u.test(
        message,
      )
    )
      message = 'Multiple ENVI companions match. Choose the .hdr and just one binary together.'
    if (message.startsWith('Original source identity mismatch'))
      message += ' Restore the original ENVI header and binary.'
  }
  if (message.startsWith('Measurement job differs'))
    message += ' Check the calibration and source selection.'
  const state = /unsupported.*version|unknown.*version/i.test(message)
    ? 'Unsupported version'
    : /incomplete.*missing|missing .*\.npy/i.test(message)
      ? 'Incomplete'
      : error instanceof ImageError && error.code === 'UNSUPPORTED_OPERATION'
        ? 'Unavailable'
        : 'Failed'
  return { action: 'error', mode, message, state }
}

export async function receive(value: unknown) {
  let mode: VerificationMode = 'integrity'
  try {
    const request = verifierCommand(value)
    if (request.action === 'open') {
      current = undefined
      current = await openMeasurementBundle(await load(request.input), {})
      send({ action: 'ready', view: await describe(current) })
      return
    }
    if (!current) throw invalidInput('Open a complete measurement first.')
    if (request.action === 'pixel') {
      send({ action: 'pixel', pixel: pixel(current, request.x, request.y) })
      return
    }
    mode = request.mode
    const report =
      request.mode === 'original'
        ? await verifyOriginal(current, request.originals)
        : await verifyOpenedMeasurement(current, { mode: 'subset' })
    send({ action: 'verified', report })
  } catch (error) {
    send(failure(mode, error))
  }
}

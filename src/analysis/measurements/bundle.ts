import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded } from '../../errors.ts'
import { recordValue } from '../../scientific/dataset.ts'
import { MemorySource } from '../../source.ts'
import { hashImageSource } from '../../source-identity.ts'
import { measurementBuild, measurementImplementation, measurementPolicy } from './graph.ts'
import {
  classShape,
  decodeArrays,
  encodeArray,
  type MeasurementSummary,
  measurementPreview,
  measurementShape,
  sampleShape,
  summarizeMeasurement,
} from './payload.ts'
import { checkRecordedCost } from './recorded-cost.ts'
import { requireEqual, restoreMeasurement } from './replay.ts'
import { maxJobBytes, maxPixels, maxSubsetBytes, measurementJson } from './request.ts'
import type { MeasurementResult } from './session.ts'

export type MeasurementFiles = ReadonlyMap<string, Uint8Array>
export interface MeasurementBundle {
  readonly files: MeasurementFiles
  readonly summary: MeasurementSummary
}
const required = ['project.json', 'values.npy', 'mask.npy', 'summary.json', 'preview.bmp']
export const payloadNames = [...required, 'samples.npy', 'classes.npy']
export const bundleNames = [...payloadNames, 'measurement.json', 'complete.json']

export function fileLimit(name: string): number {
  switch (name) {
    case 'complete.json':
      return 512
    case 'measurement.json':
    case 'project.json':
      return maxJobBytes
    case 'summary.json':
      return 16384
    case 'values.npy':
      return 7 * maxPixels * 8 + 256
    case 'mask.npy':
      return 7 * maxPixels + 256
    case 'preview.bmp':
      return 4 * maxPixels + 54
    case 'classes.npy':
      return maxPixels + 256
    case 'samples.npy':
      return maxSubsetBytes + 256
    default:
      throw invalidInput('Unexpected measurement file')
  }
}

export function requireFile(files: MeasurementFiles, name: string): Uint8Array {
  const data = files.get(name)
  if (!(data instanceof Uint8Array) || !data.length)
    throw invalidInput(`Incomplete measurement. Missing ${name}`)
  if (data.length > fileLimit(name)) throw limitExceeded(`Oversized measurement file ${name}`)
  return data
}

function jsonFile(value: unknown) {
  return new TextEncoder().encode(measurementJson(value))
}

export function sameBytes(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

export function parseMeasurementJson(bytes: Uint8Array): unknown {
  if (bytes.length > maxJobBytes) throw limitExceeded('Measurement JSON exceeds the byte budget')
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw invalidInput('Expected valid UTF-8 measurement JSON')
  }
}

function readJson(files: MeasurementFiles, name: string) {
  const bytes = requireFile(files, name)
  const value = parseMeasurementJson(bytes)
  if (!sameBytes(bytes, jsonFile(value)))
    throw invalidInput(`Noncanonical measurement file ${name}`)
  return recordValue(value, name)
}

async function fingerprint(bytes: Uint8Array, options: AbortOptions) {
  const size = bytes.byteLength
  const identity = await hashImageSource(new MemorySource(bytes), { ...options, maxBytes: size })
  return { bytes: size, sha256: identity.digest }
}

async function fileIndex(files: MeasurementFiles, options: AbortOptions) {
  const index: Record<string, { bytes: number; sha256: string }> = {}
  for (const name of payloadNames) {
    if ((name === 'samples.npy' || name === 'classes.npy') && !files.has(name)) continue
    index[name] = await fingerprint(requireFile(files, name), options)
  }
  return index
}

const profile = 'purejsimage.measurement'
async function completion(manifest: Uint8Array, options: AbortOptions) {
  return { schemaVersion: 1, manifest: await fingerprint(manifest, options) }
}

export async function createMeasurementBundle(
  result: MeasurementResult,
  options: AbortOptions = {},
): Promise<MeasurementBundle> {
  throwIfAborted(options.signal)
  const { job, project, observed, values, mask, samples } = result
  if (!job || !project) throw invalidInput('Measurement bundle requires a full run')
  // A writer must not silently stamp a different producer on a stored project.
  requireEqual(
    project.createdWith,
    measurementBuild,
    'Measurement result came from a different build',
  )
  requireEqual(project.providerPolicy, measurementPolicy, 'Unexpected measurement provider pin')
  const summary = summarizeMeasurement(job, project.hashes, result)
  const shape = measurementShape(job)
  const files = new Map<string, Uint8Array>()
  files.set('project.json', jsonFile(project))
  files.set('values.npy', encodeArray(values, shape))
  files.set('mask.npy', encodeArray(mask, shape))
  if (samples) files.set('samples.npy', encodeArray(samples, sampleShape(job)))
  if (result.classes) files.set('classes.npy', encodeArray(result.classes, classShape(job)))
  files.set('summary.json', jsonFile(summary))
  // The caller may reuse or edit the result as soon as encoding yields.
  const snapshot: unknown = JSON.parse(measurementJson({ job, observed }))
  const receipt = recordValue(snapshot, 'Measurement receipt')
  files.set('preview.bmp', await measurementPreview(result, summary, options))
  const manifest = jsonFile({
    schemaVersion: 1,
    profile,
    implementation: measurementImplementation,
    job: receipt.job,
    observed: receipt.observed,
    files: await fileIndex(files, options),
  })
  files.set('measurement.json', manifest)
  files.set('complete.json', jsonFile(await completion(manifest, options)))
  return { files, summary }
}

/** Copy at the trust boundary. An asynchronous digest must check the same
 * bytes the parser and replay consume, even for mutable caller buffers. */
export async function openMeasurementBundle(input: MeasurementFiles, options: AbortOptions) {
  throwIfAborted(options.signal)
  if (!input || typeof input.get !== 'function' || typeof input.keys !== 'function')
    throw invalidInput('Expected a map of measurement bundle files')
  if (input.size > bundleNames.length) throw invalidInput('Unexpected measurement files')
  const files = new Map<string, Uint8Array>()
  for (const name of input.keys()) {
    if (!bundleNames.includes(name) || files.has(name))
      throw invalidInput('Unexpected measurement file')
    files.set(name, Uint8Array.from(requireFile(input, name)))
  }
  const complete = readJson(files, 'complete.json')
  if (complete.schemaVersion !== 1) throw invalidInput('Unsupported measurement receipt version')
  const bytes = requireFile(files, 'measurement.json')
  requireEqual(
    complete,
    await completion(bytes, options),
    'Incomplete measurement or manifest digest mismatch',
  )
  const manifest = readJson(files, 'measurement.json')
  if (manifest.schemaVersion !== 1 || manifest.profile !== profile)
    throw invalidInput('Unsupported measurement artifact version')
  const actual = await fileIndex(files, options)
  const expected = recordValue(manifest.files, 'Measurement file index')
  for (const name of Object.keys(actual)) {
    requireEqual(expected[name], actual[name], `Measurement size or digest mismatch for ${name}`)
  }
  requireEqual(expected, actual, 'Measurement files differ from manifest')
  const { job, observed, implementation } = manifest
  requireEqual(
    manifest,
    {
      profile,
      schemaVersion: 1,
      implementation,
      job,
      observed,
      files: actual,
    },
    'Unexpected measurement manifest field',
  )
  const saved = await restoreMeasurement(job, readJson(files, 'project.json'), implementation)
  checkRecordedCost(job, observed, saved.definition, saved.identity, files.has('samples.npy'))
  const arrays = decodeArrays(
    saved.definition,
    requireFile(files, 'values.npy'),
    requireFile(files, 'mask.npy'),
    files.get('samples.npy'),
    files.get('classes.npy'),
  )
  const summary = summarizeMeasurement(saved.definition, saved.project.hashes, arrays)
  const recordedSummary = readJson(files, 'summary.json')
  if (recordedSummary.schemaVersion !== 1)
    throw invalidInput('Unsupported measurement summary version')
  requireEqual(recordedSummary, summary, 'Measurement summary differs from output')
  if (
    !sameBytes(
      requireFile(files, 'preview.bmp'),
      await measurementPreview(arrays, summary, options),
    )
  )
    throw invalidInput('Measurement preview differs from output')
  throwIfAborted(options.signal)
  return { ...saved, job, arrays, summary, files }
}

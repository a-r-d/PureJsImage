import { throwIfAborted } from '../../abort.ts'
import { ImageError, invalidInput } from '../../errors.ts'
import { type ImageLimits, resolveLimits } from '../../limits.ts'
import type { ImageSource } from '../../source.ts'
import type { ScientificAxisDescriptor } from '../dataset.ts'
import {
  normalizeScientificRelativeName,
  type ScientificOpenContext,
  type ScientificResource,
} from '../reader.ts'
import { openFitsGzip } from './fits-compression.ts'

export const resolveVolumeCompanion = async (
  context: ScientificOpenContext,
  headerExtension: string,
  suffixes: readonly string[],
  label: string,
) => {
  const { primary, companions, signal } = context
  if (!primary.name?.toLowerCase().endsWith(headerExtension) || !companions)
    throw invalidInput(`Expected a named ${headerExtension} and a ${label} companion`)
  const prefix = primary.name.slice(0, -headerExtension.length)
  let match: { name: string; resource: ScientificResource } | undefined
  for (const suffix of suffixes) {
    throwIfAborted(signal)
    const name = normalizeScientificRelativeName(prefix + suffix)
    const resource = await companions.resolve({ kind: 'relative-name', name }, context)
    throwIfAborted(signal)
    if (!resource) continue
    if (resource.id === primary.id || (match && resource.id !== match.resource.id))
      throw invalidInput(`Ambiguous ${label} companion`)
    match ??= { name, resource }
  }
  if (!match) throw invalidInput(`Missing ${label} companion`)
  return match
}

export interface VolumeGzipOptions {
  /** Maximum gzip file size. Defaults to 128 MiB. */
  readonly maxCompressedBytes?: number
  /** Maximum retained uncompressed data for a gzip source. Defaults to 256 MiB. */
  readonly maxInflatedBytes?: number
}

export const volumeGzipLimits = (options: VolumeGzipOptions) =>
  resolveLimits({
    maxInputBytes: options.maxCompressedBytes ?? 134_217_728,
    maxDecodedBytes: options.maxInflatedBytes ?? 268_435_456,
  })

// The paged gzip reader consumes bounded compressed ranges and keeps one
// decoded copy for random access. Plain volumes use the caller's source.
export const inflateVolume = async (
  source: ImageSource,
  limits: ImageLimits,
  signal?: AbortSignal,
) => {
  try {
    return await openFitsGzip(source, limits, signal)
  } catch (error) {
    if (error instanceof ImageError && error.message.startsWith('FITS gzip'))
      throw new ImageError(error.code, error.message.replace('FITS gzip', 'Volume gzip'), {
        cause: error,
      })
    throw error
  }
}

export type VolumeShape = readonly [number, number, number]
const worldAxes = ['x', 'y', 'z'] as const
const worldNames = ['Right', 'Anterior', 'Superior'] as const

export const rasGeometry = (
  shape: VolumeShape,
  matrix: readonly number[],
  resourceId: string,
  locator: string,
  fromHeader = true,
) => {
  if (matrix.length !== 16 || !matrix.every(Number.isFinite))
    throw invalidInput('Invalid volume RAS affine')
  const [a = 0, b = 0, c = 0, , d = 0, e = 0, f = 0, , g = 0, h = 0, i = 0] = matrix
  const determinant = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
  if (!Number.isFinite(determinant) || determinant === 0)
    throw invalidInput('Singular volume RAS affine')
  const mappings = shape.map((_, column) => {
    const vector = [matrix[column] ?? 0, matrix[column + 4] ?? 0, matrix[column + 8] ?? 0]
    const largest = Math.max(...vector.map(Math.abs))
    const row = vector.findIndex((v) => Math.abs(v) === largest)
    if (vector.some((v, r) => r !== row && Math.abs(v) > largest * 1e-6)) return undefined
    return { row, step: vector[row] ?? 0, origin: matrix[row * 4 + 3] ?? 0 }
  })
  // Keep storage order. As in NIfTI, only use RAS world-axis IDs for a
  // permutation of independent signed axes. Preserve oblique matrices intact.
  const separable =
    mappings.every((m) => m !== undefined) && new Set(mappings.map((m) => m.row)).size === 3
  const axes: ScientificAxisDescriptor[] = shape.map((length, column) => {
    const mapping = mappings[column]
    if (!separable || !mapping) {
      return {
        id: `voxel-${worldAxes[column]}`,
        length,
        kind: 'index',
        coordinates: { type: 'index' },
      }
    }
    const id = worldAxes[mapping.row]
    const name = worldNames[mapping.row]
    if (!id || !name) throw invalidInput('Unknown RAS axis')
    return {
      id,
      name,
      length,
      kind: 'space',
      unit: 'mm',
      coordinates: { type: 'linear', origin: mapping.origin, step: mapping.step },
      calibration: {
        kind: fromHeader ? 'embedded' : 'format-default',
        resourceId,
        locator: `${locator},column[${column}]`,
      },
    }
  })
  const planePairs: [string, string][] = []
  for (const first of axes)
    for (const second of axes) if (first !== second) planePairs.push([first.id, second.id])
  const affine = { space: 'RAS', unit: 'mm', matrix, separable }
  return { axes, planePairs, affine }
}

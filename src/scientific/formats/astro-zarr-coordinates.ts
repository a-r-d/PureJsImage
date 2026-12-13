import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { rasterSampleBytes } from '../../raster.ts'
import { parseZarrArrayMetadata, type ZarrArrayMetadata, type ZarrStore } from '../../zarr/core.ts'
import type {
  ScientificAxisCoordinates,
  ScientificAxisDescriptor,
  ScientificAxisKind,
} from '../dataset.ts'
import { readRasterSample } from '../samples.ts'
import type { AstroZarrLimits } from './astro-zarr.ts'

const skyPairs = [
  ['ra', 'dec'],
  ['right_ascension', 'declination'],
  ['l', 'm'],
  ['glon', 'glat'],
] as const

const axisKind = (name: string): ScientificAxisKind => {
  const lower = name.toLowerCase()
  if (skyPairs.some(([x, y]) => lower === x || lower === y)) return 'space'
  if (['frequency', 'freq', 'wavelength', 'wave', 'velocity', 'energy'].includes(lower)) {
    return 'spectral'
  }
  if (lower === 'time' || lower === 'mjd') return 'time'
  if (lower === 'polarization' || lower === 'stokes') return 'channel'
  return 'other'
}

export const arrayUnit = (array: ZarrArrayMetadata): string | undefined => {
  const { units, scale_factor, add_offset, _Unsigned } = array.attributes
  if (scale_factor !== undefined || add_offset !== undefined || _Unsigned !== undefined) {
    throw unsupportedOperation(`Astronomy Zarr packed values in ${array.path} are unsupported`)
  }
  // Older radio images may use a one-element vector for a scalar unit.
  const unit: unknown = Array.isArray(units) && units.length === 1 ? units[0] : units
  if (unit === undefined || unit === '' || unit === null) return undefined
  if (typeof unit !== 'string') throw invalidInput(`Astronomy Zarr ${array.path} units are invalid`)
  return unit
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * XRADIO Stokes and receptor products occupy one or two UTF-32 code points.
 * An unsigned integer of the same byte width lets the standard chunk pipeline
 * preserve the complete element, including its padding and shuffle boundaries.
 */
const polarizationVector = async (
  store: ZarrStore,
  path: string,
  key: string,
  signal?: AbortSignal,
): Promise<ZarrArrayMetadata | undefined> => {
  const raw = await store.readJson(key, signal)
  if (!isRecord(raw) || raw.zarr_format !== store.format) {
    throw invalidInput('Astronomy Zarr polarization metadata is invalid')
  }
  let array: ZarrArrayMetadata
  if (store.format === 2) {
    if (typeof raw.dtype !== 'string' || !/^[<>]U[12]$/u.test(raw.dtype)) return undefined
    const attributes = await store.readJson(`${path}/.zattrs`, signal)
    if (
      !isRecord(attributes) ||
      !Array.isArray(attributes._ARRAY_DIMENSIONS) ||
      attributes._ARRAY_DIMENSIONS.length !== 1 ||
      typeof attributes._ARRAY_DIMENSIONS[0] !== 'string'
    ) {
      throw invalidInput('Astronomy Zarr polarization requires one named dimension')
    }
    const dtype = `${raw.dtype[0]}u${raw.dtype.endsWith('1') ? 4 : 8}`
    const parsed = parseZarrArrayMetadata({ ...raw, dtype, fill_value: 0 }, path)
    array = { ...parsed, attributes, dimensionNames: [attributes._ARRAY_DIMENSIONS[0]] }
  } else {
    const type = raw.data_type
    if (!isRecord(type) || type.name !== 'fixed_length_utf32') return undefined
    const width = isRecord(type.configuration) ? type.configuration.length_bytes : undefined
    if (width !== 4 && width !== 8) {
      throw unsupportedOperation(
        'Astronomy Zarr polarization labels must have one or two characters',
      )
    }
    array = parseZarrArrayMetadata(
      {
        ...raw,
        data_type: width === 4 ? 'uint32' : 'uint64',
        fill_value: 0,
      },
      path,
    )
  }
  if (raw.fill_value !== null && raw.fill_value !== '') {
    throw unsupportedOperation('Astronomy Zarr nonempty polarization fill is unsupported')
  }
  return array
}

const coordinateValues = (
  bytes: Uint8Array,
  array: ZarrArrayMetadata,
  labels: boolean,
): ScientificAxisCoordinates => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const width = rasterSampleBytes(array.dataType)
  if (labels) {
    // Canonicalizing a little-endian U2 element reverses both 32-bit code points together.
    const swap = width === 8 && array.endian === 'little'
    const values: string[] = []
    for (let i = 0; i < bytes.length; i += width) {
      const first = view.getUint32(i + (swap ? 4 : 0))
      const second = width === 8 ? view.getUint32(i + (swap ? 0 : 4)) : 0
      if (first < 33 || first > 126 || (second !== 0 && (second < 33 || second > 126))) {
        throw invalidInput('Astronomy Zarr polarization labels must be nonempty ASCII')
      }
      values.push(second === 0 ? String.fromCharCode(first) : String.fromCharCode(first, second))
    }
    return { type: 'labels', values }
  }
  const values: number[] = []
  for (let i = 0; i < bytes.length; i += width) {
    const value = readRasterSample(bytes, view, i, array.dataType)
    if (!Number.isFinite(value)) {
      throw invalidInput(`Astronomy Zarr ${array.path} coordinates must be finite`)
    }
    values.push(value)
  }
  return { type: 'lookup', values }
}

export const readSkyAxes = async (
  store: ZarrStore,
  image: ZarrArrayMetadata,
  limits: Readonly<AstroZarrLimits>,
  signal?: AbortSignal,
) => {
  const names = image.dimensionNames
  if (names === undefined || names.some((name) => name === null)) {
    throw unsupportedOperation('Astronomy Zarr requires named xarray dimensions')
  }
  const lower = new Set(names.map((name) => name?.toLowerCase()))
  if (!skyPairs.some(([x, y]) => lower.has(x) && lower.has(y))) {
    throw unsupportedOperation('Astronomy Zarr requires a recognized pair of sky dimensions')
  }
  if (lower.size !== names.length || image.shape.includes(0)) {
    throw invalidInput('Astronomy Zarr requires distinct nonempty dimensions')
  }
  const axes: ScientificAxisDescriptor[] = []
  const metadataPaths: string[] = []
  const attributes = new Map<string, Readonly<Record<string, unknown>>>()
  const prefix = image.path.slice(0, image.path.lastIndexOf('/') + 1)
  let remaining = limits.maxCoordinateValues
  let remainingChunks = limits.maxCoordinateChunks
  for (const [index, id] of names.entries()) {
    throwIfAborted(signal)
    if (id === null || !/^[a-z][a-z0-9_-]*$/iu.test(id)) {
      throw unsupportedOperation('Astronomy Zarr requires simple coordinate names')
    }
    const length = image.shape[index] ?? 0
    const kind = axisKind(id)
    const path = `${prefix}${id}`
    const key = `${path}/${store.format === 2 ? '.zarray' : 'zarr.json'}`
    const resource = await store.resolve(key, signal)
    if (resource === undefined) {
      axes.push({ id, name: id, length, kind, coordinates: { type: 'index' } })
      continue
    }
    const labels =
      kind === 'channel' ? await polarizationVector(store, path, key, signal) : undefined
    const vector = labels ?? (await store.openArray(path, signal))
    if (
      vector.shape.length !== 1 ||
      vector.shape[0] !== length ||
      vector.dimensionNames?.[0] !== id
    ) {
      throw invalidInput(`Astronomy Zarr coordinate ${id} must match its dimension`)
    }
    const unit = arrayUnit(vector)
    remaining -= length
    remainingChunks -= Math.ceil(length / (vector.chunkShape[0] ?? 1))
    if (remaining < 0 || remainingChunks < 0) {
      throw limitExceeded('Astronomy Zarr coordinate vectors exceed the configured limits')
    }
    const data = await store.readRegion(vector, [0], [length], signal)
    throwIfAborted(signal)
    const coordinates = coordinateValues(data, vector, labels !== undefined)
    metadataPaths.push(key)
    if (store.format === 2) metadataPaths.push(`${path}/.zattrs`)
    attributes.set(id, vector.attributes)
    axes.push({
      id,
      name: typeof vector.attributes.long_name === 'string' ? vector.attributes.long_name : id,
      length,
      kind,
      coordinates,
      ...(unit === undefined ? {} : { unit }),
      calibration: { kind: 'embedded', resourceId: resource.id, locator: path },
    })
  }
  return { axes, metadataPaths, coordinateAttributes: Object.fromEntries(attributes) }
}

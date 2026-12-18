import type { AbortOptions } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import type { ScientificAxisDescriptor } from '../dataset.ts'
import { normalizeScientificRelativeName } from '../reader.ts'
import { readRasterSample } from '../samples.ts'
import { hdf5IntegerAttributeValue, hdf5StringAttributeValue } from './hdf5-attributes.ts'
import type { Hdf5File } from './hdf5-file.ts'
import { hdf5SampleType } from './hdf5-raster.ts'
import { attributeMap } from './hdf5-reader.ts'

const detector = '/entry/instrument/detector'
const dataGroup = '/entry/data'
export const eigerMarker = /\beiger2?\b/i

export const detectorScalar = async (file: Hdf5File, name: string, options: AbortOptions) => {
  const path = `${detector}/${name}`
  const object = await file.get(path, options)
  if (!object) return undefined
  if (object.kind !== 'dataset') throw invalidInput(`Invalid EIGER field ${name}`)
  const { datatype, dataspace } = object.metadata
  if (dataspace.elementCount !== 1 || (datatype.kind !== 'float' && datatype.kind !== 'integer')) {
    throw unsupportedOperation(`EIGER ${name} requires one numeric value`)
  }
  const units = (await attributeMap(file, path, ['units'], options)).get('units')
  const unit = units && hdf5StringAttributeValue(units)
  const selection = { start: dataspace.dimensions.map(() => 0), shape: dataspace.dimensions }
  for await (const { data } of file.readDataset(path, selection, options)) {
    const bytes = datatype.byteOrder === 'little-endian' ? data.slice().reverse() : data
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const value = readRasterSample(bytes, view, 0, hdf5SampleType(datatype))
    if (!Number.isFinite(value)) throw invalidInput(`Invalid EIGER ${name}`)
    return { value, ...(unit ? { unit } : {}) }
  }
  throw invalidInput(`Missing EIGER ${name} value`)
}

type DetectorFields = Record<string, { value: number; unit?: string }>

export const eigerSpatialAxis = (
  fields: DetectorFields,
  resourceId: string,
  id: 'y' | 'x',
  length: number,
): ScientificAxisDescriptor => {
  const key = `${id}_pixel_size`
  const size = fields[key]
  const pixels = fields[`detectorSpecific/${id}_pixels_in_detector`]
  if (pixels && pixels.value !== length)
    throw invalidInput(`EIGER ${id} dimension disagrees with the master`)
  if (!size?.unit) return { id, length, kind: 'space', coordinates: { type: 'index' } }
  if (size.value <= 0) throw invalidInput(`Invalid EIGER ${key}`)
  return {
    id,
    length,
    kind: 'space',
    unit: size.unit,
    coordinates: { type: 'linear', origin: 0, step: size.value },
    calibration: {
      kind: 'embedded',
      resourceId,
      locator: `${detector}/${key}`,
      note: 'Distance from the first pixel along the detector axis.',
    },
  }
}

export const readEigerMaster = async (file: Hdf5File, options: AbortOptions) => {
  for (const [path, expected] of [
    ['/entry', 'NXentry'],
    [dataGroup, 'NXdata'],
    [detector, 'NXdetector'],
  ] as const) {
    const cls = (await attributeMap(file, path, ['NX_class'], options)).get('NX_class')
    if (!cls || hdf5StringAttributeValue(cls) !== expected) {
      throw invalidInput(`EIGER master requires ${expected} at ${path}`)
    }
  }
  const strings = { ...options, maxStringBytes: 4096 }
  const definition = await file.readScalarString('/entry/definition', strings)
  if (definition !== undefined && definition !== 'NXmx')
    throw unsupportedOperation('Unsupported EIGER entry definition')
  const description = await file.readScalarString(`${detector}/description`, strings)
  if (!description || !eigerMarker.test(description))
    throw invalidInput('Missing EIGER detector description')
  const fields: DetectorFields = {}
  for (const key of [
    'x_pixel_size',
    'y_pixel_size',
    'beam_center_x',
    'beam_center_y',
    'detector_distance',
    'count_time',
    'detectorSpecific/x_pixels_in_detector',
    'detectorSpecific/y_pixels_in_detector',
  ]) {
    const field = await detectorScalar(file, key, options)
    if (field) fields[key] = field
  }

  // Read numbered acquisition files directly. Some NXmx masters also expose
  // a virtual signal called "data", which can apply a different mapping.
  const links = (await file.list(dataGroup, options))
    .filter(({ name }) => name.startsWith('data_'))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  if (!links.length) throw unsupportedOperation('No numbered EIGER data files')
  if (links.length > 1024) throw limitExceeded('EIGER master exceeds 1024 segments')
  const seen = new Set<string>()
  const segments = links.map((link, index) => {
    if (link.name !== `data_${String(index + 1).padStart(6, '0')}`)
      throw invalidInput('Expected consecutive EIGER data links starting at data_000001')
    if (link.kind !== 'external' || (link.target !== '/entry/data/data' && link.target !== '/data'))
      throw unsupportedOperation(`Unsupported EIGER data link ${link.name}`)
    const filename = normalizeScientificRelativeName(link.filename)
    if (!/\.h(?:df)?5$/i.test(filename) || /[:?#%]/.test(filename) || seen.has(filename))
      throw invalidInput('Invalid or repeated EIGER data filename')
    seen.add(filename)
    return { name: link.name, path: link.target, filename }
  })
  return { description, definition, fields, segments }
}

export const readEigerSegment = async (file: Hdf5File, path: string, options: AbortOptions) => {
  const object = await file.get(path, options)
  if (object?.kind !== 'dataset') throw invalidInput(`Missing EIGER frame array at ${path}`)
  const { datatype, dataspace } = object.metadata
  const [frames, height, width] = dataspace.dimensions
  if (
    dataspace.rank !== 3 ||
    !frames ||
    !height ||
    !width ||
    datatype.kind !== 'integer' ||
    datatype.signed ||
    datatype.byteLength > 4
  )
    throw unsupportedOperation('EIGER frames must be unsigned 8, 16 or 32-bit frame/Y/X arrays')
  const sampleType = hdf5SampleType(datatype)
  const attrs = await attributeMap(file, path, ['image_nr_low', 'image_nr_high'], options)
  const low = attrs.get('image_nr_low')
  const high = attrs.get('image_nr_high')
  const first = low && Number(hdf5IntegerAttributeValue(low))
  const last = high && Number(hdf5IntegerAttributeValue(high))
  if (
    (first !== undefined || last !== undefined) &&
    (first === undefined ||
      last === undefined ||
      !Number.isSafeInteger(first) ||
      !Number.isSafeInteger(last) ||
      first < 0 ||
      last - first !== frames - 1)
  )
    throw invalidInput('EIGER image numbers disagree with the frame count')
  return { file, path, datatype, sampleType, frames, height, width, first, last }
}

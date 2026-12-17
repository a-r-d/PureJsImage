import type { AbortOptions } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import type { ScientificAxisDescriptor } from '../dataset.ts'
import {
  hdf5FloatAttributeValue,
  hdf5IntegerAttributeValue,
  hdf5StringAttributeValue,
  type Hdf5Attribute,
} from './hdf5-attributes.ts'
import type { Hdf5File } from './hdf5-file.ts'
import { attributeMap } from './hdf5-reader.ts'

type Attributes = ReadonlyMap<string, Hdf5Attribute>

const text = (attrs: Attributes, key: string) => {
  const attr = attrs.get(key)
  const value = attr && hdf5StringAttributeValue(attr)
  if (!value || value.length > 1024) throw invalidInput(`Invalid ODIM_H5 ${key}`)
  return value
}
const numeric = (attrs: Attributes, key: string) => {
  const attr = attrs.get(key)
  if (!attr) throw invalidInput(`Missing ODIM_H5 ${key}`)
  const value =
    attr.datatype.kind === 'integer'
      ? Number(hdf5IntegerAttributeValue(attr))
      : hdf5FloatAttributeValue(attr)
  if (!Number.isFinite(value)) throw invalidInput(`Invalid ODIM_H5 ${key}`)
  return value
}

export const odimGroups = async (
  file: Hdf5File,
  path: string,
  prefix: 'dataset' | 'data',
  options: AbortOptions,
) => {
  const names = (await file.list(path, options))
    .filter(({ name }) => name.startsWith(prefix) && /^\d+$/.test(name.slice(prefix.length)))
    .map(({ name }) => name)
    .sort((a, b) => Number(a.slice(prefix.length)) - Number(b.slice(prefix.length)))
  if (names.length > 1024) throw limitExceeded('ODIM_H5 exceeds 1024 groups')
  if (!names.length || names.some((name, i) => name !== prefix + (i + 1)))
    throw invalidInput(`Expected consecutive ODIM_H5 ${prefix} groups at ${path}`)
  return names
}

export const odimSite = async (file: Hdf5File, options: AbortOptions) => {
  const root = await attributeMap(file, '/', ['Conventions'], options)
  const conventions = text(root, 'Conventions')
  const what = await attributeMap(file, '/what', ['object', 'source', 'date', 'time'], options)
  const object = text(what, 'object')
  if (!/^ODIM_H5\/V2_[234]$/.test(conventions) || (object !== 'PVOL' && object !== 'SCAN'))
    throw unsupportedOperation('Expected ODIM_H5 2.2 to 2.4 PVOL or SCAN data')
  const where = await attributeMap(file, '/where', ['lat', 'lon', 'height'], options)
  const lat = numeric(where, 'lat')
  const lon = numeric(where, 'lon')
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180)
    throw invalidInput('Invalid ODIM_H5 site coordinates')
  return {
    object,
    conventions,
    lat,
    lon,
    height: numeric(where, 'height'),
    source: text(what, 'source'),
    date: text(what, 'date'),
    time: text(what, 'time'),
  }
}

const angles = (attr: Hdf5Attribute, nrays: number) => {
  const { datatype, dataspace, data } = attr
  if (
    dataspace.rank !== 1 ||
    dataspace.elementCount !== nrays ||
    datatype.kind !== 'float' ||
    (datatype.byteLength !== 4 && datatype.byteLength !== 8)
  )
    throw invalidInput(`Invalid ODIM_H5 ${attr.name} ray array`)
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const little = datatype.byteOrder === 'little-endian'
  const out: number[] = []
  for (let i = 0; i < nrays; i++) {
    const angle =
      datatype.byteLength === 4 ? view.getFloat32(i * 4, little) : view.getFloat64(i * 8, little)
    if (!Number.isFinite(angle) || Math.abs(angle) > 360)
      throw invalidInput('Invalid ODIM_H5 ray angle')
    out[i] = angle
  }
  return out
}

const azimuthAxis = (
  how: Attributes,
  nrays: number,
  resourceId: string,
  path: string,
): { axis: ScientificAxisDescriptor; bounds?: { startazA: number[]; stopazA: number[] } } => {
  const start = how.get('startazA')
  const stop = how.get('stopazA')
  const base = { id: 'azimuth', kind: 'angle', unit: 'deg', length: nrays } as const
  if (start || stop) {
    if (!start || !stop) throw invalidInput('ODIM_H5 requires paired startazA and stopazA arrays')
    const from = angles(start, nrays)
    const to = angles(stop, nrays)
    const values: number[] = []
    for (let i = 0; i < nrays; i++) {
      const first = from[i] ?? 0
      // Follow the short arc through north in either rotation direction.
      const arc = (((to[i] ?? 0) - first + 900) % 360) - 180
      if (!arc || arc === -180) throw invalidInput('Ambiguous ODIM_H5 ray bounds')
      values.push((first + arc / 2 + 720) % 360)
    }
    return {
      bounds: { startazA: from, stopazA: to },
      axis: {
        ...base,
        coordinates: { type: 'lookup', values },
        calibration: {
          kind: 'derived',
          resourceId,
          locator: `${path}/how`,
          formula: 'Circular midpoint of startazA and stopazA',
        },
      },
    }
  }
  // a1gate identifies the first ray acquired, not a rotation of the data.
  const astart = how.has('astart') ? numeric(how, 'astart') : 0
  if (Math.abs(astart) > 360) throw invalidInput('Invalid ODIM_H5 astart')
  const step = 360 / nrays
  return {
    axis: {
      ...base,
      coordinates: { type: 'linear', origin: astart + step / 2, step },
      calibration: {
        kind: how.has('astart') ? 'derived' : 'format-default',
        resourceId,
        locator: how.has('astart') ? `${path}/how@astart` : `${path}/where@nrays`,
        formula: 'astart + (ray + 0.5) × 360 / nrays',
      },
    },
  }
}

export const odimSweep = async (
  file: Hdf5File,
  path: string,
  resourceId: string,
  conventions: string,
  options: AbortOptions,
) => {
  const what = await attributeMap(
    file,
    `${path}/what`,
    ['product', 'startdate', 'starttime', 'enddate', 'endtime'],
    options,
  )
  const product = text(what, 'product')
  if (product !== 'SCAN') throw unsupportedOperation('ODIM_H5 requires polar SCAN sweeps')
  const where = await attributeMap(
    file,
    `${path}/where`,
    ['elangle', 'a1gate', 'rstart', 'rscale', 'nbins', 'nrays'],
    options,
  )
  const nrays = numeric(where, 'nrays')
  const nbins = numeric(where, 'nbins')
  const a1gate = numeric(where, 'a1gate')
  const elangle = numeric(where, 'elangle')
  const rstart = numeric(where, 'rstart')
  const rscale = numeric(where, 'rscale')
  // ODIM 2.4 switched rstart from kilometres to metres. rscale is always in metres.
  const rstartUnit = conventions === 'ODIM_H5/V2_4' ? 'm' : 'km'
  const startRangeMetres = rstart * (rstartUnit === 'm' ? 1 : 1000)
  if (
    !Number.isSafeInteger(nrays) ||
    nrays < 1 ||
    !Number.isSafeInteger(nbins) ||
    nbins < 1 ||
    !Number.isInteger(a1gate) ||
    a1gate < 0 ||
    a1gate >= nrays ||
    Math.abs(elangle) > 90 ||
    rstart < 0 ||
    rscale <= 0 ||
    !Number.isFinite(startRangeMetres + nbins * rscale)
  )
    throw invalidInput('Invalid ODIM_H5 sweep geometry')
  if (nrays > 16384) throw limitExceeded('ODIM_H5 exceeds 16384 rays per sweep')
  const how = await attributeMap(file, `${path}/how`, ['astart', 'startazA', 'stopazA'], options)
  const range: ScientificAxisDescriptor = {
    id: 'range',
    kind: 'space',
    unit: 'm',
    length: nbins,
    coordinates: { type: 'linear', origin: startRangeMetres + rscale / 2, step: rscale },
    calibration: {
      kind: 'derived',
      resourceId,
      locator: `${path}/where`,
      formula: 'startRangeMetres + (bin + 0.5) × rscale',
    },
  }
  const { axis: azimuth, bounds } = azimuthAxis(how, nrays, resourceId, path)
  const times: Record<string, string> = {}
  for (const key of ['startdate', 'starttime', 'enddate', 'endtime'])
    if (what.has(key)) times[key] = text(what, key)
  return {
    axes: [azimuth, range],
    metadata: {
      product,
      elangle,
      nrays,
      nbins,
      a1gate,
      rstart,
      rstartUnit,
      rscale,
      startRangeMetres,
      ...times,
      ...bounds,
      ...(how.has('astart') ? { astart: numeric(how, 'astart') } : {}),
    },
  }
}

export const odimPacking = async (
  file: Hdf5File,
  path: string,
  maximum: number,
  options: AbortOptions,
) => {
  const attrs = await attributeMap(
    file,
    `${path}/what`,
    ['quantity', 'gain', 'offset', 'nodata', 'undetect'],
    options,
  )
  const quantity = text(attrs, 'quantity')
  const gain = numeric(attrs, 'gain')
  const offset = numeric(attrs, 'offset')
  const nodata = numeric(attrs, 'nodata')
  const undetect = numeric(attrs, 'undetect')
  if (
    !gain ||
    !Number.isFinite(gain * maximum + offset) ||
    !Number.isInteger(nodata) ||
    nodata < 0 ||
    nodata > maximum ||
    !Number.isInteger(undetect) ||
    undetect < 0 ||
    undetect > maximum
  )
    throw invalidInput(`Invalid ODIM_H5 ${quantity} packing`)
  return { quantity, gain, offset, nodata, undetect }
}

import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import type { RasterSampleType } from '../../raster.ts'
import { normalizeScientificDatasetDescriptor } from '../dataset.ts'
import { readRasterSample } from '../samples.ts'
import { hdf5StringAttributeValue } from './hdf5-attributes.ts'
import type { Hdf5DatasetObject, Hdf5File } from './hdf5-file.ts'
import { Hdf5ScientificDataset, hdf5SampleType } from './hdf5-raster.ts'
import { attributeMap } from './hdf5-reader.ts'

interface Dimension {
  name: string
  length: number
  unlimited: boolean
}

// These writers store the netCDF default sentinel in the HDF5 creation
// properties even when there is no _FillValue attribute on the variable.
const defaults: Partial<Record<RasterSampleType, number>> = {
  int8: -127,
  int16: -32767,
  int32: -2147483647,
  float32: 9.969209968386869e36,
  float64: 9.969209968386869e36,
}

function pixelArray(file: Hdf5File, object: Hdf5DatasetObject, dims: Dimension[]) {
  const { path, metadata } = object
  const { datatype, dataspace, layout, fillValue, filterPipeline } = metadata
  const records = dims[0]?.unlimited
  if (
    filterPipeline ||
    (records
      ? layout.kind !== 'chunked' ||
        layout.index.kind !== 'btree-v1' ||
        layout.index.address === undefined ||
        layout.chunkDimensions.some((n, i) => n !== (i === 0 ? 1 : dataspace.dimensions[i]))
      : layout.kind !== 'contiguous' || layout.address === undefined)
  )
    throw unsupportedOperation('Unsupported legacy NetCDF-4 storage layout')
  if (
    (datatype.kind !== 'float' && datatype.kind !== 'integer') ||
    datatype.byteOrder !== 'little-endian'
  )
    throw unsupportedOperation('Expected little-endian legacy NetCDF-4 samples')
  const sampleType = hdf5SampleType(datatype)
  const value = fillValue.value
  if (
    !value ||
    fillValue.status !== 'defined' ||
    fillValue.writeTime === 'never' ||
    defaults[sampleType] === undefined
  )
    throw unsupportedOperation('Unsupported legacy NetCDF-4 sample type or fill policy')
  const bytes = value.slice().reverse()
  const noDataValue = readRasterSample(bytes, new DataView(bytes.buffer), 0, sampleType)
  if (noDataValue !== defaults[sampleType])
    throw unsupportedOperation('Expected a default netCDF fill value')

  // One scale can occur more than once. Keep its name on each occurrence
  // and make each selectable ID unique, preserving the storage order.
  const axes = dims.map(({ name, length }, i) => ({
    id: dims.some((dim, j) => dim.name === name && j !== i) ? `${name}#${i}` : name,
    name,
    length,
    kind: 'index' as const,
    coordinates: { type: 'index' as const },
  }))
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes,
    sampleType,
    noDataValue,
    components: [{ id: 'value', kind: 'scalar' }],
    metadata: {
      netcdf4: {
        path,
        dimensions: dims.map(({ name, unlimited }) => ({ scale: `/${name}`, unlimited })),
      },
    },
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'any-axis-pair' },
      seriesReads: { kind: 'any-axis' },
    },
  })
  const id = path.slice(1)
  return {
    id,
    name: id,
    dataset: new Hdf5ScientificDataset(file, [path], datatype, descriptor, 268435456),
  }
}

function resolveDimensions(
  object: Hdf5DatasetObject,
  refs: readonly bigint[],
  scales: ReadonlyMap<bigint, Dimension>,
) {
  const { dataspace } = object.metadata
  // The empty unlimited scale carries no length. All linked variables,
  // including vectors and strings, must agree on the stored record count.
  return refs.map((ref, i) => {
    const dim = scales.get(ref)
    const length = dataspace.dimensions[i]
    const maximum = dataspace.maximumDimensions[i]
    if (
      !dim ||
      !length ||
      (dim.unlimited ? i !== 0 || maximum !== 'unlimited' : maximum !== length)
    )
      throw invalidInput('Invalid legacy NetCDF-4 dimension reference')
    if (dim.unlimited && !dim.length) dim.length = length
    if (length !== dim.length)
      throw unsupportedOperation('Inconsistent legacy NetCDF-4 dimension lengths')
    return dim
  })
}

// Request the explicit DIMENSION_LIST decoder. Reject array metadata that
// would require coordinate, packing or missing-value rules outside this profile.
const linkAttributes = ['CLASS', 'NAME', 'DIMENSION_LIST', '_Netcdf4Coordinates', '_Netcdf4Dimid']
const arrayAttributes = [
  ...linkAttributes,
  '_FillValue',
  '_Unsigned',
  'missing_value',
  'scale_factor',
  'add_offset',
  'valid_min',
  'valid_max',
  'valid_range',
  'coordinates',
  'grid_mapping',
  'units',
]

// Pre-_NCProperties files have no reliable signature beyond HDF5. Only
// accept flat, fully linked variables with netCDF placeholder scales.
export async function legacyNetcdf4Arrays(file: Hdf5File, options: AbortOptions) {
  const children = await file.list('/', options)
  if (children.length > 16384) throw limitExceeded('NetCDF-4 enumeration exceeds 16384 links')
  const seen = new Set<bigint>()
  const scales = new Map<bigint, Dimension>()
  const variables = []
  let record: Dimension | undefined
  for (const child of children) {
    throwIfAborted(options.signal)
    if (child.name.length > 255) throw limitExceeded('Legacy NetCDF-4 name exceeds 255 characters')
    if (
      child.kind !== 'hard' ||
      !/^[A-Za-z_][\w.-]*$/u.test(child.name) ||
      child.name.startsWith('_nc4_non_coord_')
    )
      throw unsupportedOperation('Expected simple legacy NetCDF-4 root names')
    const object = await file.get(`/${child.name}`, options)
    if (object?.kind !== 'dataset' || seen.has(object.address))
      throw unsupportedOperation('Legacy NetCDF-4 requires distinct root datasets')
    seen.add(object.address)
    const { dataspace } = object.metadata
    if (!dataspace.rank) continue
    const attrs = await attributeMap(
      file,
      object.path,
      dataspace.rank === 1 ? linkAttributes : arrayAttributes,
      options,
    )
    const marker = attrs.get('CLASS')
    if (marker) {
      const label = attrs.get('NAME')
      const match =
        label &&
        /^This is a netCDF dimension but not a netCDF variable\. +(\d+)$/u.exec(
          hdf5StringAttributeValue(label),
        )
      const length = dataspace.dimensions[0]
      const maximum = dataspace.maximumDimensions[0]
      const unlimited = maximum === 'unlimited'
      if (
        attrs.size !== 2 ||
        hdf5StringAttributeValue(marker) !== 'DIMENSION_SCALE' ||
        !match ||
        dataspace.rank !== 1 ||
        length === undefined ||
        Number(match[1]) !== length ||
        (unlimited ? record || length !== 0 : !length || length !== maximum)
      )
        throw unsupportedOperation(
          'Expected fixed netCDF placeholders and one empty unlimited scale',
        )
      const dim = { name: child.name, length, unlimited }
      scales.set(object.address, dim)
      if (unlimited) record = dim
    } else {
      const refs = attrs.get('DIMENSION_LIST')?.dimensionScales
      if (attrs.size > 1)
        throw unsupportedOperation('Unsupported legacy NetCDF-4 variable metadata')
      if (refs?.length !== dataspace.rank)
        throw unsupportedOperation('Legacy NetCDF-4 requires one dimension reference per axis')
      variables.push({ object, refs })
    }
  }
  if (!record) throw unsupportedOperation('Missing NetCDF-4 record dimension')
  const arrays = []
  for (const { object, refs } of variables) {
    throwIfAborted(options.signal)
    const { dataspace, datatype } = object.metadata
    const dims = resolveDimensions(object, refs, scales)
    if (dataspace.rank === 1 || datatype.kind === 'fixed-string') continue
    if (dataspace.rank > 3)
      throw unsupportedOperation('Legacy NetCDF-4 arrays require rank two or three')
    arrays.push(pixelArray(file, object, dims))
  }
  if (!record.length || !arrays.length) throw unsupportedOperation('No legacy NetCDF-4 record data')
  return arrays.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

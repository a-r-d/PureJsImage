import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded } from '../../errors.ts'
import { normalizeScientificDatasetDescriptor, type ScientificAxisDescriptor } from '../dataset.ts'
import { type Hdf5Attribute, hdf5StringAttributeValue } from '../formats/hdf5-attributes.ts'
import { type Hdf5File, openHdf5File } from '../formats/hdf5-file.ts'
import { Hdf5ScientificDataset } from '../formats/hdf5-raster.ts'
import { attributeMap } from '../formats/hdf5-reader.ts'
import { netcdf4CoordinateAxis, netcdf4VariableLayouts } from '../formats/netcdf4-cf.ts'
import { legacyNetcdf4Arrays } from '../formats/netcdf4-legacy.ts'
import type { ScientificOpenContext } from '../reader.ts'
import { netcdf4Reader } from './netcdf4.ts'

export const probeNetcdf4 = netcdf4Reader.probe

function stringValue(attrs: ReadonlyMap<string, Hdf5Attribute>, key: string) {
  const attr = attrs.get(key)
  return attr && hdf5StringAttributeValue(attr)
}

interface LinkedCoordinate {
  readonly axis: ScientificAxisDescriptor
  readonly path: string
  readonly scale: string
  readonly conflictingName?: string
}

// A Float32 vector on a regular grid need not have identical first differences.
// Require every stored center to round-trip. Never fit an irregular vector.
function regularAxis(axis: ScientificAxisDescriptor) {
  const coords = axis.coordinates
  if (coords.type === 'linear') return axis
  if (coords.type !== 'lookup' || axis.length < 2) return undefined
  const origin = coords.values[0]
  const last = coords.values[axis.length - 1]
  if (origin === undefined || last === undefined) return undefined
  const step = (last - origin) / (axis.length - 1)
  for (let i = 0; i < axis.length; i++)
    if (Math.fround(origin + i * step) !== coords.values[i]) return undefined
  return { ...axis, coordinates: { type: 'linear' as const, origin, step } }
}

// Old NetCDF writers use empty root dimension scales. A subgroup vector
// and the data variable must both reference the very same root object.
async function linkedCoordinates(
  file: Hdf5File,
  layouts: Awaited<ReturnType<typeof netcdf4VariableLayouts>>,
  resourceId: string,
  options: AbortOptions,
) {
  const coords = new Map<bigint, LinkedCoordinate | undefined>()
  let remaining = layouts.remaining
  for (const { id, dataset, axes, unit, packing, hasDimensionIds } of layouts.variables) {
    const name = id.slice(id.lastIndexOf('/') + 1)
    if (
      axes.length !== 1 ||
      hasDimensionIds ||
      id === `/${name}` ||
      !/^(lat|latitude|lon|longitude)$/u.test(name)
    )
      continue
    const attrs = await attributeMap(
      file,
      id,
      ['DIMENSION_LIST', 'units', 'long_name', 'standard_name', 'axis'],
      options,
    )
    const refs = attrs.get('DIMENSION_LIST')?.dimensionScales
    const address = refs?.[0]
    if (refs?.length !== 1 || address === undefined) continue
    const scale = `/${name}`
    const object = await file.get(scale, options)
    if (object?.kind !== 'dataset' || object.address !== address) continue
    const duplicate = coords.has(address)
    coords.set(address, undefined)
    if (duplicate || packing || dataset.descriptor.sampleType !== 'float32') continue
    const marker = await attributeMap(file, scale, ['CLASS', 'NAME'], options)
    if (
      stringValue(marker, 'CLASS') !== 'DIMENSION_SCALE' ||
      !stringValue(marker, 'NAME')?.startsWith(
        'This is a netCDF dimension but not a netCDF variable',
      ) ||
      object.metadata.dataspace.rank !== 1 ||
      object.metadata.dataspace.dimensions[0] !== axes[0]?.length
    )
      continue
    const latitude = name.startsWith('lat')
    const role = latitude ? 'latitude' : 'longitude'
    const kind = stringValue(attrs, 'axis')
    const standard = stringValue(attrs, 'standard_name')
    if (
      unit !== (latitude ? 'degrees_north' : 'degrees_east') ||
      (kind !== undefined && kind !== (latitude ? 'Y' : 'X'))
    )
      continue
    // Some producers label both vectors longitude. Require corroborating
    // long_name as well as the scale name and units, and report the conflict.
    const conflict = standard !== undefined && standard !== role
    if (
      conflict &&
      !(latitude && standard === 'longitude' && stringValue(attrs, 'long_name') === role)
    )
      continue
    remaining -= object.metadata.dataspace.elementCount
    if (remaining < 0) throw limitExceeded('NetCDF-4 coordinate data exceeds maxCoordinateValues')
    const axis = regularAxis(
      await netcdf4CoordinateAxis(dataset, id, resourceId, attrs, packing, options),
    )
    if (axis?.coordinates.type !== 'linear') continue
    const { origin, step } = axis.coordinates
    const end = origin + (axis.length - 1) * step
    if (latitude && (Math.abs(origin) > 90 || Math.abs(end) > 90)) continue
    coords.set(address, {
      axis,
      path: id,
      scale,
      ...(conflict ? { conflictingName: standard } : {}),
    })
  }
  return coords
}

async function groupMappingPath(
  file: Hdf5File,
  group: string,
  name: string,
  options: AbortOptions,
) {
  // A local variable shadows a parent mapping, even if the local one is invalid.
  for (let scope = group; ; scope = scope.slice(0, scope.lastIndexOf('/'))) {
    const path = `${scope}/${name}`
    const object = await file.get(path, options)
    if (object)
      return object.kind === 'dataset' && object.metadata.dataspace.rank === 0 ? path : undefined
    if (!scope) return undefined
  }
}

// Reuse the dimension-scale checks from the scientific CF reader. Keep the
// variable in its stored type and apply CF unpacking only to coordinates.
export async function openNetcdf4NativeVariables(context: Readonly<ScientificOpenContext>) {
  throwIfAborted(context.signal)
  const { primary } = context
  const options = context.signal ? { signal: context.signal } : {}
  const file = await openHdf5File(primary.source, options)
  try {
    const root = await attributeMap(file, '/', ['_NCProperties'], options)
    if (!root.has('_NCProperties')) {
      const pixelArrays = await legacyNetcdf4Arrays(file, options)
      return { variables: [], pixelArrays, close: () => file.close() }
    }
    const layouts = await netcdf4VariableLayouts(file, primary.id, 65536, options)
    const linked = await linkedCoordinates(file, layouts, primary.id, options)
    const variables = []
    for (const {
      id: path,
      axes,
      dataset: raw,
      unit,
      packing,
      hasDimensionIds,
    } of layouts.variables) {
      if (
        axes.length < 2 ||
        raw.descriptor.components.length !== 1 ||
        (packing && packing.mask.size > 1)
      )
        continue
      const group = path.slice(0, path.lastIndexOf('/'))
      let links: readonly LinkedCoordinate[] | undefined
      if (group) {
        if (axes.length !== 2 || hasDimensionIds || !linked.size) continue
        const dims = await attributeMap(file, path, ['DIMENSION_LIST'], options)
        const refs = dims.get('DIMENSION_LIST')?.dimensionScales
        if (
          refs?.length !== 2 ||
          refs[0] === undefined ||
          refs[1] === undefined ||
          refs[0] === refs[1]
        )
          continue
        const a = linked.get(refs[0])
        const b = linked.get(refs[1])
        if (!a || !b || a.axis.length !== axes[0]?.length || b.axis.length !== axes[1]?.length)
          continue
        links = [a, b]
      } else if (
        !axes.every(
          (a) =>
            a.name &&
            a.calibration &&
            'kind' in a.calibration &&
            a.calibration.kind === 'embedded' &&
            a.calibration.locator === `/${a.name}`,
        ) ||
        new Set(axes.map((a) => a.name)).size !== axes.length
      )
        continue
      const attrs = await attributeMap(file, path, ['grid_mapping', 'coordinates'], options)
      const mapping = stringValue(attrs, 'grid_mapping')
      if (mapping && !/^[\w.-]+$/u.test(mapping)) continue
      let mappingPath = mapping ? `/${mapping}` : undefined
      if (group) {
        if (!mapping || mapping === '.' || mapping === '..' || attrs.has('coordinates')) continue
        mappingPath = await groupMappingPath(file, group, mapping, options)
      }
      const mappingAttrs = mappingPath
        ? await attributeMap(
            file,
            mappingPath,
            ['grid_mapping_name', 'crs_wkt', 'spatial_ref'],
            options,
          )
        : undefined
      const mappingName = mappingAttrs && stringValue(mappingAttrs, 'grid_mapping_name')
      if (group && mappingName !== 'latitude_longitude') continue
      const wkt =
        mappingAttrs &&
        (stringValue(mappingAttrs, 'crs_wkt') ?? stringValue(mappingAttrs, 'spatial_ref'))
      const object = await file.get(path, options)
      if (object?.kind !== 'dataset') throw invalidInput('Missing NetCDF-4 variable')
      const noData = packing?.mask.values().next().value
      const descriptor = normalizeScientificDatasetDescriptor({
        schemaVersion: 1,
        axes: (links?.map((link) => link.axis) ?? axes).map((a) => ({ ...a, id: a.name })),
        components: [{ id: 'value', kind: 'scalar', ...(unit ? { unit } : {}) }],
        sampleType: raw.descriptor.sampleType,
        ...(noData === undefined ? {} : { noDataValue: noData }),
        metadata: raw.descriptor.metadata,
        capabilities: {
          regionReads: true,
          resolutionLevels: false,
          planeReads: { kind: 'any-axis-pair' },
          seriesReads: { kind: 'any-axis' },
        },
      })
      const dataset = new Hdf5ScientificDataset(
        file,
        [path],
        object.metadata.datatype,
        descriptor,
        268435456,
      )
      variables.push({
        id: group ? path : path.slice(1),
        links,
        mappingPath,
        dataset,
        unit,
        noData,
        scale: packing?.scale,
        offset: packing?.offset,
        lower: packing?.lower,
        upper: packing?.upper,
        mapping,
        mappingName,
        wkt,
        coordinates: stringValue(attrs, 'coordinates'),
      })
    }
    return { variables, pixelArrays: [], close: () => file.close() }
  } catch (error) {
    file.close()
    throw error
  }
}

export { readNetcdf4Temperature } from '../formats/netcdf4-temperature.ts'

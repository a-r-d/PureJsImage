import { throwIfAborted } from '../../abort.ts'
import { invalidInput } from '../../errors.ts'
import { normalizeScientificDatasetDescriptor } from '../dataset.ts'
import { type Hdf5Attribute, hdf5StringAttributeValue } from '../formats/hdf5-attributes.ts'
import { openHdf5File } from '../formats/hdf5-file.ts'
import { Hdf5ScientificDataset } from '../formats/hdf5-raster.ts'
import { attributeMap } from '../formats/hdf5-reader.ts'
import { netcdf4VariableLayouts } from '../formats/netcdf4-cf.ts'
import type { ScientificOpenContext } from '../reader.ts'
import { netcdf4Reader } from './netcdf4.ts'

export const probeNetcdf4 = netcdf4Reader.probe

function stringValue(attrs: ReadonlyMap<string, Hdf5Attribute>, key: string) {
  const attr = attrs.get(key)
  return attr && hdf5StringAttributeValue(attr)
}

// Reuse the dimension-scale checks from the scientific CF reader. Keep the
// variable in its stored type and apply CF unpacking only to coordinates.
export async function openNetcdf4NativeVariables(context: Readonly<ScientificOpenContext>) {
  throwIfAborted(context.signal)
  const { primary } = context
  const options = context.signal ? { signal: context.signal } : {}
  const file = await openHdf5File(primary.source, options)
  try {
    const layouts = await netcdf4VariableLayouts(file, primary.id, 65536, options)
    const variables = []
    for (const { id: path, axes, dataset: raw, unit, packing } of layouts) {
      // This profile requires unambiguous dimension IDs in the root group.
      if (
        path.lastIndexOf('/') !== 0 ||
        axes.length < 2 ||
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
      if (raw.descriptor.components.length !== 1 || (packing && packing.mask.size > 1)) continue
      const attrs = await attributeMap(file, path, ['grid_mapping', 'coordinates'], options)
      const mapping = stringValue(attrs, 'grid_mapping')
      if (mapping && !/^[\w.-]+$/u.test(mapping)) continue
      const mappingAttrs = mapping
        ? await attributeMap(
            file,
            `/${mapping}`,
            ['grid_mapping_name', 'crs_wkt', 'spatial_ref'],
            options,
          )
        : undefined
      const mappingName = mappingAttrs && stringValue(mappingAttrs, 'grid_mapping_name')
      const wkt =
        mappingAttrs &&
        (stringValue(mappingAttrs, 'crs_wkt') ?? stringValue(mappingAttrs, 'spatial_ref'))
      const object = await file.get(path, options)
      if (object?.kind !== 'dataset') throw invalidInput('Missing NetCDF-4 variable')
      const noData = packing?.mask.values().next().value
      const descriptor = normalizeScientificDatasetDescriptor({
        schemaVersion: 1,
        axes: axes.map((a) => ({ ...a, id: a.name })),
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
        id: path.slice(1),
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
    return { variables, close: () => file.close() }
  } catch (error) {
    file.close()
    throw error
  }
}

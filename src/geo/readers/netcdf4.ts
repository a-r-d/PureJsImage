import { throwIfAborted } from '../../abort.ts'
import { invalidInput, unsupportedOperation } from '../../errors.ts'
import {
  normalizeScientificMetadataObject,
  type ScientificAxisDescriptor,
} from '../../scientific/dataset.ts'
import {
  arrayDocument,
  createScientificDatasetIdentity,
  identifyScientificDataset,
  type ScientificOpenContext,
  type ScientificReaderDescriptor,
} from '../../scientific/reader.ts'
import {
  openNetcdf4NativeVariables,
  probeHdf5Container,
  readNetcdf4Temperature,
} from '../../scientific/readers/netcdf4-bridge.ts'
import {
  type GeoAxisKind,
  type GeoPixelRegion,
  type GeoRasterDataset,
  geoRasterSchemaVersion,
  normalizeGeoSpatialReference,
} from '../contracts.ts'
import { geoCoordinateSystemTypeFromWkt } from '../crs.ts'
import type { GeoRasterReader } from './index.ts'
import { cfGridMappings } from './netcdf.ts'
import { createGeoDatasetFromScientific, satelliteWindow } from './shared.ts'

const descriptor: ScientificReaderDescriptor = Object.freeze({
  id: 'purejsimage/geo/netcdf4',
  version: '1.0.0',
  format: 'NetCDF-4 rectilinear CF grids',
  extensions: Object.freeze(['nc', 'nc4', 'netcdf']),
  mediaTypes: Object.freeze(['application/x-netcdf']),
  capabilities: Object.freeze({
    datasets: 'rectilinear-grids',
    pixelSpace: true,
    regionReads: true,
    remoteRangeReads: true,
  }),
})

function spatialRole(axis: ScientificAxisDescriptor) {
  if (axis.kind === 'time') return undefined
  const name = axis.id.toLowerCase()
  if (
    name === 'x' ||
    (/^(?:lon|longitude)$/u.test(name) && /^degrees?_(?:east|e)$/iu.test(axis.unit ?? ''))
  )
    return 'x'
  if (
    name === 'y' ||
    (/^(?:lat|latitude)$/u.test(name) && /^degrees?_(?:north|n)$/iu.test(axis.unit ?? ''))
  )
    return 'y'
  return undefined
}

const reader: GeoRasterReader = {
  descriptor,
  probe(context) {
    return probeHdf5Container(context, 'netcdf4', descriptor)
  },
  async open(context) {
    const file = await openNetcdf4NativeVariables(context)
    try {
      const entries = new Map<string, GeoRasterDataset>()
      for (const {
        id,
        dataset,
        unit,
        scale,
        offset,
        noData,
        lower,
        upper,
        mapping,
        mappingName,
        mappingPath,
        links,
        wkt,
        coordinates,
      } of file.variables) {
        throwIfAborted(context.signal)
        const { axes, sampleType } = dataset.descriptor
        const xs = axes.filter((a) => spatialRole(a) === 'x')
        const ys = axes.filter((a) => spatialRole(a) === 'y')
        const x = xs[0],
          y = ys[0]
        if (
          xs.length !== 1 ||
          ys.length !== 1 ||
          !x ||
          !y ||
          x.coordinates.type !== 'linear' ||
          y.coordinates.type !== 'linear'
        )
          continue
        // Never use a GDAL display transform to reorder samples. The coordinates
        // of the stored dimension scales locate the first node and each stride.
        const geographic =
          /^degrees?_(?:east|e)$/iu.test(x.unit ?? '') &&
          /^degrees?_(?:north|n)$/iu.test(y.unit ?? '')
        const definition = cfGridMappings.find((d) => d.name === mappingName)
        const crsType = wkt
          ? geoCoordinateSystemTypeFromWkt(wkt)
          : (definition?.coordinateSystemType ?? (geographic ? 'geographic' : 'unknown'))
        const authority = wkt?.match(
          /(?:ID|AUTHORITY)\s*\[\s*"([^"]+)"\s*,\s*"?(\d+)"?\s*\]\s*\]\s*$/iu,
        )
        if (links && crsType !== 'geographic') continue
        const conflict = links?.find((link) => link.conflictingName)
        const evidence = normalizeScientificMetadataObject({
          variable: id,
          ...(links
            ? {
                dimensions: links.map((link) => ({
                  scale: link.scale,
                  coordinate: link.path,
                  ...(link.conflictingName ? { standard_name: link.conflictingName } : {}),
                })),
                gridMappingPath: mappingPath,
              }
            : {}),
          xCoordinate: x.id,
          yCoordinate: y.id,
          ...(x.unit ? { xUnit: x.unit } : {}),
          ...(y.unit ? { yUnit: y.unit } : {}),
          ...(mapping ? { gridMapping: mapping } : {}),
          ...(mappingName ? { gridMappingName: mappingName } : {}),
          ...(wkt ? { originalWkt: wkt } : {}),
          ...(coordinates ? { coordinates } : {}),
          ...(lower !== undefined && Number.isFinite(lower) ? { valid_min: lower } : {}),
          ...(upper !== undefined && Number.isFinite(upper) ? { valid_max: upper } : {}),
        })
        const spatialReference = normalizeGeoSpatialReference({
          schemaVersion: geoRasterSchemaVersion,
          coordinateSystemType: crsType,
          formalAxes: [],
          ...(geographic
            ? { horizontalUnit: { name: 'degree', symbol: '°' } }
            : x.unit && x.unit === y.unit
              ? { horizontalUnit: { name: x.unit } }
              : {}),
          ...(authority?.[1] && authority[2]
            ? { authority: authority[1], code: authority[2] }
            : {}),
          ...(mappingName ? { name: mappingName } : {}),
          applicationAxes: { x: { name: x.id }, y: { name: y.id } },
          evidence: [
            {
              kind: 'embedded',
              sourceId: context.primary.id,
              locator: links ? id : `/${id}`,
              metadata: evidence,
            },
          ],
          state: crsType === 'unknown' ? 'unknown' : 'incomplete',
          confidence: crsType === 'unknown' ? 0 : 0.7,
          diagnostics: [
            {
              severity: 'warning',
              code: crsType === 'unknown' ? 'unknown-crs' : 'incomplete-crs',
              path: 'spatialReference',
              message:
                'Dimension scales locate sample points. Check the source CRS before reprojection.',
            },
          ],
        })
        const marker = Number.isNaN(noData) ? 'NaN' : noData
        const axisKinds: Record<string, GeoAxisKind> = {}
        for (const axis of axes) {
          if (axis !== x && axis !== y) axisKinds[axis.id] = axis.kind === 'time' ? 'time' : 'other'
        }
        identifyScientificDataset(
          dataset,
          await createScientificDatasetIdentity({
            reader: descriptor,
            datasetId: id,
            resources: [context.primary],
          }),
        )
        entries.set(
          id,
          createGeoDatasetFromScientific(dataset, {
            id,
            title: id,
            xAxisId: x.id,
            yAxisId: y.id,
            axisKinds,
            spatialReference,
            pixelToWorld: [
              x.coordinates.step,
              0,
              x.coordinates.origin,
              0,
              y.coordinates.step,
              y.coordinates.origin,
            ],
            pixelRegistration: 'pixel-is-point',
            ...(marker === undefined ? {} : { noData: { kind: 'scalar', value: marker } }),
            bands: [
              {
                sourceComponentIndex: 0,
                name: id,
                dataType: sampleType,
                colorInterpretation: 'undefined',
                categorical: false,
                ...(unit ? { unit } : {}),
                ...(scale === undefined ? {} : { scale }),
                ...(offset === undefined ? {} : { offset }),
                ...(marker === undefined ? {} : { noData: marker }),
                ...(lower !== undefined &&
                upper !== undefined &&
                Number.isFinite(lower) &&
                Number.isFinite(upper)
                  ? { validRange: [lower, upper] as const }
                  : {}),
              },
            ],
            sourceFormat: { id: 'netcdf4', name: descriptor.format },
            formatEvidence: evidence,
            ...(conflict
              ? {
                  diagnostics: [
                    {
                      code: 'netcdf-coordinate-name-conflict',
                      severity: 'warning',
                      path: conflict.path,
                      message:
                        'The latitude vector declares standard_name=longitude. Its dimension scale, long_name and degrees_north units identify latitude.',
                    },
                  ],
                }
              : {}),
          }),
        )
      }
      if (!entries.size && !file.pixelArrays.length)
        throw unsupportedOperation('NetCDF-4 requires distinct, regular X and Y dimension scales')
      const format = file.pixelArrays.length ? 'NetCDF-4 legacy record arrays' : descriptor.format
      return Object.freeze({
        reader: Object.freeze({ id: descriptor.id, version: descriptor.version }),
        format,
        metadata: normalizeScientificMetadataObject({ container: 'HDF5' }),
        ...(file.pixelArrays.length
          ? {
              pixelSpace: await arrayDocument(context, { ...descriptor, format }, file.pixelArrays),
            }
          : {}),
        datasets: Object.freeze(
          Array.from(entries, ([id, ds]) =>
            Object.freeze({
              id,
              name: id,
              descriptor: ds.descriptor,
              diagnostics: ds.descriptor.diagnostics,
            }),
          ),
        ),
        async openDataset(id: string, options?: { readonly signal?: AbortSignal }) {
          throwIfAborted(options?.signal ?? context.signal)
          const ds = entries.get(id)
          if (!ds) throw invalidInput('Unknown NetCDF-4 grid')
          return ds
        },
        close: file.close,
      })
    } catch (error) {
      file.close()
      throw error
    }
  },
}
export const geoNetCdf4Reader = Object.freeze(reader)

/** Read a native row/column window. GOES C13 is top-of-atmosphere brightness
 * temperature. Other supported profiles measure land surface temperature.
 * The validity mask excludes fill and out-of-range codes, without quality filtering. */
export async function readSatelliteTemperature(
  context: Readonly<ScientificOpenContext>,
  region: GeoPixelRegion,
) {
  return readNetcdf4Temperature(context, satelliteWindow(region))
}

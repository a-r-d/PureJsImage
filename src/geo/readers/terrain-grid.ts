import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded } from '../../errors.ts'
import { rasterSampleBytes } from '../../raster.ts'
import { normalizeScientificMetadataObject } from '../../scientific/dataset.ts'
import {
  createScientificDatasetIdentity,
  identifyScientificDataset,
  type ScientificOpenContext,
  type ScientificReaderDescriptor,
} from '../../scientific/reader.ts'
import { createContiguousArrayDataset } from '../../scientific/readers/interchange-shared.ts'
import { type ImageSource, MemorySource, readExactly } from '../../source.ts'
import {
  type GeoAffineTransform,
  type GeoBandDescriptor,
  type GeoPixelRegistration,
  type GeoSpatialReference,
  geoRasterSchemaVersion,
  normalizeGeoSpatialReference,
} from '../contracts.ts'
import type { GeoRasterReader } from './index.ts'
import { createGeoDatasetFromScientific } from './shared.ts'

type Datum = 'WGS 84' | 'WGS 72' | 'Tokyo'
const datumCodes = { 'WGS 84': 4326, 'WGS 72': 4322, Tokyo: 4301 }
export function gridReference(
  sourceId: string,
  format: string,
  datum?: Datum | 'geographic',
): GeoSpatialReference {
  const evidence = [{ kind: 'derived' as const, sourceId, locator: `${format} grid header` }]
  if (!datum)
    return normalizeGeoSpatialReference({
      schemaVersion: geoRasterSchemaVersion,
      coordinateSystemType: 'unknown',
      formalAxes: [],
      applicationAxes: { x: { name: 'X' }, y: { name: 'Y' } },
      evidence,
      state: 'unknown',
      confidence: 0,
      diagnostics: [
        {
          severity: 'warning',
          code: 'unknown-crs',
          message: 'No supported coordinate reference for this grid.',
          path: 'header',
        },
      ],
    })
  const unit = { name: 'degree', symbol: '°' }
  if (datum === 'geographic')
    return normalizeGeoSpatialReference({
      schemaVersion: geoRasterSchemaVersion,
      coordinateSystemType: 'geographic',
      horizontalUnit: unit,
      formalAxes: [],
      applicationAxes: { x: { name: 'Longitude' }, y: { name: 'Latitude' } },
      evidence,
      state: 'incomplete',
      confidence: 0.7,
      diagnostics: [
        {
          severity: 'warning',
          code: 'incomplete-crs',
          message: 'The grid locates nodes in degrees. Its datum has not been resolved.',
          path: 'header',
        },
      ],
    })
  return normalizeGeoSpatialReference({
    schemaVersion: geoRasterSchemaVersion,
    coordinateSystemType: 'geographic',
    authority: 'EPSG',
    code: datumCodes[datum],
    name: datum,
    horizontalUnit: unit,
    formalAxes: [
      { name: 'Geodetic latitude', abbreviation: 'Lat', direction: 'north', unit, order: 0 },
      { name: 'Geodetic longitude', abbreviation: 'Lon', direction: 'east', unit, order: 1 },
    ],
    applicationAxes: {
      x: { name: 'Longitude', formalAxisIndex: 1 },
      y: { name: 'Latitude', formalAxisIndex: 0 },
    },
    evidence,
    state: 'complete',
    confidence: 1,
    diagnostics: [],
  })
}

export interface Grid {
  readonly width: number
  readonly height: number
  readonly transform: GeoAffineTransform
  readonly registration?: GeoPixelRegistration
  readonly datum?: Datum | 'geographic'
  readonly evidence?: Readonly<Record<string, string | number>>
  readonly bandNames?: readonly string[]
  readonly bands?: readonly Omit<
    GeoBandDescriptor,
    'dataType' | 'sourceComponentIndex' | 'noData'
  >[]
  readonly rightToLeft?: boolean
  readonly bigEndian?: boolean
  readonly noData?: number
  readonly unit?: string
  readonly scale?: number
  readonly offset?: number
  readonly bottomUp?: boolean
  readonly elevation?: boolean
  readonly type: 'uint8' | 'int16' | 'int32' | 'float32' | 'float64'
  readonly payload:
    | { readonly source: ImageSource; readonly start: number }
    | Int16Array
    | Int32Array
    | Float32Array
    | Float64Array
  readonly encoding: string
}
export function gridSize(width: number, height: number, max = 4194304) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1)
    throw invalidInput('Invalid terrain grid dimensions')
  if (width > max / height) throw limitExceeded('Terrain grid exceeds its cell limit')
  return width * height
}
export const gridView = (bytes: Uint8Array) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
export const ascii = (bytes: Uint8Array) => new TextDecoder('latin1').decode(bytes)
export async function gridText(context: ScientificOpenContext) {
  const source = context.primary.source
  if (source.size > 16 * 1024 * 1024) throw limitExceeded('Text grid exceeds 16 MiB')
  return ascii(await readExactly(source, 0, source.size, context))
}
export function decimal(s: string | undefined) {
  if (
    !s ||
    s.length > 64 ||
    !/^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/u.test(s.trim()) ||
    !Number.isFinite(Number(s))
  )
    throw invalidInput('Expected a finite grid number')
  return Number(s)
}
export function numericGrid(body: string, data: Int32Array | Float32Array | Float64Array) {
  let index = 0
  for (const token of body.matchAll(/\S+/gu)) {
    if (index >= data.length) throw invalidInput('Extra grid samples')
    const value = decimal(token[0])
    data[index] = value
    if (!Number.isFinite(data[index]) || (data instanceof Int32Array && data[index] !== value))
      throw invalidInput('Sample exceeds grid type')
    index++
  }
  if (index !== data.length) throw invalidInput('Truncated grid samples')
  return data
}
const nativeLittle = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1

export function gridReader(
  id: string,
  format: string,
  extensions: readonly string[],
  prefixBytes: number,
  probe: (prefix: Uint8Array, name: string) => boolean,
  parse: (context: ScientificOpenContext) => Promise<Grid>,
): GeoRasterReader {
  const descriptor: ScientificReaderDescriptor = Object.freeze({
    id: `purejsimage/geo/${id}`,
    version: '1.0.0',
    format,
    extensions: Object.freeze(extensions),
    mediaTypes: Object.freeze([]),
    capabilities: Object.freeze({ datasets: 'single-grid', regionReads: true }),
  })
  const reader: GeoRasterReader = {
    descriptor,
    async probe(context) {
      throwIfAborted(context.signal)
      const { source, name } = context.primary
      const prefix = await readExactly(source, 0, Math.min(prefixBytes, source.size), context)
      return { confidence: probe(prefix, name?.toLowerCase() ?? '') ? 0.98 : 0 }
    },
    async open(context) {
      throwIfAborted(context.signal)
      const grid = await parse(context)
      throwIfAborted(context.signal)
      const { width, height, type, payload, noData, transform } = grid
      const count = gridSize(width, height, 2147483647)
      if (!transform.every(Number.isFinite) || transform[0] <= 0 || !transform[4])
        throw invalidInput('Invalid terrain grid spacing')
      const direct = 'source' in payload
      const bytes = rasterSampleBytes(type)
      const names = grid.bandNames ?? [grid.elevation ? 'Elevation' : 'Value']
      const bands =
        grid.bands ??
        names.map((name) => ({
          name,
          colorInterpretation: grid.elevation ? ('elevation' as const) : ('undefined' as const),
          categorical: false,
          ...(grid.unit ? { unit: grid.unit } : {}),
          ...(grid.scale !== undefined ? { scale: grid.scale } : {}),
          ...(grid.offset !== undefined ? { offset: grid.offset } : {}),
        }))
      const channels = bands.length
      if (!direct && (payload.length !== count * channels || payload.BYTES_PER_ELEMENT !== bytes))
        throw invalidInput('Grid shape mismatch')
      const source = direct
        ? payload.source
        : new MemorySource(new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength))
      const start = direct ? payload.start : 0
      const origin = (grid.bottomUp ? (height - 1) * width : 0) + (grid.rightToLeft ? width - 1 : 0)
      const scientific = createContiguousArrayDataset({
        ...(noData === undefined ? {} : { noDataValue: noData }),
        source,
        sourceLittleEndian: direct ? !grid.bigEndian : nativeLittle,
        sourceSampleType: type,
        dataOffset: start + origin * channels * bytes,
        ...(grid.bottomUp || grid.rightToLeft
          ? { axisStrides: [grid.rightToLeft ? -1 : 1, grid.bottomUp ? -width : width] }
          : {}),
        axes: [
          { id: 'x', kind: 'space', length: width, coordinates: { type: 'index' } },
          { id: 'y', kind: 'space', length: height, coordinates: { type: 'index' } },
        ],
        components: bands.map((_, i) => ({
          id: channels === 1 ? 'value' : `band${i}`,
          kind: 'scalar',
        })),
        limits: { maxRegionBytes: 67108864, maxReadOperations: 1048576, rowsPerBlock: 32 },
      })
      identifyScientificDataset(
        scientific,
        await createScientificDatasetIdentity({
          reader: descriptor,
          datasetId: 'grid',
          resources: [context.primary],
        }),
      )
      const metadata = normalizeScientificMetadataObject({
        ...grid.evidence,
        encoding: grid.encoding,
        buffered: !direct,
      })
      const dataset = createGeoDatasetFromScientific(scientific, {
        id: 'grid',
        title: context.primary.name ?? format,
        pixelToWorld: transform,
        pixelRegistration: grid.registration ?? 'pixel-is-area',
        spatialReference: gridReference(context.primary.id, format, grid.datum),
        ...(noData === undefined ? {} : { noData: { kind: 'scalar', value: noData } }),
        bands: bands.map((band, sourceComponentIndex) => ({
          ...band,
          sourceComponentIndex,
          dataType: type,
          ...(noData === undefined ? {} : { noData }),
        })),
        sourceFormat: { id, name: format },
        formatEvidence: metadata,
        storage: {
          organization: direct ? 'contiguous' : 'unknown',
          byteOrder:
            direct && bytes > 1
              ? grid.bigEndian
                ? 'big-endian'
                : 'little-endian'
              : 'not-applicable',
          metadata,
        },
      })
      return Object.freeze({
        reader: Object.freeze({ id: descriptor.id, version: descriptor.version }),
        format,
        metadata,
        datasets: Object.freeze([
          Object.freeze({
            id: 'grid',
            name: format,
            descriptor: dataset.descriptor,
            diagnostics: dataset.descriptor.diagnostics,
          }),
        ]),
        async openDataset(key: string, options?: { readonly signal?: AbortSignal }) {
          throwIfAborted(options?.signal ?? context.signal)
          if (key !== 'grid') throw invalidInput('Unknown terrain grid dataset')
          return dataset
        },
      })
    },
  }
  return Object.freeze(reader)
}

import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { normalizeScientificMetadataObject } from '../../scientific/dataset.ts'
import {
  createScientificDatasetIdentity,
  identifyScientificDataset,
} from '../../scientific/reader.ts'
import { createContiguousArrayDataset } from '../../scientific/readers/interchange-shared.ts'
import { type ImageSource, readExactly } from '../../source.ts'
import {
  type GeoRasterDataset,
  geoRasterSchemaVersion,
  normalizeGeoSpatialReference,
} from '../contracts.ts'
import type { GeoRasterReader } from './index.ts'
import { northwoodHeader } from './northwood.ts'
import { createGeoDatasetFromScientific } from './shared.ts'
import { ascii, gridReference, gridView } from './terrain-grid.ts'

const descriptor = Object.freeze({
  id: 'purejsimage/geo/nwt-grd',
  version: '1.0.0',
  format: 'Northwood GRD',
  extensions: Object.freeze(['grd']),
  mediaTypes: Object.freeze([]),
  capabilities: Object.freeze({ regionReads: true }),
})
const missing = Math.fround(-1e37)

function reference(sourceId: string, projection: string) {
  // Accept a WGS 84 UTM definition only when all projection parameters agree.
  const params =
    /^CoordSys Earth Projection 8, 104, "m", (-?\d{1,3}), 0, 0\.9996, 500000, (0|10000000)$/u.exec(
      projection,
    )
  const zone = (Number(params?.[1]) + 183) / 6
  if (!params || !Number.isInteger(zone) || zone < 1 || zone > 60)
    return gridReference(sourceId, descriptor.format)
  const south = params[2] === '10000000'
  const unit = { name: 'metre', symbol: 'm' }
  return normalizeGeoSpatialReference({
    schemaVersion: geoRasterSchemaVersion,
    coordinateSystemType: 'projected',
    state: 'complete',
    name: `WGS 84 / UTM zone ${zone}${south ? 'S' : 'N'}`,
    authority: 'EPSG',
    code: (south ? 32700 : 32600) + zone,
    horizontalUnit: unit,
    formalAxes: [
      { name: 'Easting', direction: 'east', order: 0, unit },
      { name: 'Northing', direction: 'north', order: 1, unit },
    ],
    applicationAxes: {
      x: { name: 'Easting', formalAxisIndex: 0 },
      y: { name: 'Northing', formalAxisIndex: 1 },
    },
    evidence: [{ kind: 'embedded', sourceId, locator: 'Northwood CoordSys' }],
    diagnostics: [],
  })
}

// The upper twelve bits address a display color. Bin zero is white even
// for valid codes 1 to 15. Only the complete code determines validity.
function displayColors(v: DataView, low: number, high: number, span: number) {
  const n = v.getUint16(516, true)
  if (n < 2 || n > 32) throw unsupportedOperation('Expected 2 to 32 Northwood color stops')
  const table = new Uint8Array(4096 * 3)
  table.fill(255, 0, 3)
  let start = 1
  for (let i = 0; i < n; i++) {
    const offset = 518 + 7 * i
    const value = v.getFloat32(offset, true)
    if (!Number.isFinite(value) || value < low || value > high)
      throw invalidInput('Invalid Northwood color stop')
    if ((i === 0 && value !== low) || (i === n - 1 && value !== high))
      throw unsupportedOperation('Expected a full-range Northwood color ramp')
    if (i === 0) continue
    // Locate a stop at float32 precision before taking its integer bin.
    const end = i === n - 1 ? 4095 : Math.floor(4096 * Math.fround(Math.fround(value - low) / span))
    if (end <= start || end > 4095)
      throw unsupportedOperation('Expected increasing Northwood color bins')
    for (let c = 0; c < 3; c++) {
      const a = v.getUint8(offset - 3 + c),
        b = v.getUint8(offset + 4 + c)
      for (let j = start; j <= end; j++)
        table[3 * j + c] = Math.round(((end - j) * a + (j - start) * b) / (end - start))
    }
    start = end
  }
  return table
}

// The contiguous array reader requests aligned, whole-pixel spans. Both
// derived datasets read the same two bytes per selected cell on disk.
function convertedSource(
  source: ImageSource,
  count: number,
  low: number,
  scale: number,
  colors?: Uint8Array,
): ImageSource {
  const stride = colors ? 3 : 4
  return {
    size: stride * count,
    async read(offset, length, options) {
      if (offset % stride || length % stride) throw invalidInput('Unaligned Northwood grid span')
      const n = length / stride
      const codes = gridView(
        await readExactly(source, 1024 + 2 * (offset / stride), 2 * n, options),
      )
      const bytes = new Uint8Array(length)
      if (colors) {
        for (let i = 0; i < n; i++) {
          const j = (codes.getUint16(2 * i, true) >>> 4) * 3
          bytes[3 * i] = colors[j] ?? 0
          bytes[3 * i + 1] = colors[j + 1] ?? 0
          bytes[3 * i + 2] = colors[j + 2] ?? 0
        }
      } else {
        const out = gridView(bytes)
        for (let i = 0; i < n; i++) {
          const code = codes.getUint16(2 * i, true)
          out.setFloat32(4 * i, code === 0 ? missing : low + (code - 1) * scale, false)
        }
      }
      return bytes
    },
  }
}

const reader: GeoRasterReader = {
  descriptor,
  async probe(context) {
    const { source } = context.primary
    throwIfAborted(context.signal)
    return {
      confidence:
        source.size >= 5 && ascii(await readExactly(source, 0, 5, context)) === 'HGPC1' ? 0.98 : 0,
    }
  },
  async open(context) {
    throwIfAborted(context.signal)
    const { source } = context.primary
    const { width, height, transform, projection, header, count } = await northwoodHeader(
      context,
      'HGPC1',
    )
    const v = gridView(header)
    if (header[1023] !== 0 || v.getUint32(512, true) !== 65)
      throw unsupportedOperation('Expected a Northwood 16-bit numeric grid with a color ramp')
    if (source.size !== 1024 + count * 2 + 4)
      throw invalidInput('Northwood numeric grid length mismatch')
    const low = v.getFloat32(45, true),
      high = v.getFloat32(49, true)
    const span = Math.fround(high - low)
    if (
      !(
        span > 0 &&
        Number.isFinite(span) &&
        low > missing &&
        Number.isFinite(Math.fround(low + span))
      )
    )
      throw invalidInput('Invalid Northwood numeric range')
    if (low !== v.getFloat32(53, true) || high !== v.getFloat32(57, true))
      throw unsupportedOperation('Separate Northwood display ranges are unsupported')
    const colors = displayColors(v, low, high, span)
    const scale = span / 65534
    if (gridView(await readExactly(source, source.size - 4, 4, context)).getUint32(0) !== 0)
      throw unsupportedOperation('Unexpected Northwood numeric trailer')
    const metadata = normalizeScientificMetadataObject({
      encoding: 'HGPC1',
      projection,
      low,
      high,
      scale,
      offset: low - scale,
      buffered: false,
    })
    const spatialReference = reference(context.primary.id, projection)
    const datasets = new Map<string, GeoRasterDataset>()
    const summaries = []
    for (const { id, name, type, noData, channels } of [
      { id: 'grid', name: 'Numeric grid', type: 'float32', noData: missing, channels: ['gray'] },
      { id: 'codes', name: 'Stored codes', type: 'uint16', noData: 0, channels: ['undefined'] },
      {
        id: 'display',
        name: 'Rendered colors',
        type: 'uint8',
        noData: undefined,
        channels: ['red', 'green', 'blue'],
      },
    ] as const) {
      const raw = id === 'codes'
      const scientific = createContiguousArrayDataset({
        source: raw
          ? source
          : convertedSource(source, count, low, scale, id === 'display' ? colors : undefined),
        dataOffset: raw ? 1024 : 0,
        sourceSampleType: type,
        sourceLittleEndian: raw,
        axes: [
          { id: 'x', kind: 'space', length: width, coordinates: { type: 'index' } },
          { id: 'y', kind: 'space', length: height, coordinates: { type: 'index' } },
        ],
        ...(noData === undefined ? {} : { noDataValue: noData }),
        components: channels.map((channel) => ({
          id: channel === 'undefined' ? 'code' : channel,
          kind: 'scalar',
        })),
        limits: { maxRegionBytes: 67108864, maxReadOperations: 1048576, rowsPerBlock: 32 },
      })
      identifyScientificDataset(
        scientific,
        await createScientificDatasetIdentity({
          reader: descriptor,
          datasetId: id,
          resources: [context.primary],
        }),
      )
      const ds = createGeoDatasetFromScientific(scientific, {
        id,
        title: name,
        pixelToWorld: transform,
        pixelRegistration: 'pixel-is-area',
        spatialReference,
        ...(noData === undefined ? {} : { noData: { kind: 'scalar', value: noData } }),
        bands: channels.map((colorInterpretation, sourceComponentIndex) => ({
          sourceComponentIndex,
          colorInterpretation,
          dataType: type,
          categorical: false,
          name: id === 'display' ? colorInterpretation : name,
          ...(raw ? { scale, offset: low - scale } : {}),
          ...(noData === undefined ? {} : { noData }),
        })),
        sourceFormat: { id: 'nwt-grd', name: descriptor.format },
        formatEvidence: metadata,
        storage: {
          organization: 'contiguous',
          byteOrder: 'little-endian',
          compression: 'none',
          metadata,
        },
      })
      datasets.set(id, ds)
      summaries.push(
        Object.freeze({
          id,
          name,
          descriptor: ds.descriptor,
          diagnostics: ds.descriptor.diagnostics,
        }),
      )
    }
    return Object.freeze({
      reader: Object.freeze({ id: descriptor.id, version: descriptor.version }),
      format: descriptor.format,
      metadata,
      datasets: Object.freeze(summaries),
      async openDataset(key: string, options?: AbortOptions) {
        throwIfAborted(options?.signal ?? context.signal)
        const ds = datasets.get(key)
        if (!ds) throw invalidInput('Unknown Northwood dataset')
        return ds
      },
    })
  },
}
export const nwtGrdReader = Object.freeze(reader)

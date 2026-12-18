import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded } from '../../errors.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificMetadataObject,
  normalizeScientificPlaneReadRequest,
  type ScientificDataset,
  type ScientificMetadataObject,
} from '../../scientific/dataset.ts'
import { arrayDocument, normalizeScientificRelativeName } from '../../scientific/reader.ts'
import { createContiguousArrayDataset } from '../../scientific/readers/interchange-shared.ts'
import { type ImageSource, readExactly } from '../../source.ts'
import { geoRasterSchemaVersion, normalizeGeoSpatialReference } from '../contracts.ts'
import { parseErsHeader } from './ers-header.ts'
import type { GeoRasterReader } from './index.ts'
import { createGeoDatasetFromScientific } from './shared.ts'

const descriptor = Object.freeze({
  id: 'purejsimage/geo/ers',
  version: '1.0.0',
  format: 'ER Mapper',
  extensions: Object.freeze(['ers']),
  mediaTypes: Object.freeze([]),
  capabilities: Object.freeze({ regionReads: true }),
})

function datasetFor(
  source: ImageSource,
  header: ReturnType<typeof parseErsHeader>,
  metadata: ScientificMetadataObject,
): ScientificDataset {
  const { width, height, bands, offset, noData } = header
  const axes = [
    { id: 'x', kind: 'space', length: width, coordinates: { type: 'index' } },
    { id: 'y', kind: 'space', length: height, coordinates: { type: 'index' } },
  ] as const
  const components = bands.map((id) => ({ id, kind: 'scalar' as const }))
  if (!header.rgb)
    return createContiguousArrayDataset({
      source,
      dataOffset: offset,
      sourceSampleType: 'float32',
      sourceLittleEndian: false,
      axes,
      components,
      metadata,
      ...(noData === undefined ? {} : { noDataValue: noData }),
      limits: { maxRegionBytes: 67108864, maxReadOperations: 1048576, rowsPerBlock: 32 },
    })
  const rgb = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes,
    components,
    sampleType: 'int8',
    metadata,
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
    },
  })
  const format = Object.freeze({ sampleType: 'int8', channels: 3, planar: false })
  return {
    descriptor: rgb,
    async *readPlane(request) {
      const selected = normalizeScientificPlaneReadRequest(rgb, request)
      const { x, y, width: w, height: h } = selected
      throwIfAborted(selected.signal)
      const stride = w * 3
      if (stride > 67108864 || h * 3 > 1048576)
        throw limitExceeded('ERS window exceeds row or read limit')
      const options = selected.signal ? { signal: selected.signal } : {}
      // BIL stores three runs per row. Preserve the two's complement bytes
      // when interleaving the requested columns for the numeric tile adapter.
      for (let row = y; row < y + h; row++) {
        const data = new Uint8Array(stride)
        for (let band = 0; band < 3; band++) {
          throwIfAborted(selected.signal)
          const bytes = await readExactly(source, offset + (row * 3 + band) * width + x, w, options)
          for (let i = 0, j = band; i < w; i++, j += 3) data[j] = bytes[i] ?? 0
        }
        yield { x, y: row, width: w, height: 1, stride, format, data }
      }
    },
  }
}

function reference(sourceId: string, projected: boolean, metadata: ScientificMetadataObject) {
  const unit = projected ? { name: 'metre', symbol: 'm' } : { name: 'degree', symbol: '°' }
  const x = projected ? 'Easting' : 'Longitude'
  const y = projected ? 'Northing' : 'Latitude'
  return normalizeGeoSpatialReference({
    schemaVersion: geoRasterSchemaVersion,
    coordinateSystemType: projected ? 'projected' : 'geographic',
    ...(projected
      ? { name: 'NAD27 / UTM zone 11N', authority: 'EPSG', code: 26711 }
      : { name: 'GDA94' }),
    horizontalUnit: unit,
    formalAxes: projected
      ? [
          { name: x, direction: 'east', unit, order: 0 },
          { name: y, direction: 'north', unit, order: 1 },
        ]
      : [],
    applicationAxes: {
      x: { name: x, ...(projected ? { formalAxisIndex: 0 } : {}) },
      y: { name: y, ...(projected ? { formalAxisIndex: 1 } : {}) },
    },
    evidence: [{ kind: 'embedded', sourceId, locator: 'DatasetHeader.CoordinateSpace', metadata }],
    state: projected ? 'complete' : 'incomplete',
    diagnostics: projected
      ? []
      : [
          {
            severity: 'warning',
            code: 'incomplete-crs',
            message:
              'GDA94 geographic coordinates are preserved without assigning an authority code.',
          },
        ],
  })
}

const reader: GeoRasterReader = {
  descriptor,
  async probe(context) {
    const { name, source } = context.primary
    if (!name || !/^.+\.ers$/iu.test(name)) return { confidence: 0 }
    const prefix = new TextDecoder().decode(
      await readExactly(source, 0, Math.min(4096, source.size), context),
    )
    return {
      confidence:
        /^\s*DatasetHeader\s+Begin\s/u.test(prefix) && /^\s*RasterInfo\s+Begin\s/mu.test(prefix)
          ? 0.99
          : 0,
    }
  },
  async open(context) {
    throwIfAborted(context.signal)
    const { name, source } = context.primary
    if (!name || !/^.+\.ers$/iu.test(name)) throw invalidInput('Expected a named ERS header')
    const stem = normalizeScientificRelativeName(name.slice(0, -4))
    if (source.size > 65536) throw limitExceeded('ERS header exceeds 64 KiB')
    const header = parseErsHeader(
      new TextDecoder().decode(await readExactly(source, 0, source.size, context)),
    )
    const payload = await context.companions?.resolve(
      { kind: 'relative-name', name: stem },
      context,
    )
    if (!payload) throw invalidInput('Missing ERS raster companion')
    if (payload.source.size !== header.size)
      throw invalidInput('ERS raster size disagrees with header')
    const { rgb, bands, offset, projected, noData, transform } = header
    const byteOrder = rgb ? 'little-endian' : 'big-endian'
    const metadata = normalizeScientificMetadataObject({
      datum: projected ? 'NAD27' : 'GDA94',
      projection: projected ? 'NUTM11' : 'GEODETIC',
      headerOffset: offset,
      byteOrder,
      interleave: 'bil',
    })
    const arrays = await arrayDocument(
      context,
      descriptor,
      [
        {
          id: 'grid',
          name: descriptor.format,
          resources: [context.primary, payload],
          dataset: datasetFor(payload.source, header, metadata),
        },
      ],
      metadata,
    )
    const grid = createGeoDatasetFromScientific(await arrays.openDataset('grid'), {
      id: 'grid',
      pixelRegistration: 'pixel-is-area',
      pixelToWorld: transform,
      spatialReference: reference(context.primary.id, projected, metadata),
      sourceFormat: { id: 'ers', name: descriptor.format },
      formatEvidence: metadata,
      ...(noData === undefined ? {} : { noData: { kind: 'scalar', value: noData } }),
      bands: bands.map((name, sourceComponentIndex) => ({
        name,
        sourceComponentIndex,
        dataType: rgb ? 'int8' : 'float32',
        colorInterpretation: 'undefined',
        categorical: false,
        ...(noData === undefined ? {} : { noData }),
      })),
      storage: { organization: 'contiguous', byteOrder, compression: 'none', metadata },
    })
    return Object.freeze({
      reader: arrays.reader,
      format: descriptor.format,
      metadata,
      datasets: Object.freeze([
        Object.freeze({
          id: 'grid',
          name: descriptor.format,
          descriptor: grid.descriptor,
          diagnostics: grid.descriptor.diagnostics,
        }),
      ]),
      async openDataset(id: string, options?: { readonly signal?: AbortSignal }) {
        throwIfAborted(options?.signal ?? context.signal)
        if (id !== 'grid') throw invalidInput('Unknown ERS grid')
        return grid
      },
    })
  },
}
export const ersReader = Object.freeze(reader)

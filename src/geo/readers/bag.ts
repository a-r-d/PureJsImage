import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { normalizeScientificMetadataObject } from '../../scientific/dataset.ts'
import {
  createScientificDatasetIdentity,
  identifyScientificDataset,
} from '../../scientific/reader.ts'
import { openBagArrays, probeBag } from '../../scientific/readers/bag-bridge.ts'
import { parseXmlDocument, type XmlElement, xmlChildren, xmlLocalName } from '../../xml.ts'
import { geoRasterSchemaVersion, normalizeGeoSpatialReference } from '../contracts.ts'
import type { GeoRasterReader } from './index.ts'
import { createGeoDatasetFromScientific } from './shared.ts'

const descriptor = Object.freeze({
  id: 'purejsimage/geo/bag',
  version: '1.0.0',
  format: 'Bathymetric Attributed Grid',
  extensions: Object.freeze(['bag']),
  mediaTypes: Object.freeze([]),
  capabilities: Object.freeze({ regionReads: true }),
})

function child(parent: XmlElement, tag: string) {
  const nodes = xmlChildren(parent, tag)
  if (nodes.length !== 1 || !nodes[0]) throw invalidInput(`Expected one BAG ${tag}`)
  return nodes[0]
}

// Older smXML records store values directly. ISO records wrap each value.
function value(element: XmlElement, wrapper: string) {
  if (!element.children.length) return element.text.trim()
  if (element.children.length !== 1 || element.text.trim())
    throw invalidInput('Ambiguous BAG field')
  return child(element, wrapper).text.trim()
}

function decimal(text: string) {
  if (
    !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/u.test(text) ||
    !Number.isFinite(Number(text))
  )
    throw invalidInput('Expected finite BAG coordinates and spacing')
  return Number(text)
}

function gridMetadata(xml: string, width: number, height: number) {
  const root = parseXmlDocument(xml)
  if (!['MD_Metadata', 'MI_Metadata'].includes(xmlLocalName(root.name)))
    throw unsupportedOperation('Unknown BAG XML schema')
  const grid = child(child(root, 'spatialRepresentationInfo'), 'MD_Georectified')
  if (value(child(grid, 'cellGeometry'), 'MD_CellGeometryCode') !== 'point')
    throw unsupportedOperation('Expected point-registered BAG nodes')
  let dx = 0,
    dy = 0
  for (const props of xmlChildren(grid, 'axisDimensionProperties')) {
    const dimension = child(props, 'MD_Dimension')
    const name = value(child(dimension, 'dimensionName'), 'MD_DimensionNameTypeCode')
    const size = decimal(value(child(dimension, 'dimensionSize'), 'Integer'))
    const measure = child(child(dimension, 'resolution'), 'Measure')
    const step = decimal(
      measure.children.length ? child(measure, 'value').text.trim() : measure.text.trim(),
    )
    if (step <= 0) throw invalidInput('BAG spacing must be positive')
    if (name === 'row' && size === height && !dy) dy = step
    else if (name === 'column' && size === width && !dx) dx = step
    else throw invalidInput('BAG XML dimensions disagree with the surfaces')
  }
  if (!dx || !dy) throw invalidInput('Missing BAG dimension')
  const coords = child(child(child(grid, 'cornerPoints'), 'Point'), 'coordinates')
  const { cs, ts, decimal: point } = coords.attributes
  if ((cs ?? ',') !== ',' || (ts ?? ' ') !== ' ' || (point ?? '.') !== '.')
    throw unsupportedOperation('Unsupported BAG coordinate separators')
  const corners = coords.text.trim().split(/\s+/u)
  const pair = (s: string) => {
    const parts = s.split(',')
    if (parts.length !== 2 || !parts[0] || !parts[1])
      throw invalidInput('Invalid BAG coordinate pair')
    return [decimal(parts[0]), decimal(parts[1])] as const
  }
  if (corners.length !== 2 || !corners[0] || !corners[1])
    throw invalidInput('Expected southwest and northeast BAG nodes')
  const [west, south] = pair(corners[0]),
    [east, reportedNorth] = pair(corners[1])
  const north = south + dy * (height - 1)
  const mismatch =
    Math.abs(east - (west + dx * (width - 1))) > dx * 1e-6 ||
    Math.abs(reportedNorth - north) > dy * 1e-6
  return { west, south, north, dx, dy, mismatch }
}

const reader: GeoRasterReader = {
  descriptor,
  probe: probeBag,
  async open(context) {
    const file = await openBagArrays(context)
    try {
      const { width, height, bands, dataset } = file
      const { west, south, north, dx, dy, mismatch } = gridMetadata(file.xml, width, height)
      const metadata = normalizeScientificMetadataObject({
        version: file.version,
        southwestNode: [west, south],
        northeastMismatch: mismatch,
        hasVariableResolution: file.refinements,
        surface: 'base',
      })
      const spatialReference = normalizeGeoSpatialReference({
        schemaVersion: geoRasterSchemaVersion,
        coordinateSystemType: 'unknown',
        formalAxes: [],
        applicationAxes: { x: { name: 'X' }, y: { name: 'Y' } },
        state: 'unknown',
        confidence: 0,
        evidence: [
          {
            kind: 'embedded',
            sourceId: context.primary.id,
            locator: '/BAG_root/metadata',
            metadata,
          },
        ],
        diagnostics: [
          {
            severity: 'warning',
            code: 'unknown-crs',
            message: 'The BAG grid is located in source coordinates. The CRS is unresolved.',
          },
        ],
      })
      const id = 'grid'
      identifyScientificDataset(
        dataset,
        await createScientificDatasetIdentity({
          reader: descriptor,
          datasetId: id,
          resources: [context.primary],
        }),
      )
      const ds = createGeoDatasetFromScientific(dataset, {
        id,
        pixelRegistration: 'pixel-is-point',
        pixelToWorld: [dx, 0, west, 0, -dy, north],
        spatialReference,
        noData: { kind: 'components', values: bands.map((b) => b.noData) },
        bands: bands.map(({ name, noData }, sourceComponentIndex) => ({
          sourceComponentIndex,
          name,
          noData,
          unit: 'm',
          dataType: 'float32',
          colorInterpretation: 'undefined',
          categorical: false,
        })),
        sourceFormat: { id: 'bag', name: descriptor.format },
        formatEvidence: metadata,
        diagnostics: mismatch
          ? [
              {
                severity: 'warning',
                code: 'source-bounds-differ',
                message:
                  'The northeast BAG coordinate disagrees with the southwest node, dimensions and spacing. The latter define the grid.',
              },
            ]
          : [],
      })
      return Object.freeze({
        reader: Object.freeze({ id: descriptor.id, version: descriptor.version }),
        format: descriptor.format,
        metadata,
        datasets: Object.freeze([
          Object.freeze({
            id,
            name: id,
            descriptor: ds.descriptor,
            diagnostics: ds.descriptor.diagnostics,
          }),
        ]),
        async openDataset(key: string, options?: AbortOptions) {
          throwIfAborted(options?.signal ?? context.signal)
          if (key !== id) throw invalidInput('Unknown BAG grid')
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
export const bagReader = Object.freeze(reader)

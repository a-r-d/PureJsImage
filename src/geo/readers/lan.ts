import { throwIfAborted } from '../../abort.ts'
import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { normalizeScientificMetadataObject } from '../../scientific/dataset.ts'
import { arrayDocument } from '../../scientific/reader.ts'
import { readExactly } from '../../source.ts'
import { byteBilDataset } from './byte-bil.ts'
import type { GeoRasterReader } from './index.ts'
import { createGeoDatasetFromScientific } from './shared.ts'
import { gridReference, gridSize } from './terrain-grid.ts'

const descriptor = Object.freeze({
  id: 'purejsimage/geo/lan',
  version: '1.0.0',
  format: 'ERDAS LAN',
  extensions: Object.freeze(['lan']),
  mediaTypes: Object.freeze([]),
  capabilities: Object.freeze({ regionReads: true }),
})

function parse(bytes: Uint8Array, size: number) {
  const version = new TextDecoder().decode(bytes.subarray(0, 6))
  if (version === 'HEADER') throw unsupportedOperation('Pre-7.4 LAN header')
  if (version !== 'HEAD74') throw invalidInput('Expected a HEAD74 raster')
  const view = new DataView(bytes.buffer, bytes.byteOffset, 128)
  // The header has no byte-order tag. One to seven bands are unambiguous.
  const little = view.getUint16(8, true) <= 7
  const count = view.getUint16(8, little)
  if (count === 0) throw invalidInput('LAN raster has no bands')
  if (count > 7) throw unsupportedOperation('Expected one to seven LAN bands')
  const packing = view.getUint16(6, little)
  if (packing !== 0 && packing !== 1)
    throw unsupportedOperation('Expected byte or packed 4-bit LAN data')
  const width = view.getInt32(16, little),
    height = view.getInt32(20, little)
  const cells = gridSize(width, height, 2147483647)
  if (packing === 1 && width % 2)
    throw unsupportedOperation('Odd-width 4-bit LAN rows have no verified padding convention')
  if (128 + (cells * count) / (packing === 1 ? 2 : 1) !== size)
    throw invalidInput('LAN payload length disagrees with header')
  const mapType = view.getInt16(88, little)
  const x = view.getFloat32(112, little),
    y = view.getFloat32(116, little)
  const dx = view.getFloat32(120, little),
    dy = view.getFloat32(124, little)
  if (![x, y, dx, dy].every(Number.isFinite) || dx < 0 || dy < 0 || (dx === 0) !== (dy === 0))
    throw invalidInput('Invalid LAN registration')
  if (dx && mapType !== 0) throw unsupportedOperation('Unsupported LAN map type')
  const bands = Array.from({ length: count }, (_, i) => `band-${i + 1}`)
  const metadata = normalizeScientificMetadataObject({
    version,
    headerByteOrder: little ? 'little-endian' : 'big-endian',
    bitsPerSample: packing ? 4 : 8,
    interleave: 'bil',
    mapType,
  })
  // The header locates the first cell center. Zero cell sizes indicate
  // pixel space, even when the header has values in the origin fields.
  const transform = dx ? ([dx, 0, x - dx / 2, 0, -dy, y + dy / 2] as const) : undefined
  return { width, height, bands, metadata, transform, packed: packing === 1 }
}

const reader: GeoRasterReader = {
  descriptor,
  async probe(context) {
    const { source, name } = context.primary
    if (source.size < 6) return { confidence: 0 }
    const tag = new TextDecoder().decode(await readExactly(source, 0, 6, context))
    return {
      confidence:
        tag === 'HEAD74' || (tag === 'HEADER' && name?.toLowerCase().endsWith('.lan')) ? 0.98 : 0,
    }
  },
  async open(context) {
    throwIfAborted(context.signal)
    const { source, id } = context.primary
    if (source.size < 128) throw invalidInput('Incomplete LAN header')
    const { width, height, bands, metadata, transform, packed } = parse(
      await readExactly(source, 0, 128, context),
      source.size,
    )
    const storage = packed ? ('packed4' as const) : ('uint8' as const)
    const layout = { width, height, bands, offset: 128, storage }
    const entries = transform
      ? [{ id: 'grid', name: descriptor.format, dataset: byteBilDataset(source, layout, metadata) }]
      : bands.map((name, i) => ({
          id: name,
          name,
          dataset: byteBilDataset(source, layout, metadata, i),
        }))
    const arrays = await arrayDocument(context, descriptor, entries, metadata)
    const base = { reader: arrays.reader, format: descriptor.format, metadata }
    if (!transform)
      return Object.freeze({
        ...base,
        pixelSpace: arrays,
        datasets: Object.freeze([]),
        async openDataset() {
          throw invalidInput('LAN raster has no map grid. Read pixelSpace instead.')
        },
      })
    const grid = createGeoDatasetFromScientific(await arrays.openDataset('grid'), {
      ...(bands.length > 1
        ? { singleBand: (index: number) => byteBilDataset(source, layout, metadata, index) }
        : {}),
      id: 'grid',
      pixelRegistration: 'pixel-is-area',
      pixelToWorld: transform,
      spatialReference: gridReference(id, 'LAN'),
      sourceFormat: { id: 'lan', name: descriptor.format },
      formatEvidence: metadata,
      bands: bands.map((name, sourceComponentIndex) => ({
        name,
        sourceComponentIndex,
        dataType: 'uint8',
        colorInterpretation: 'undefined',
        categorical: false,
      })),
      storage: {
        organization: 'contiguous',
        byteOrder: 'not-applicable',
        compression: 'none',
        metadata,
      },
    })
    return Object.freeze({
      ...base,
      datasets: Object.freeze([
        Object.freeze({
          id: 'grid',
          name: descriptor.format,
          descriptor: grid.descriptor,
          diagnostics: grid.descriptor.diagnostics,
        }),
      ]),
      async openDataset(key: string, options?: { readonly signal?: AbortSignal }) {
        throwIfAborted(options?.signal ?? context.signal)
        if (key !== 'grid') throw invalidInput('Unknown LAN grid')
        return grid
      },
    })
  },
}
export const lanReader = Object.freeze(reader)

import { type AbortOptions, throwIfAborted } from '../abort.ts'
import { invalidInput, unsupportedOperation } from '../errors.ts'
import { rasterSampleBytes } from '../raster.ts'
import {
  normalizeScientificPlaneReadRequest,
  resolveScientificAxisAtResolutionLevel,
  type ScientificAxisIndex,
  type ScientificDataset,
} from './dataset.ts'
import { copyNativePlane, numpyDtypes } from './native-plane.ts'

export interface VirtualOmeZarrOptions {
  /** Fix every non-singleton axis other than x, y and an optionally exposed z. */
  readonly fixedIndices: readonly ScientificAxisIndex[]
  readonly resolutionLevel?: number
  readonly includeZ?: boolean
  /** Square XY chunk edge in samples. Defaults to 256 and must be at most 1024. */
  readonly tileSize?: number
}

/** A read-only Zarr v2 group with one NGFF 0.4 array at path 0. */
export interface VirtualOmeZarrStore {
  readonly dataset: ScientificDataset
  get(key: string, options?: Readonly<AbortOptions>): Promise<Uint8Array<ArrayBuffer> | undefined>
}

const units = new Map([
  ['nm', 'nanometer'],
  ['µm', 'micrometer'],
  ['μm', 'micrometer'],
  ['um', 'micrometer'],
  ['mm', 'millimeter'],
  ['cm', 'centimeter'],
  ['m', 'meter'],
  ['Å', 'angstrom'],
])
const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))

/**
 * Expose a selected regular XY plane or XYZ volume without writing a converted
 * dataset. The caller owns the document and must keep it open while in use.
 */
export const createVirtualOmeZarrStore = (
  dataset: ScientificDataset,
  options: Readonly<VirtualOmeZarrOptions>,
): VirtualOmeZarrStore => {
  const { descriptor } = dataset
  const { tileSize = 256, resolutionLevel = 0, includeZ = false } = options
  if (!Number.isSafeInteger(tileSize) || tileSize < 1 || tileSize > 1024)
    throw invalidInput('Virtual Zarr tile size must be an integer between 1 and 1024')
  if (descriptor.components.length !== 1 || !descriptor.capabilities.regionReads)
    throw unsupportedOperation('Virtual Zarr requires one component and rectangular reads')
  if (
    descriptor.spatialReference ||
    descriptor.levels.find((item) => item.level === resolutionLevel)?.spatialReference
  )
    throw unsupportedOperation('Virtual Zarr cannot represent a separate spatial reference')
  const names = includeZ ? ['z', 'y', 'x'] : ['y', 'x']
  const shape: number[] = []
  const scale: number[] = []
  const translation: number[] = []
  let reversedDepth = 0
  const axes = names.map((name) => {
    const axis = resolveScientificAxisAtResolutionLevel(descriptor, name, resolutionLevel)
    const { coordinates } = axis
    if (
      axis.kind !== 'space' ||
      (coordinates.type !== 'index' && coordinates.type !== 'linear') ||
      (coordinates.type === 'linear' &&
        (coordinates.step === 0 || (coordinates.step < 0 && name !== 'z')))
    )
      throw unsupportedOperation('Virtual Zarr requires increasing regular spatial axes')
    const unit = axis.unit && units.get(axis.unit)
    if (axis.unit && (!unit || coordinates.type === 'index'))
      throw unsupportedOperation(`Virtual Zarr cannot express the spatial calibration in ${name}`)
    shape.push(axis.length)
    // NGFF uses positive scale factors. A descending Z stack can be addressed
    // in the opposite order without moving a single sample inside a plane.
    const step = coordinates.type === 'linear' ? coordinates.step : 1
    const origin = coordinates.type === 'linear' ? coordinates.origin : 0
    if (step < 0) reversedDepth = axis.length
    const start = step < 0 ? origin + (axis.length - 1) * step : origin
    if (!Number.isFinite(start)) throw invalidInput('Virtual Zarr axis origin overflow')
    scale.push(Math.abs(step))
    translation.push(start)
    return { name, type: 'space', unit }
  })
  const first = normalizeScientificPlaneReadRequest(descriptor, {
    displayAxes: ['x', 'y'],
    resolutionLevel,
    fixedIndices: includeZ
      ? [...options.fixedIndices, { axisId: 'z', index: 0 }]
      : options.fixedIndices,
  })
  const metadata = new Map([
    ['.zgroup', json({ zarr_format: 2 })],
    [
      '.zattrs',
      json({
        multiscales: [
          {
            version: '0.4',
            axes,
            datasets: [
              {
                path: '0',
                coordinateTransformations: [
                  { type: 'scale', scale },
                  { type: 'translation', translation },
                ],
              },
            ],
          },
        ],
      }),
    ],
    ['0/.zattrs', json({ _ARRAY_DIMENSIONS: names })],
    [
      '0/.zarray',
      json({
        zarr_format: 2,
        shape,
        chunks: includeZ ? [1, tileSize, tileSize] : [tileSize, tileSize],
        dtype: numpyDtypes[descriptor.sampleType],
        compressor: null,
        filters: null,
        order: 'C',
        fill_value: 0,
        dimension_separator: '.',
      }),
    ],
  ])
  const size = tileSize * tileSize * rasterSampleBytes(descriptor.sampleType)
  return Object.freeze({
    dataset,
    async get(key: string, { signal }: Readonly<AbortOptions> = {}) {
      throwIfAborted(signal)
      if (key.length > 64) return undefined
      const path = key.startsWith('/') ? key.slice(1) : key
      const bytes = metadata.get(path)
      if (bytes) return bytes.slice()
      if (!path.startsWith('0/')) return undefined
      const parts = path.slice(2).split('.')
      if (parts.length !== shape.length || parts.some((part) => !/^(0|[1-9][0-9]*)$/u.test(part)))
        return undefined
      const x = Number(parts.at(-1)) * tileSize
      const y = Number(parts.at(-2)) * tileSize
      const z = includeZ ? Number(parts[0]) : 0
      if (x >= first.width || y >= first.height || z >= (shape[0] ?? 0)) return undefined
      const selection = normalizeScientificPlaneReadRequest(descriptor, {
        displayAxes: first.displayAxes,
        resolutionLevel,
        signal,
        fixedIndices: includeZ
          ? first.fixedIndices.map((entry) =>
              entry.axisId === 'z'
                ? { axisId: 'z', index: reversedDepth ? reversedDepth - 1 - z : z }
                : entry,
            )
          : first.fixedIndices,
        x,
        y,
        width: Math.min(tileSize, first.width - x),
        height: Math.min(tileSize, first.height - y),
      })
      const output = new Uint8Array(size)
      await copyNativePlane(dataset, selection, output, tileSize)
      return output
    },
  })
}

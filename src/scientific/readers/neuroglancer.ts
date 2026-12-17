import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import type { ScientificAxisDescriptor } from '../dataset.ts'
import {
  blockResolver,
  chunkBytes,
  type DirectoryGrid,
  directoryDocument,
  directoryMetadata,
  isObject,
  jsonPrefix,
  positiveSizes,
  probeDirectory,
} from '../formats/directory-array.ts'
import {
  normalizeScientificRelativeName,
  type ScientificOpenContext,
  type ScientificReader,
} from '../reader.ts'
import { indexAxis } from './microscopy-shared.ts'

export const neuroglancerReaderDescriptor = Object.freeze({
  id: 'purejsimage/neuroglancer',
  version: '1.0.0',
  format: 'Neuroglancer precomputed',
  extensions: Object.freeze(['precomputed']),
  mediaTypes: Object.freeze(['application/x-neuroglancer-precomputed']),
  capabilities: Object.freeze({ resources: 'directory-like', datasets: 'single', axes: 'xyzc' }),
})

const scale = (value: unknown) => {
  if (!isObject(value)) throw invalidInput('Invalid Neuroglancer scale')
  if (value.sharding !== undefined)
    throw unsupportedOperation('Sharded Neuroglancer scales are unsupported')
  if (typeof value.encoding !== 'string' || value.encoding.toLowerCase() !== 'raw')
    throw unsupportedOperation('Neuroglancer requires raw encoding')
  const key = normalizeScientificRelativeName(value.key)
  if (key !== value.key || /[%?#:]/u.test(key))
    throw invalidInput('Expected a relative Neuroglancer scale directory')
  const size = positiveSizes(value.size, 3, 'Neuroglancer size')
  const { chunk_sizes: layouts, resolution, voxel_offset: offset = [0, 0, 0] } = value
  if (!Array.isArray(layouts) || layouts.length !== 1)
    throw unsupportedOperation('Each Neuroglancer scale needs a single chunk layout')
  const chunkSize = positiveSizes(layouts[0], 3, 'Neuroglancer chunk size')
  if (
    !Array.isArray(resolution) ||
    resolution.length !== 3 ||
    !Array.isArray(offset) ||
    offset.length !== 3
  )
    throw invalidInput('Invalid Neuroglancer scale geometry')
  const step = resolution.map((n: unknown) => {
    if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0)
      throw invalidInput('Invalid Neuroglancer resolution')
    return n
  })
  const voxelOffset = offset.map((n: unknown, i) => {
    if (
      typeof n !== 'number' ||
      !Number.isSafeInteger(n) ||
      !Number.isSafeInteger(n + (size[i] ?? 0))
    )
      throw invalidInput('Invalid Neuroglancer voxel offset')
    return n
  })
  return { key, size, chunkSize, resolution: step, voxelOffset }
}

export const neuroglancerReader: ScientificReader = Object.freeze({
  descriptor: neuroglancerReaderDescriptor,
  matchesHeader: jsonPrefix,
  async probe(context: Readonly<ScientificOpenContext>) {
    const info = await probeDirectory(context)
    if (typeof info === 'string')
      return {
        confidence:
          /"@type"\s*:\s*"neuroglancer_multiscale_volume"/u.test(info) ||
          (/"num_channels"\s*:/u.test(info) &&
            /"data_type"\s*:/u.test(info) &&
            /"scales"\s*:\s*\[/u.test(info))
            ? 0.8
            : 0,
      }
    return {
      confidence:
        info?.type === 'image' &&
        (info['@type'] === undefined || info['@type'] === 'neuroglancer_multiscale_volume') &&
        Array.isArray(info.scales) &&
        typeof info.num_channels === 'number' &&
        typeof info.data_type === 'string'
          ? 1
          : 0,
    }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    const info = await directoryMetadata(context)
    if (
      (info['@type'] !== undefined && info['@type'] !== 'neuroglancer_multiscale_volume') ||
      info.type !== 'image'
    )
      throw unsupportedOperation('Expected a Neuroglancer image volume')
    const sampleType = typeof info.data_type === 'string' ? info.data_type.toLowerCase() : ''
    if (
      sampleType !== 'uint8' &&
      sampleType !== 'uint16' &&
      sampleType !== 'uint32' &&
      sampleType !== 'uint64' &&
      sampleType !== 'float32'
    )
      throw unsupportedOperation('Unsupported Neuroglancer data type')
    const channels = info.num_channels
    if (typeof channels !== 'number' || !Number.isSafeInteger(channels) || channels < 1)
      throw invalidInput('Invalid Neuroglancer channel count')
    if (!Array.isArray(info.scales) || !info.scales.length)
      throw invalidInput('Missing Neuroglancer scales')
    if (info.scales.length > 64) throw limitExceeded('Too many Neuroglancer scales')
    const scales = info.scales.map(scale)
    const seen = new Set<string>()
    const get = blockResolver(context)
    const grids = scales.map(
      ({ key, size, chunkSize, resolution, voxelOffset }, level): DirectoryGrid => {
        if (seen.has(key)) throw invalidInput('Duplicate Neuroglancer scale key')
        seen.add(key)
        const previous = scales[level - 1]
        if (previous && resolution.some((step, i) => step < (previous.resolution[i] ?? 0)))
          throw invalidInput('Neuroglancer resolution decreases at a coarser scale')
        const axes = ['x', 'y', 'z'].map((id, i): ScientificAxisDescriptor => {
          const step = resolution[i] ?? 1
          const origin = step * (voxelOffset[i] ?? 0)
          return {
            id,
            name: id,
            length: size[i] ?? 1,
            kind: 'space',
            unit: 'nm',
            coordinates: { type: 'linear', origin, step },
            calibration: {
              kind: 'derived',
              resourceId: context.primary.id,
              locator: 'info.scales',
              formula: 'resolution * (voxel_offset + index)',
            },
          }
        })
        axes.push(indexAxis('channel', channels, 'channel'))
        // Edge chunks contain only in-bounds samples. A single object contains
        // all channels, in separate XYZ volumes with little-endian samples.
        const blockSize = [...chunkSize, channels]
        chunkBytes(
          sampleType,
          blockSize.map((n, i) => Math.min(n, axes[i]?.length ?? 1)),
        )
        return {
          axes,
          blockSize,
          async load(index, extent, options) {
            const ranges = voxelOffset.map((origin, i) => {
              const start = origin + (index[i] ?? 0) * (chunkSize[i] ?? 1)
              return `${start}-${start + (extent[i] ?? 0)}`
            })
            const path = `${key}/${ranges.join('_')}`
            const source = await get(path, options)
            if (!source) throw invalidInput(`Missing Neuroglancer chunk ${path}`)
            if (source.size !== chunkBytes(sampleType, extent))
              throw invalidInput('Neuroglancer chunk size mismatch')
            return { source, shape: extent, dataOffset: 0 }
          },
        }
      },
    )
    return directoryDocument(context, neuroglancerReaderDescriptor, sampleType, true, grids, {
      scales,
      channels,
    })
  },
})

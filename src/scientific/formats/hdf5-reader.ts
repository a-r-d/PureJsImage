import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import {
  normalizeScientificDatasetDescriptor,
  type ScientificDataset,
  type ScientificMetadataObject,
} from '../dataset.ts'
import type {
  ScientificOpenContext,
  ScientificReader,
  ScientificReaderDescriptor,
  ScientificResource,
} from '../reader.ts'
import { arrayDocument, resourceHasHint } from '../readers/shared.ts'
import { probeHdf5Signature } from './hdf5.ts'
import { type Hdf5Attribute, hdf5StringAttributeValue } from './hdf5-attributes.ts'
import { openHdf5FileWithCache } from './hdf5-chunk-cache.ts'
import type { Hdf5DatasetObject, Hdf5File } from './hdf5-file.ts'
import { Hdf5ScientificDataset, hdf5SampleType, packedHdf5Samples } from './hdf5-raster.ts'

type Container = 'hdf5' | 'ims' | 'nexus' | 'netcdf4'

export interface Level {
  readonly object: Hdf5DatasetObject
  readonly shape: readonly number[]
}

export const imageDataset = (
  file: Hdf5File,
  id: string,
  levels: readonly Level[],
  metadata: ScientificMetadataObject = {},
  volume = false,
) => {
  const base = levels[0]
  if (!base) throw invalidInput('Missing HDF5 base level')
  const datatype = base.object.metadata.datatype
  const packed = packedHdf5Samples(datatype)
  const primitive = packed?.first ?? datatype
  const type = hdf5SampleType(primitive)
  const axes = base.shape.map((length, index) => ({
    id: volume ? (['z', 'y', 'x'][index] ?? '') : `axis${index}`,
    kind: volume ? ('space' as const) : ('index' as const),
    length,
    coordinates: { type: 'index' as const },
  }))
  const paths = levels.map(({ object }) => object.path)
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes,
    sampleType: type,
    components: packed?.components ?? [{ id: 'value', kind: 'scalar' }],
    metadata: { hdf5: { paths, shape: base.shape, ...metadata } },
    levels: levels.map(({ object, shape }, level) => {
      const dt = object.metadata.datatype
      const dtPrimitive = packedHdf5Samples(dt)?.first ?? dt
      if (
        hdf5SampleType(dtPrimitive) !== type ||
        !('byteOrder' in dtPrimitive) ||
        !('byteOrder' in primitive) ||
        primitive.byteOrder !== dtPrimitive.byteOrder ||
        dt.byteLength !== datatype.byteLength ||
        shape.length !== axes.length ||
        (level > 0 && shape.some((n, i) => n > (levels[level - 1]?.shape[i] ?? 0)))
      )
        throw invalidInput('Inconsistent HDF5 pyramid levels')
      return {
        level,
        axisLengths: axes.map(({ id }, i) => ({ axisId: id, length: shape[i] ?? 0 })),
      }
    }),
    capabilities: {
      regionReads: axes.length >= 2,
      resolutionLevels: levels.length > 1,
      planeReads: axes.length >= 2 ? { kind: 'any-axis-pair' } : { kind: 'none' },
      seriesReads: { kind: 'axes', axes: axes.map((a) => a.id) },
    },
  })
  return {
    id,
    name: id,
    dataset: new Hdf5ScientificDataset(file, paths, datatype, descriptor, 268435456),
  }
}

const childPath = (parent: string, child: string) =>
  parent === '/' ? `/${child}` : `${parent}/${child}`
export const attributeMap = async (
  file: Hdf5File,
  path: string,
  names: string[],
  options: AbortOptions,
) => new Map((await file.attributes(path, names, options))?.map((a) => [a.name, a]))

// Imaris stores some numeric attributes as arrays of one-byte ASCII strings.
const imsLength = (attr: Hdf5Attribute | undefined, max: number) => {
  if (!attr) return max
  const text =
    attr.datatype.kind === 'fixed-string' && attr.datatype.byteLength === 1
      ? new TextDecoder().decode(attr.data).replace(/\0+$/, '')
      : hdf5StringAttributeValue(attr)
  const n = Number(text)
  if (!Number.isSafeInteger(n) || n < 1 || n > max) throw invalidInput('Invalid Imaris image size')
  return n
}

export const hdf5NumericArrays = async (file: Hdf5File, kind: Container, options: AbortOptions) => {
  const entries: ReturnType<typeof imageDataset>[] = []
  const pyramids = new Map<string, Map<number, Level>>()
  const seen = new Set<bigint>()
  const stack = [kind === 'ims' ? '/DataSet' : '/']
  let visited = 0
  if (kind === 'netcdf4') {
    const root = await attributeMap(file, '/', ['_NCProperties'], options)
    if (!root.has('_NCProperties')) throw unsupportedOperation('NetCDF-4 requires _NCProperties')
  }
  while (stack.length > 0) {
    throwIfAborted(options.signal)
    const path = stack.pop()
    if (!path) break
    const object = await file.get(path, options)
    if (!object) throw invalidInput(`Missing HDF5 object ${path}`)
    if (object.kind === 'group') {
      if (seen.has(object.address)) continue
      seen.add(object.address)
      if (kind === 'nexus') {
        const attrs = await attributeMap(file, path, ['NX_class', 'signal', 'axes'], options)
        const cls = attrs.get('NX_class')
        const axes = attrs.get('axes')
        if (!cls && !attrs.has('signal') && axes) {
          // Older producers stored a data array with comma-separated axes
          // and no NX_class. Only admit a complete, unambiguous axis list.
          const labels = hdf5StringAttributeValue(axes)
            .split(',')
            .map((s) => s.trim())
          const data = await file.get(childPath(path, 'data'), options)
          if (
            data?.kind === 'dataset' &&
            labels.length === data.metadata.dataspace.rank &&
            labels.some((s) => s !== '.') &&
            labels.every((s) => s === '.' || /^[a-zA-Z_][\w-]*$/u.test(s))
          ) {
            const shape = data.metadata.dataspace.dimensions
            for (const [i, label] of labels.entries()) {
              if (label === '.') continue
              const coord = await file.get(childPath(path, label), options)
              if (
                coord?.kind !== 'dataset' ||
                coord.metadata.dataspace.rank !== 1 ||
                coord.metadata.dataspace.dimensions[0] !== shape[i]
              )
                throw invalidInput('Invalid legacy NeXus axis')
            }
            entries.push(
              imageDataset(file, path, [{ object: data, shape }], { signal: 'data', axes: labels }),
            )
            continue
          }
        }
        if (cls && hdf5StringAttributeValue(cls) === 'NXdata') {
          const signal = attrs.get('signal')
          if (!signal) throw unsupportedOperation('NXdata requires a named signal')
          const name = hdf5StringAttributeValue(signal)
          if (!name || name.includes('/') || name === '.' || name === '..')
            throw invalidInput('Invalid NXdata signal name')
          const data = await file.get(childPath(path, name), options)
          if (data?.kind !== 'dataset') throw invalidInput('Missing NXdata signal array')
          entries.push(
            imageDataset(
              file,
              path,
              [{ object: data, shape: data.metadata.dataspace.dimensions }],
              { signal: name },
            ),
          )
          continue
        }
      }
      const children = await file.list(path, options)
      visited += children.length
      if (visited > 16384) throw limitExceeded('HDF5 enumeration exceeds 16384 links')
      for (const child of children) {
        if (child.kind !== 'hard') continue
        const next = childPath(path, child.name)
        if (next.length > 4096) throw limitExceeded('HDF5 path exceeds 4096 characters')
        stack.push(next)
      }
      continue
    }
    if (object.kind !== 'dataset' || kind === 'nexus') continue
    const { datatype, dataspace } = object.metadata
    if (kind === 'ims') {
      const match = /^\/DataSet\/ResolutionLevel (\d+)\/TimePoint (\d+)\/Channel (\d+)\/Data$/.exec(
        path,
      )
      if (!match) continue
      if (dataspace.rank !== 3)
        throw unsupportedOperation('Imaris Data arrays must have rank three')
      const id = `TimePoint ${match[2]}/Channel ${match[3]}`
      const levels = pyramids.get(id) ?? new Map<number, Level>()
      const names = ['ImageSizeZ', 'ImageSizeY', 'ImageSizeX']
      const attrs = await attributeMap(file, path.slice(0, -5), names, options)
      const shape = dataspace.dimensions.map((max, i) => imsLength(attrs.get(names[i] ?? ''), max))
      const index = Number(match[1])
      if (levels.has(index)) throw invalidInput('Repeated Imaris level')
      levels.set(index, { object, shape })
      pyramids.set(id, levels)
    } else if (
      (datatype.kind === 'float' ||
        datatype.kind === 'integer' ||
        (kind === 'hdf5' && packedHdf5Samples(datatype) !== undefined)) &&
      dataspace.rank > 0 &&
      dataspace.elementCount > 0
    ) {
      const metadata: Record<string, string> = {}
      if (kind === 'netcdf4') {
        const attrs = await attributeMap(file, path, ['NAME', 'units', 'long_name'], options)
        const name = attrs.get('NAME')
        if (
          name &&
          hdf5StringAttributeValue(name).startsWith(
            'This is a netCDF dimension but not a netCDF variable',
          )
        )
          continue
        for (const key of ['units', 'long_name']) {
          const attr = attrs.get(key)
          if (attr) metadata[key] = hdf5StringAttributeValue(attr)
        }
      }
      entries.push(imageDataset(file, path, [{ object, shape: dataspace.dimensions }], metadata))
    }
  }
  for (const [id, map] of pyramids) {
    const levels: Level[] = []
    for (let i = 0; i < map.size; i++) {
      const level = map.get(i)
      if (!level) throw invalidInput('Missing Imaris resolution level')
      levels.push(level)
    }
    entries.push(imageDataset(file, id, levels, {}, true))
  }
  return entries.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

export async function probeHdf5Container(
  context: Readonly<ScientificOpenContext>,
  kind: Container,
  { extensions, mediaTypes }: ScientificReaderDescriptor,
) {
  const hinted = resourceHasHint(context.primary, extensions, mediaTypes)
  if (kind !== 'hdf5' && !hinted) return { confidence: 0 }
  const signature = await probeHdf5Signature(context.primary.source, {
    maxOffsets: hinted ? 8 : 1,
    ...(context.signal ? { signal: context.signal } : {}),
  })
  return { confidence: signature === undefined ? 0 : kind === 'hdf5' ? 0.65 : 0.9 }
}

export const createHdf5ContainerReader = (
  kind: Container,
  format: string,
  extensions: string[],
  mediaTypes: string[],
): ScientificReader => {
  const descriptor = Object.freeze({
    id: `purejsimage/${kind}`,
    version: '1.0.0',
    format,
    extensions: Object.freeze(extensions),
    mediaTypes: Object.freeze(mediaTypes),
    capabilities: Object.freeze({ resources: 'single', datasets: 'multiple', axes: 'ranked' }),
  })
  return Object.freeze({
    descriptor,
    probe(context: Readonly<ScientificOpenContext>) {
      return probeHdf5Container(context, kind, descriptor)
    },
    async open(context: Readonly<ScientificOpenContext>) {
      return openHdf5Document(context, descriptor, (file, options) =>
        hdf5NumericArrays(file, kind, options),
      )
    },
  })
}

export const openHdf5Document = async (
  context: Readonly<ScientificOpenContext>,
  descriptor: ScientificReaderDescriptor,
  enumerate: (
    file: Hdf5File,
    options: AbortOptions,
  ) => Promise<readonly { id: string; name: string; dataset: ScientificDataset }[]>,
  resource: ScientificResource = context.primary,
) => {
  const options = context.signal ? { signal: context.signal } : {}
  const file = await openHdf5FileWithCache(resource.source, {
    ...options,
    ...(context.hdf5ChunkCacheBytes === undefined
      ? {}
      : { decodedChunkCacheBytes: context.hdf5ChunkCacheBytes }),
    ...(context.evidence ? { evidence: context.evidence } : {}),
  })
  try {
    const arrays = await enumerate(file, options)
    if (!arrays.length)
      throw unsupportedOperation(`No supported ${descriptor.format} numeric datasets`)
    const datasets =
      resource === context.primary
        ? arrays
        : arrays.map((array) => ({ ...array, resources: [context.primary, resource] }))
    return await arrayDocument(context, descriptor, datasets, { container: 'HDF5' }, () =>
      file.close(),
    )
  } catch (error) {
    file.close()
    throw error
  }
}

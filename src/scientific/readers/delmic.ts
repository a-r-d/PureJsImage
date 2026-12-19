import type { AbortOptions } from '../../abort.ts'
import { throwIfAborted } from '../../abort.ts'
import { ImageError, invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import type { ImageSource } from '../../source.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificAxisDescriptor,
  type ScientificDataset,
  type ScientificPlaneReadRequest,
} from '../dataset.ts'
import { probeHdf5Signature } from '../formats/hdf5.ts'
import { hdf5StringAttributeValue } from '../formats/hdf5-attributes.ts'
import { recordSpectralChunkGrid } from '../formats/hdf5-chunk-cache.ts'
import { type Hdf5File, openHdf5File } from '../formats/hdf5-file.ts'
import { Hdf5ScientificDataset, hdf5SampleType } from '../formats/hdf5-raster.ts'
import { openHdf5Document } from '../formats/hdf5-reader.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { resourceHasHint } from './shared.ts'

export const delmicReaderDescriptor = Object.freeze({
  id: 'purejsimage/delmic',
  version: '1.0.0',
  format: 'Delmic Odemis HDF5',
  extensions: Object.freeze(['h5', 'hdf5']),
  mediaTypes: Object.freeze(['application/x-hdf5']),
  capabilities: Object.freeze({
    resources: 'single',
    datasets: 'multiple',
    axes: 'ranked',
    nativePrecision: true,
    rangeReads: true,
  }),
})

const acquisitions = async (file: Hdf5File, options: AbortOptions) => {
  const groups = (await file.list('/', options)).filter(
    (link) => link.kind === 'hard' && /^Acquisition\d{1,9}$/u.test(link.name),
  )
  if (groups.length > 1024) throw limitExceeded('Too many Delmic acquisitions')
  return groups.map((g) => `/${g.name}`).sort((a, b) => Number(a.slice(12)) - Number(b.slice(12)))
}
const company = async (file: Hdf5File, path: string, options: AbortOptions) =>
  (await file.readScalarString(`${path}/SVIData/Company`, {
    ...options,
    maxStringBytes: 16384,
  })) === 'Delmic'

// Bound the vendor check independently of the shared registry probe budget.
const matchesVendor = async (context: Readonly<ScientificOpenContext>) => {
  const { source } = context.primary
  let remaining = 32 * 1024
  let reads = 0
  const bounded: ImageSource = {
    size: source.size,
    read(offset, length, options) {
      if (++reads > 24 || length > remaining || length > 16384)
        throw limitExceeded('Delmic probe limit')
      remaining -= length
      return source.read(offset, length, options)
    },
  }
  const offset = await probeHdf5Signature(bounded, { ...context, maxOffsets: 1 })
  if (offset === undefined) return false
  try {
    const file = await openHdf5File(bounded, {
      ...context,
      knownSignatureOffset: offset,
      metadataCache: { pageBytes: 2048 },
    })
    try {
      const first = (await acquisitions(file, context))[0]
      return first !== undefined && (await company(file, first, context))
    } finally {
      file.close()
    }
  } catch (error) {
    throwIfAborted(context.signal)
    if (error instanceof ImageError) return false
    throw error
  }
}

const indexAxis = (
  id: string,
  length: number,
  kind: ScientificAxisDescriptor['kind'] = 'index',
): ScientificAxisDescriptor => ({ id, length, kind, coordinates: { type: 'index' } })

const checkUnit = async (file: Hdf5File, path: string, unit: string, options: AbortOptions) => {
  const attr = (await file.attributes(path, ['UNIT'], options))?.find((a) => a.name === 'UNIT')
  if (!attr || hdf5StringAttributeValue(attr) !== unit)
    throw unsupportedOperation(`Expected Delmic coordinates in ${unit} at ${path}`)
}

const coordinateValues = async (
  file: Hdf5File,
  path: string,
  length: number,
  options: AbortOptions,
) => {
  const obj = await file.get(path, options)
  if (obj?.kind !== 'dataset') throw invalidInput(`Missing Delmic coordinate ${path}`)
  const { dataspace, datatype } = obj.metadata
  if (
    dataspace.rank > 1 ||
    dataspace.elementCount !== length ||
    datatype.kind !== 'float' ||
    datatype.byteLength !== 8
  )
    throw unsupportedOperation(`Expected Delmic float64 coordinates at ${path}`)
  const values: number[] = []
  for await (const block of file.readDataset(
    path,
    { start: dataspace.dimensions.map(() => 0), shape: dataspace.dimensions },
    options,
  )) {
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    if ((block.start[0] ?? 0) !== values.length)
      throw invalidInput('Unexpected Delmic scale block order')
    for (let i = 0; i < view.byteLength; i += 8)
      values.push(view.getFloat64(i, datatype.byteOrder === 'little-endian'))
  }
  if (values.length !== length) throw invalidInput('Incomplete Delmic coordinates')
  return values
}
interface AngularFrame {
  readonly dataset: ScientificDataset
  readonly x: number
  readonly y: number
  readonly path: string
}

// Each angle-resolved acquisition is a detector image at one scan position.
// Polarizations are separate maps. Never guess a scan shape from file order.
const angleMap = (frames: AngularFrame[], resourceId: string): ScientificDataset => {
  const first = frames[0]
  if (!first) throw invalidInput('Empty Delmic angular map')
  if (frames.length === 1) return first.dataset
  const x = [...new Set(frames.map((f) => f.x))].sort((a, b) => a - b)
  const y = [...new Set(frames.map((f) => f.y))].sort((a, b) => b - a)
  if (x.length * y.length !== frames.length)
    throw unsupportedOperation('Expected rectangular Delmic angle scan')
  const grid = new Map<number, ScientificDataset>()
  const base = first.dataset.descriptor
  for (const f of frames) {
    const d = f.dataset.descriptor
    const key = y.indexOf(f.y) * x.length + x.indexOf(f.x)
    if (
      grid.has(key) ||
      d.sampleType !== base.sampleType ||
      d.axes.some((a, i) => a.length !== base.axes[i]?.length)
    )
      throw invalidInput('Duplicate position or inconsistent Delmic detector')
    grid.set(key, f.dataset)
  }
  const scan = (id: string, values: number[]): ScientificAxisDescriptor => ({
    id,
    length: values.length,
    kind: 'space',
    unit: 'm',
    coordinates: { type: 'lookup', values },
    calibration: {
      kind: 'embedded',
      resourceId,
      locator: `ImageData/${id.toUpperCase()}Offset`,
    },
  })
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: [...base.axes, scan('x', x), scan('y', y)],
    sampleType: base.sampleType,
    components: base.components,
    metadata: { delmic: { acquisitions: frames.map((f) => f.path) } },
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'ordered-axis-pairs', pairs: [['angle-a', 'angle-b']] },
    },
  })
  return {
    descriptor,
    async *readPlane(request: Readonly<ScientificPlaneReadRequest>) {
      const region = normalizeScientificPlaneReadRequest(descriptor, request)
      const index = (id: string) => region.fixedIndices.find((i) => i.axisId === id)?.index ?? 0
      const detector = grid.get(index('y') * x.length + index('x'))
      if (!detector) throw invalidInput('Missing Delmic detector image')
      yield* detector.readPlane({ ...request, fixedIndices: [] })
    },
  }
}

export const delmicReader: ScientificReader = Object.freeze({
  descriptor: delmicReaderDescriptor,
  async probe(context: Readonly<ScientificOpenContext>) {
    const { extensions, mediaTypes } = delmicReaderDescriptor
    return {
      confidence:
        resourceHasHint(context.primary, extensions, mediaTypes) && (await matchesVendor(context))
          ? 0.96
          : 0,
    }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    const resourceId = context.primary.id
    return openHdf5Document(context, delmicReaderDescriptor, async (file, options) => {
      const entries: { id: string; name: string; dataset: ScientificDataset }[] = []
      const angles = new Map<string, AngularFrame[]>()
      let scaleBudget = 1048576
      for (const path of await acquisitions(file, options)) {
        if (!(await company(file, path, options)))
          throw unsupportedOperation('Expected Delmic SVIData')
        const physical = `${path}/PhysicalData/`
        const text = (key: string) =>
          file.readScalarString(physical + key, { ...options, maxStringBytes: 16384 })
        const title = await text('Title')
        if (!title || /^(Secondary electrons|Anchor region)/iu.test(title)) continue
        const root = `${path}/ImageData/`
        const image = await file.get(`${root}Image`, options)
        if (image?.kind !== 'dataset') throw invalidInput('Missing Delmic ImageData/Image')
        const { datatype, dataspace } = image.metadata
        const [c, t, z, h, w] = dataspace.dimensions
        if (dataspace.rank !== 5 || !c || !t || z !== 1 || !h || !w)
          throw unsupportedOperation(
            'Delmic requires a five-dimensional acquisition with singleton Z',
          )
        const angular = title === 'Angle-resolved'
        const hasAngle = (await file.get(`${root}DimensionScaleA`, options)) !== undefined
        const axis = async (
          key: string,
          id: string,
          length: number,
          kind: ScientificAxisDescriptor['kind'],
          unit: string,
        ): Promise<ScientificAxisDescriptor> => {
          if (length === 1) return indexAxis(id, 1)
          scaleBudget -= length
          if (scaleBudget < 0) throw limitExceeded('Delmic coordinate budget exceeded')
          const locator = `${root}DimensionScale${key}`
          const values = await coordinateValues(file, locator, length, options)
          await checkUnit(file, locator, unit, options)
          // Some mirrors have an uncalibrated margin. Preserve all detector samples
          // without inventing angles for those bins.
          if (values.some((v) => !Number.isFinite(v) && !(kind === 'angle' && Number.isNaN(v))))
            throw invalidInput('Non-finite Delmic scale')
          if (kind === 'angle' && values.some(Number.isNaN)) return indexAxis(id, length, kind)
          return {
            id,
            kind,
            length,
            unit,
            coordinates: { type: 'lookup', values },
            calibration: { kind: 'embedded', resourceId, locator },
          }
        }
        const wavelength = await axis('C', 'wavelength', c, 'spectral', 'm')
        const second = hasAngle
          ? await axis('A', 'angle', t, 'angle', 'rad')
          : await axis('T', 'time', t, 'time', 's')
        const x = indexAxis(angular ? 'angle-a' : 'x', w, angular ? 'angle' : 'space')
        const y = indexAxis(angular ? 'angle-b' : 'y', h, angular ? 'angle' : 'space')
        if (angular && (c !== 1 || t !== 1 || w < 2 || h < 2))
          throw unsupportedOperation('Expected a single Delmic angular detector image')
        const storage = [wavelength, second, indexAxis('z', 1), y, x]
        const axes = [wavelength, second, x, y].filter((a) => a.length > 1)
        const [first, vertical] = axes
        if (!first) continue
        const pairs: [string, string][] = vertical ? [[first.id, vertical.id]] : []
        if (!angular && c > 1 && w > 1 && h > 1) pairs.push(['x', 'y'])
        const descriptor = normalizeScientificDatasetDescriptor({
          schemaVersion: 1,
          axes,
          sampleType: hdf5SampleType(datatype),
          components: [{ id: 'value', kind: 'scalar' }],
          metadata: { delmic: { path, title, shape: dataspace.dimensions } },
          capabilities: {
            regionReads: true,
            resolutionLevels: false,
            planeReads: vertical ? { kind: 'ordered-axis-pairs', pairs } : { kind: 'none' },
            seriesReads: { kind: 'any-axis' },
          },
        })
        const dataset = new Hdf5ScientificDataset(
          file,
          [image.path],
          datatype,
          descriptor,
          268435456,
          storage,
        )
        if (!angular) {
          recordSpectralChunkGrid(descriptor, image, context.hdf5ChunkCacheBytes, storage)
          entries.push({ id: path, name: title, dataset })
          continue
        }
        const polarization = (await text('Polarization')) ?? ''
        const frames = angles.get(polarization) ?? []
        const position = async (key: string) => {
          const locator = `${root}${key}Offset`
          await checkUnit(file, locator, 'm', options)
          const [value] = await coordinateValues(file, locator, 1, options)
          if (value === undefined || !Number.isFinite(value))
            throw invalidInput('Invalid Delmic scan position')
          return value
        }
        frames.push({ dataset, path, x: await position('X'), y: await position('Y') })
        angles.set(polarization, frames)
      }
      for (const [pol, frames] of angles) {
        const first = frames[0]
        if (first)
          entries.push({
            id: first.path,
            name: pol ? `Angle-resolved ${pol}` : 'Angle-resolved',
            dataset: angleMap(frames, resourceId),
          })
      }
      return entries
    })
  },
})

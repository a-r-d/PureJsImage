import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  createScientificLibrary,
  getScientificDatasetIdentity,
  measureScientificPlane,
  nearestSpectralChannel,
  rasterSampleBytes,
  readRasterSample,
  type ScientificDataset,
  type ScientificOpenContext,
  type ScientificPlaneReadRequest,
} from '../src/scientific/index.ts'
import { createScientificPathContext } from '../src/scientific/node.ts'
import { astroZarrReader, createAstroZarrReader } from '../src/scientific/readers/astro-zarr.ts'
import { omeZarrReader } from '../src/scientific/readers/ome-zarr.ts'
import { MemorySource } from '../src/source.ts'
import { discoverZarrRoot, lastZarrReadSessionStats } from '../src/zarr/core.ts'
import { ZarrDirectoryObjectStore } from '../src/zarr/node.ts'
import oracle from './fixtures/astro-zarr/oracle.json' with { type: 'json' }
import {
  encodeZarrJson,
  zarrV3ArrayMetadata,
  zarrV3GroupMetadata,
} from './helpers/zarr-metadata-fixtures.ts'

const base = join(import.meta.dirname, 'fixtures/astro-zarr')
const readerId = 'purejsimage/astro-zarr'
const radioPlane: ScientificPlaneReadRequest = {
  displayAxes: ['l', 'm'],
  fixedIndices: [
    { axisId: 'frequency', index: 1 },
    { axisId: 'polarization', index: 1 },
  ],
  x: 1,
  y: 1,
  width: 3,
  height: 2,
}

const radioContext = () => createScientificPathContext(join(base, 'sky.zarr/.zgroup'), { readerId })

const planeValues = async (dataset: ScientificDataset, plane: ScientificPlaneReadRequest) => {
  const rows: number[][] = []
  for await (const block of dataset.readPlane(plane)) {
    const { data, width, height, stride, format } = block
    try {
      expect(block.x).toBe(plane.x ?? 0)
      expect(block.y).toBe((plane.y ?? 0) + rows.length)
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
      const bytes = rasterSampleBytes(format.sampleType)
      for (let y = 0; y < height; y++) {
        rows.push(
          Array.from({ length: width }, (_, x) =>
            readRasterSample(data, view, y * stride + x * bytes, format.sampleType),
          ),
        )
      }
    } finally {
      block.release?.()
    }
    expect(data.every((value) => value === 0)).toBe(true)
  }
  return rows
}

const tinyArray = (attributes: Record<string, unknown> = {}) =>
  zarrV3ArrayMetadata({
    shape: [2, 3],
    chunkShape: [1, 2],
    dimensionNames: ['dec', 'ra'],
    fillValue: 42,
    attributes,
  })

const memoryGroup = (
  objects: Readonly<Record<string, Uint8Array>>,
  attributes: Record<string, unknown> = {},
) => {
  const resolved: string[] = []
  const context: ScientificOpenContext = {
    primary: {
      id: 'root',
      name: 'demo.zarr/zarr.json',
      source: new MemorySource(zarrV3GroupMetadata(attributes)),
    },
    readerId,
    companions: {
      async resolve(request) {
        if (request.kind !== 'relative-name') throw new Error('Expected relative-name')
        const name = request.name
        if (!name.startsWith('demo.zarr/')) throw new Error('Expected the store prefix')
        const key = name.slice('demo.zarr/'.length)
        resolved.push(key)
        const bytes = objects[key]
        return bytes === undefined ? undefined : { id: name, name, source: new MemorySource(bytes) }
      },
    },
  }
  return { context, resolved }
}

describe('Astronomy Zarr reader', () => {
  it('opens the Zarr-Python v2 sky group explicitly alongside OME, without guessing from group bytes', async () => {
    const context = await radioContext()
    const registry = createScientificLibrary({ readers: [omeZarrReader, astroZarrReader] })
    const { readerId: selected, ...automatic } = context
    expect(selected).toBe(readerId)
    await expect(registry.open(automatic)).rejects.toMatchObject({ code: 'UNSUPPORTED_FORMAT' })
    const document = await registry.open(context)
    expect(document.datasets).toHaveLength(1)
    expect(document.metadata).toMatchObject({
      zarrFormat: 2,
      groupAttributes: { telescope: 'Synthetic' },
      coordinateAttributes: { frequency: { observer: 'lsrk' } },
    })
    const dataset = await document.openDataset('SKY')
    const identity = getScientificDatasetIdentity(dataset)
    expect(identity).toEqual(document.datasets[0]?.identity)
    expect(identity?.resources.some(({ id }) => id.endsWith('frequency/.zattrs'))).toBe(true)
    expect(dataset.descriptor.components).toEqual([
      { id: 'value', name: 'Sky brightness', unit: 'Jy/beam', kind: 'scalar' },
    ])
    expect(dataset.descriptor.axes).toMatchObject([
      { id: 'time', kind: 'time', unit: 'd', coordinates: { type: 'lookup', values: [60000] } },
      {
        id: 'frequency',
        kind: 'spectral',
        unit: 'Hz',
        coordinates: { type: 'lookup', values: [1.42e9, 1.419e9, 1.417e9] },
      },
      {
        id: 'polarization',
        kind: 'channel',
        coordinates: { type: 'labels', values: ['RR', 'LL'] },
      },
      {
        id: 'l',
        kind: 'space',
        unit: 'rad',
        coordinates: { type: 'lookup', values: [0.02, 0.01, 0, -0.01] },
      },
      { id: 'm', kind: 'space', unit: 'rad', calibration: { kind: 'embedded', locator: 'm' } },
    ])
    expect(nearestSpectralChannel(dataset, 1.4189e9, 'frequency')).toMatchObject({
      channel: 1,
      selected: 1.419e9,
      unit: 'Hz',
    })
    expect(await planeValues(dataset, radioPlane)).toEqual(oracle.radioPlane)
    expect(
      await planeValues(dataset, {
        displayAxes: ['l', 'frequency'],
        fixedIndices: [
          { axisId: 'polarization', index: 0 },
          { axisId: 'm', index: 1 },
        ],
      }),
    ).toEqual(oracle.radioPositionFrequency)
    await document.close?.()
    await document.close?.()
    await expect(document.openDataset('SKY')).rejects.toThrow(/closed/)
    await expect(planeValues(dataset, radioPlane)).rejects.toThrow(/closed/)
  })

  it('reads a spectrum in bounded segments with exact channel positions', async () => {
    const reader = createAstroZarrReader({ limits: { maxRegionBytes: 8 } })
    const document = await reader.open(await radioContext())
    const dataset = await document.openDataset('SKY')
    const values: number[] = []
    const segments: number[] = []
    if (dataset.readSeries === undefined) throw new Error('Expected a native series reader')
    for await (const block of dataset.readSeries({
      axisId: 'frequency',
      fixedIndices: [
        { axisId: 'polarization', index: 1 },
        { axisId: 'l', index: 1 },
        { axisId: 'm', index: 2 },
      ],
    })) {
      expect(block.start).toBe(values.length)
      segments.push(block.length)
      const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
      for (let i = 0; i < block.length; i++) values.push(view.getFloat32(i * 4))
      block.release?.()
    }
    expect(segments).toEqual([2, 1])
    expect(values).toEqual(oracle.radioSpectrum)
    await expect(planeValues(dataset, radioPlane)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    await document.close?.()
  })

  it('reads only intersecting Zarr-Python v3 chunks and feeds the scientific measurement API', async () => {
    const reader = createAstroZarrReader({ arrayPath: 'flux', limits: { rowsPerBlock: 1 } })
    const context = await createScientificPathContext(join(base, 'equatorial.zarr/zarr.json'), {
      readerId,
    })
    const fetched: string[] = []
    const document = await reader.open({
      ...context,
      companions: {
        async resolve(request, options) {
          if (request.kind === 'relative-name' && request.name.startsWith('flux/c/')) {
            fetched.push(request.name)
          }
          return context.companions?.resolve(request, options)
        },
      },
    })
    const dataset = await document.openDataset('flux')
    expect(fetched).toEqual([])
    expect(dataset.descriptor.axes[2]).toMatchObject({
      id: 'ra',
      name: 'Right ascension',
      unit: 'deg',
      coordinates: { type: 'lookup', values: [1, 0.5, 0, 359.5] },
    })
    const plane: ScientificPlaneReadRequest = {
      displayAxes: ['ra', 'dec'],
      fixedIndices: [{ axisId: 'wavelength', index: 1 }],
      x: 0,
      y: 1,
      width: 2,
      height: 2,
    }
    expect(await planeValues(dataset, plane)).toEqual(oracle.opticalPlane)
    expect(fetched).toEqual(['flux/c/1/0/0'])
    const measured = await measureScientificPlane(dataset, {
      plane: { displayAxes: plane.displayAxes, fixedIndices: plane.fixedIndices },
      x: 0,
      y: 1,
      width: 2,
      height: 2,
      range: { mode: 'dataset' },
      statistics: { mean: true },
    })
    expect(measured).toMatchObject({ finiteSamples: 4, mean: 13.5, range: { min: 11, max: 16 } })
    await document.close?.()
  })

  it('keeps fixed-width text out of the generic numeric reader', async () => {
    const objects = await ZarrDirectoryObjectStore.open(join(base, 'sky.zarr'))
    const { store } = await discoverZarrRoot(objects, '.zgroup', {
      maxMetadataBytes: 4096,
      maxDimensions: 8,
      maxChunkBytes: 4096,
      maxDecodedChunkBytes: 4096,
      maxOpenSources: 8,
      maxCachedChunkBytes: 8192,
      maxStoreResolutions: 32,
    })
    await expect(store.openArray('polarization')).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
    await store.close()
  })

  it('supports two-character and padded one-character v3 polarization labels in stored order', async () => {
    const { context } = memoryGroup({
      'SKY/zarr.json': zarrV3ArrayMetadata({
        shape: [2, 2, 3],
        chunkShape: [1, 2, 3],
        dimensionNames: ['stokes', 'dec', 'ra'],
      }),
      'stokes/zarr.json': encodeZarrJson({
        zarr_format: 3,
        node_type: 'array',
        shape: [2],
        dimension_names: ['stokes'],
        chunk_grid: { name: 'regular', configuration: { chunk_shape: [2] } },
        data_type: { name: 'fixed_length_utf32', configuration: { length_bytes: 8 } },
        codecs: [{ name: 'bytes', configuration: { endian: 'big' } }],
        fill_value: '',
      }),
      'stokes/c/0': Uint8Array.of(0, 0, 0, 88, 0, 0, 0, 89, 0, 0, 0, 73, 0, 0, 0, 0),
    })
    const document = await astroZarrReader.open(context)
    expect(document.datasets[0]?.descriptor.axes[0]?.coordinates).toEqual({
      type: 'labels',
      values: ['XY', 'I'],
    })
    await document.close?.()
  })

  it('retains index-only dimensions, respects the root prefix and fills absent chunks', async () => {
    const { context, resolved } = memoryGroup({
      'nested/flux/zarr.json': tinyArray({ units: ['K'] }),
      'nested/flux/c/0/0': Uint8Array.of(12, 34),
    })
    const reader = createAstroZarrReader({
      arrayPath: 'nested/flux',
      limits: { maxRegionBytes: 3 },
    })
    const document = await reader.open(context)
    const dataset = await document.openDataset('nested/flux')
    expect(dataset.descriptor.axes.map(({ coordinates }) => coordinates)).toEqual([
      { type: 'index' },
      { type: 'index' },
    ])
    expect(dataset.descriptor.components[0]?.unit).toBe('K')
    expect(await planeValues(dataset, { displayAxes: ['ra', 'dec'], fixedIndices: [] })).toEqual([
      [12, 34, 42],
      [42, 42, 42],
    ])
    expect(resolved.filter((key) => key.includes('/c/'))).toHaveLength(4)
    await document.close?.()
  })

  it('stops before resolving further chunks on abort or iterator return', async () => {
    const { context, resolved } = memoryGroup({ 'SKY/zarr.json': tinyArray() })
    const reader = createAstroZarrReader({ limits: { rowsPerBlock: 1 } })
    const document = await reader.open(context)
    const dataset = await document.openDataset('SKY')
    const controller = new AbortController()
    const plane: ScientificPlaneReadRequest = { displayAxes: ['ra', 'dec'], fixedIndices: [] }
    const aborted = dataset
      .readPlane({ ...plane, signal: controller.signal })
      [Symbol.asyncIterator]()
    const first = await aborted.next()
    if (first.done) throw new Error('Missing first row')
    expect(first.value.height).toBe(1)
    first.value.release?.()
    controller.abort(new Error('stop'))
    await expect(aborted.next()).rejects.toThrow('stop')
    expect(lastZarrReadSessionStats()?.chunkEntries).toBe(0)
    const ended = dataset.readPlane(plane)[Symbol.asyncIterator]()
    const firstAgain = await ended.next()
    if (firstAgain.done) throw new Error('Missing first row')
    firstAgain.value.release?.()
    await ended.return?.()
    expect(lastZarrReadSessionStats()?.chunkEntries).toBe(0)
    expect(resolved.filter((key) => key.includes('/c/'))).toEqual(['SKY/c/0/0', 'SKY/c/0/1'])
    await document.close?.()
  })

  it.each(['close', 'abort'])('interrupts an active source read on %s', async (action) => {
    const { context } = memoryGroup({ 'SKY/zarr.json': tinyArray() })
    const started = Promise.withResolvers<void>()
    const document = await astroZarrReader.open({
      ...context,
      companions: {
        async resolve(request, options) {
          if (request.kind === 'relative-name' && request.name.includes('/c/')) {
            return {
              id: request.name,
              source: {
                size: 2,
                async read(_offset, _length, readOptions) {
                  started.resolve()
                  const signal = readOptions?.signal
                  if (!signal) throw new Error('Missing chunk cancellation signal')
                  return new Promise<Uint8Array>((_resolve, reject) => {
                    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
                  })
                },
              },
            }
          }
          return context.companions?.resolve(request, options)
        },
      },
    })
    const dataset = await document.openDataset('SKY')
    const controller = new AbortController()
    const pending = planeValues(dataset, {
      displayAxes: ['ra', 'dec'],
      fixedIndices: [],
      signal: controller.signal,
    })
    await started.promise
    if (action === 'close') await document.close?.()
    else controller.abort(new Error('stop'))
    await expect(pending).rejects.toThrow(action === 'close' ? /closed/ : /stop/)
    expect(lastZarrReadSessionStats()?.chunkEntries).toBe(0)
    await document.close?.()
  })

  it('enforces limits before coordinate or pixel allocation', async () => {
    expect(() => createAstroZarrReader({ limits: { maxRegionBytes: 0 } })).toThrow(/maxRegionBytes/)
    expect(() => createAstroZarrReader({ arrayPath: '../SKY' })).toThrow(/traversal/)
    for (const limits of [
      { maxDimensions: 4 },
      { maxMetadataBytes: 5 },
      { maxCoordinateValues: 12 },
      { maxCoordinateChunks: 4 },
      { maxDecodedChunkBytes: 4 },
      { maxChunkBytes: 1 },
    ]) {
      const reader = createAstroZarrReader({ limits })
      await expect(reader.open(await radioContext())).rejects.toMatchObject({
        code: 'LIMIT_EXCEEDED',
      })
    }
    const { context, resolved } = memoryGroup({
      'SKY/zarr.json': zarrV3ArrayMetadata({
        shape: [2, Number.MAX_SAFE_INTEGER],
        chunkShape: [1, 1],
        dimensionNames: ['dec', 'ra'],
        dataType: 'float64',
      }),
    })
    const document = await astroZarrReader.open(context)
    const dataset = await document.openDataset('SKY')
    await expect(
      planeValues(dataset, { displayAxes: ['ra', 'dec'], fixedIndices: [] }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    expect(resolved.filter((key) => key.includes('/c/'))).toEqual([])
    await document.close?.()
  })

  it('rejects foreign layouts, packed and complex samples, and invalid coordinate arrays', async () => {
    const unsupported = { code: 'UNSUPPORTED_OPERATION' }
    await expect(
      astroZarrReader.open(memoryGroup({}, { ome: { version: '0.5' } }).context),
    ).rejects.toMatchObject(unsupported)
    for (const array of [
      zarrV3ArrayMetadata({ shape: [2, 3], chunkShape: [1, 1] }),
      zarrV3ArrayMetadata({ shape: [2, 3], chunkShape: [1, 1], dimensionNames: ['y', 'x'] }),
      zarrV3ArrayMetadata({
        shape: [2, 3],
        chunkShape: [1, 1],
        dimensionNames: ['dec', 'ra'],
        dataType: 'complex64',
      }),
      tinyArray({ scale_factor: 2 }),
    ]) {
      const { context } = memoryGroup({ 'SKY/zarr.json': array })
      await expect(astroZarrReader.open(context)).rejects.toMatchObject(unsupported)
    }
    for (const coord of [
      zarrV3ArrayMetadata({ shape: [2], chunkShape: [2], dimensionNames: ['ra'] }),
      zarrV3ArrayMetadata({ shape: [3], chunkShape: [3], dimensionNames: ['dec'] }),
      zarrV3ArrayMetadata({
        shape: [3],
        chunkShape: [3],
        dimensionNames: ['ra'],
        dataType: 'float64',
        fillValue: 'NaN',
      }),
    ]) {
      const { context } = memoryGroup({ 'SKY/zarr.json': tinyArray(), 'ra/zarr.json': coord })
      await expect(astroZarrReader.open(context)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
  })
})

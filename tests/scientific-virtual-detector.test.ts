import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { RasterBlock } from '../src/raster.ts'
import {
  normalizeScientificDatasetDescriptor,
  type ScientificDataset,
} from '../src/scientific/dataset.ts'
import { getScientificDatasetIdentity } from '../src/scientific/reader.ts'
import { empadReader } from '../src/scientific/readers/empad.ts'
import { h5oinaReader } from '../src/scientific/readers/h5oina.ts'
import {
  reduceVirtualDetector,
  type VirtualDetectorOptions,
} from '../src/scientific/virtual-detector.ts'
import { MemorySource } from '../src/source.ts'
import { HostileSource } from './hostile-source.ts'

const folder = 'tests/fixtures/scientific-containers/'
const selection: VirtualDetectorOptions = {
  detectorAxes: ['kx', 'ky'],
  scanAxes: ['scanX', 'scanY'],
  x: 1,
  y: 1,
  width: 2,
  height: 1,
  reduction: 'sum',
}

const empad = async (reads: number[][] = []) => {
  const raw = new HostileSource(readFileSync(`${folder}scan_x3_y2.raw`))
  const doc = await empadReader.open({
    primary: {
      id: 'xml',
      name: 'scan.empad.xml',
      source: new MemorySource(readFileSync(`${folder}scan.empad.xml`)),
    },
    companions: {
      async resolve(request) {
        if (request.kind !== 'relative-name' || request.name !== 'scan_x3_y2.raw') return undefined
        return {
          id: 'raw',
          name: request.name,
          source: {
            size: raw.size,
            read(offset, length) {
              reads.push([offset, length])
              return raw.read(offset, length)
            },
          },
        }
      },
    },
  })
  return doc.openDataset('diffraction')
}

const values = async (
  ds: ScientificDataset,
  displayAxes: readonly [string, string] = selection.scanAxes,
  region: { x?: number; y?: number; width?: number; height?: number; signal?: AbortSignal } = {},
) => {
  const samples: number[] = []
  for await (const block of ds.readPlane({ displayAxes, fixedIndices: [], ...region })) {
    expect(block.format).toEqual({ sampleType: 'float64', channels: 1, planar: false })
    const data = new DataView(block.data.buffer, block.data.byteOffset, block.data.length)
    for (let y = 0; y < block.height; y++)
      for (let x = 0; x < block.width; x++) samples.push(data.getFloat64(y * block.stride + x * 8))
    block.release?.()
  }
  return samples
}

const sourceWith = (
  readPlane: ScientificDataset['readPlane'],
  other = 1,
  side = 8,
): ScientificDataset => ({
  descriptor: normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: [
      ...['kx', 'ky'].map((id) => ({
        id,
        kind: 'index',
        length: side,
        coordinates: { type: 'index' },
      })),
      {
        id: 'scanX',
        kind: 'space',
        length: 1,
        unit: 'nm',
        coordinates: { type: 'linear', origin: 2, step: -0.5 },
      },
      {
        id: 'scanY',
        kind: 'space',
        length: 1,
        unit: 'nm',
        coordinates: { type: 'linear', origin: 3, step: 2 },
      },
      { id: 'other', kind: 'index', length: other, coordinates: { type: 'index' } },
    ],
    sampleType: 'float64',
    components: [{ id: 'v', kind: 'intensity', unit: 'count' }],
    noDataValue: -999,
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'ordered-axis-pairs', pairs: [['kx', 'ky']] },
    },
  }),
  readPlane,
})

const row = (y: number, samples: number[], release?: () => void): RasterBlock => {
  const data = new Uint8Array(8 * samples.length + 4)
  const view = new DataView(data.buffer)
  for (const [i, value] of samples.entries()) view.setFloat64(i * 8, value)
  return {
    x: 1,
    y,
    width: samples.length,
    height: 1,
    stride: data.length,
    format: { sampleType: 'float64', channels: 1, planar: false },
    data,
    ...(release ? { release } : {}),
  }
}

describe('Virtual detector scan maps', () => {
  it('reduces an asymmetric EMPAD window and reads only selected scan cells and gates', async () => {
    const reads: number[][] = []
    const source = await empad(reads)
    const map = reduceVirtualDetector(source, selection)
    expect(reads).toEqual([])
    expect(await values(map, selection.scanAxes, { x: 1, y: 1, width: 2, height: 1 })).toEqual([
      800259.5, 1000259.5,
    ])
    expect(reads).toEqual([4, 5].map((cell) => [4 * (cell * 128 * 130 + 129), 8]))
    expect(await values(map)).toEqual([259.5, 200259.5, 400259.5, 600259.5, 800259.5, 1000259.5])
    const swapped = reduceVirtualDetector(source, { ...selection, scanAxes: ['scanY', 'scanX'] })
    expect(await values(swapped, ['scanY', 'scanX'])).toEqual([
      259.5, 600259.5, 200259.5, 800259.5, 400259.5, 1000259.5,
    ])
  })

  it('keeps configuration-specific cache identities linked to the source resources', async () => {
    const source = await empad()
    const parent = getScientificDatasetIdentity(source)
    const sum = getScientificDatasetIdentity(reduceVirtualDetector(source, selection))
    expect(sum?.resources).toEqual(parent?.resources)
    expect(sum?.reader.id).toBe('purejsimage/virtual-detector')
    expect(sum).not.toEqual(parent)
    expect(sum).toEqual(
      getScientificDatasetIdentity(reduceVirtualDetector(source, { ...selection })),
    )
    for (const change of [{ x: 0 }, { y: 0 }, { reduction: 'mean' }] as const)
      expect(sum).not.toEqual(
        getScientificDatasetIdentity(reduceVirtualDetector(source, { ...selection, ...change })),
      )
  })

  it('preserves shuffled H5OINA map coordinates when reducing processed patterns', async () => {
    const doc = await h5oinaReader.open({
      primary: {
        id: 'scan',
        name: 'scan.h5oina',
        source: new HostileSource(readFileSync(`${folder}scan.h5oina`)),
      },
    })
    try {
      const source = await doc.openDataset('/1/EBSD/Data/Processed Patterns')
      const options: VirtualDetectorOptions = {
        ...selection,
        detectorAxes: ['patternX', 'patternY'],
        scanAxes: ['x', 'y'],
      }
      const map = reduceVirtualDetector(source, options)
      expect(map.descriptor.axes).toEqual(
        options.scanAxes.map((id) => source.descriptor.axes.find((axis) => axis.id === id)),
      )
      expect(await values(map, options.scanAxes)).toEqual([11, 31, 51, 71, 91, 111])
      const mean = reduceVirtualDetector(source, { ...options, reduction: 'mean' })
      expect(await values(mean, options.scanAxes, { x: 1, y: 0, width: 1, height: 2 })).toEqual([
        15.5, 45.5,
      ])
    } finally {
      await doc.close?.()
    }
  })

  it('excludes missing and non-finite contributions, reorders tiles and preserves units', async () => {
    let released = 0
    const release = () => {
      released++
    }
    const source = sourceWith(async function* (request) {
      expect(request.fixedIndices).toContainEqual({ axisId: 'other', index: 0 })
      yield row(2, [NaN, 6, -999], release)
      yield row(1, [2, Infinity, 4], release)
    })
    const map = reduceVirtualDetector(source, {
      ...selection,
      width: 3,
      height: 2,
      reduction: 'mean',
    })
    expect(map.descriptor.axes[0]).toMatchObject({
      unit: 'nm',
      coordinates: { origin: 2, step: -0.5 },
    })
    expect(map.descriptor.components).toEqual([
      expect.objectContaining({ unit: 'count', kind: 'scalar' }),
    ])
    expect(map.descriptor.metadata).toMatchObject({
      virtualDetector: { width: 3, height: 2, reduction: 'mean' },
    })
    expect(await values(map)).toEqual([4])
    expect(released).toBe(2)
    const empty = sourceWith(async function* () {
      yield row(1, [NaN, -999])
    })
    expect(await values(reduceVirtualDetector(empty, selection))).toEqual([NaN])
    const precise = sourceWith(async function* () {
      yield row(1, [1e18, 1, -1e18])
    })
    expect(await values(reduceVirtualDetector(precise, { ...selection, width: 3 }))).toEqual([1])
  })

  it('uses the selected level zero scan calibration and preserves valid zeros', async () => {
    const source = sourceWith(async function* () {
      yield row(1, [0, 4])
    })
    const descriptor = normalizeScientificDatasetDescriptor({
      ...source.descriptor,
      levels: [
        {
          level: 0,
          axisLengths: source.descriptor.axes.map(({ id, length }) => ({ axisId: id, length })),
          axisCoordinates: [
            { axisId: 'scanX', coordinates: { type: 'linear', origin: 7, step: -1 } },
          ],
          spatialReference: {
            crs: { kind: 'unknown' },
            pixelInterpretation: 'unspecified',
            noData: { kind: 'scalar', value: '' },
          },
        },
      ],
    })
    const map = reduceVirtualDetector(
      { ...source, descriptor },
      { ...selection, reduction: 'mean' },
    )
    expect(map.descriptor.axes[0]?.coordinates).toMatchObject({ origin: 7, step: -1 })
    expect(await values(map)).toEqual([2])
  })

  it('forwards cancellation, releases borrowed blocks and stops before another read', async () => {
    const controller = new AbortController()
    let released = 0
    const source = sourceWith(async function* (request) {
      expect(request.signal).toBe(controller.signal)
      controller.abort(new Error('Stop scan'))
      yield row(1, [1, 2], () => {
        released++
      })
      throw new Error('Read after abort')
    })
    const map = reduceVirtualDetector(source, selection)
    await expect(values(map, selection.scanAxes, { signal: controller.signal })).rejects.toThrow(
      'Stop scan',
    )
    expect(released).toBe(1)
  })

  it.each(['partial', 'outside', 'duplicate', 'truncated', 'wrong type'])(
    'rejects %s blocks and releases them',
    async (kind) => {
      let released = 0
      const source = sourceWith(async function* () {
        const block = row(1, [1, 2], () => {
          released++
        })
        if (kind === 'partial') yield { ...block, width: 1 }
        if (kind === 'outside') yield { ...block, x: 0 }
        if (kind === 'duplicate') {
          yield block
          yield block
        }
        if (kind === 'truncated') yield { ...block, data: block.data.subarray(0, 4) }
        if (kind === 'wrong type')
          yield { ...block, format: { ...block.format, sampleType: 'uint8' } }
      })
      await expect(values(reduceVirtualDetector(source, selection))).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      })
      expect(released).toBe(kind === 'duplicate' ? 2 : 1)
    },
  )

  it('bounds detector workspace and refuses pre-cancelled scan reads', async () => {
    const source = sourceWith(
      () => {
        throw new Error('Unexpected detector read')
      },
      1,
      8192,
    )
    expect(() =>
      reduceVirtualDetector(source, { ...selection, width: 4097, height: 4096 }),
    ).toThrow('16,777,216')
    const ds = reduceVirtualDetector(source, selection)
    await expect(
      values(ds, selection.scanAxes, {
        signal: AbortSignal.abort(new Error('Cancelled before reading')),
      }),
    ).rejects.toThrow('Cancelled before reading')
  })

  it('validates distinct axes, supported pairs, extra axes and detector extents before reads', () => {
    const source = sourceWith(() => {
      throw new Error('Unexpected detector read')
    })
    for (const change of [
      { scanAxes: ['kx', 'scanY'] },
      { scanAxes: ['x', 'scanY'] },
      { detectorAxes: ['ky', 'kx'] },
      { width: 0 },
      { height: 0 },
      { x: 1.5 },
      { y: 8 },
      { width: 8 },
    ] as const)
      expect(() => reduceVirtualDetector(source, { ...selection, ...change })).toThrow()
    expect(() => reduceVirtualDetector(sourceWith(source.readPlane, 2), selection)).toThrow(
      'non-singleton',
    )
  })
})

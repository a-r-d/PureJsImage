import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  createVirtualOmeZarrStore,
  normalizeScientificDatasetDescriptor,
  type ScientificDataset,
} from '../src/scientific/index.ts'
import { cziReader } from '../src/scientific/readers/czi.ts'
import { nd2Reader } from '../src/scientific/readers/nd2.ts'
import { omeZarrReader } from '../src/scientific/readers/ome-zarr.ts'
import { MemorySource } from '../src/source.ts'

const file = (name: string) => ({
  name,
  id: 'primary',
  source: new MemorySource(readFileSync(`tests/fixtures/scientific-containers/${name}`)),
})
const decode = (bytes: Uint8Array | undefined): unknown =>
  JSON.parse(new TextDecoder().decode(bytes))
const nd2 = async () => {
  const doc = await nd2Reader.open({ primary: file('lossless.nd2') })
  return doc.openDataset('image')
}
const volume = { tileSize: 2, fixedIndices: [{ axisId: 'time', index: 1 }], includeZ: true }

describe('read-only virtual OME-Zarr', () => {
  it('defers CZI plane reads and pads a clipped right edge without reading its neighbors', async () => {
    const doc = await cziReader.open({ primary: file('mosaic.czi') })
    const image = await doc.openDataset('scene-0')
    const regions: unknown[] = []
    const store = createVirtualOmeZarrStore(
      {
        descriptor: image.descriptor,
        readPlane(selection) {
          regions.push(selection)
          return image.readPlane(selection)
        },
      },
      { fixedIndices: [], tileSize: 2 },
    )
    const metadata = await store.get('/0/.zarray')
    expect(decode(metadata)).toMatchObject({
      shape: [2, 5],
      chunks: [2, 2],
      dtype: '>u2',
      order: 'C',
    })
    metadata?.fill(0)
    expect(decode(await store.get('0/.zarray'))).toMatchObject({ shape: [2, 5] })
    for (const key of [
      '0/0.3',
      '0/0.-1',
      '0/1.0',
      '0/0.1.0',
      '0/0.01',
      '0/../.zgroup',
      '//0/0.1',
      '0/0.1\n',
      '0/0.1.',
      'zarr.json',
    ])
      expect(await store.get(key)).toBeUndefined()
    await expect(store.get('/0/0.0', { signal: AbortSignal.abort() })).rejects.toThrow()
    expect(regions).toHaveLength(0)
    expect(await store.get('/0/0.2')).toEqual(Uint8Array.of(0, 5, 0, 0, 0, 10, 0, 0))
    expect(regions).toMatchObject([{ x: 4, y: 0, width: 1, height: 2 }])
    expect(await store.get('/0/0.1')).toEqual(Uint8Array.of(0, 3, 0, 4, 0, 8, 0, 9))
  })
  it('keeps a descending Nikon Z stack in physical order and round trips through the strict NGFF reader', async () => {
    const dataset = await nd2()
    const store = createVirtualOmeZarrStore(dataset, volume)
    expect(store.dataset).toBe(dataset)
    expect(decode(await store.get('.zattrs'))).toMatchObject({
      multiscales: [
        {
          version: '0.4',
          axes: [{ name: 'z', unit: 'micrometer' }, { name: 'y' }, { name: 'x' }],
          datasets: [
            {
              path: '0',
              coordinateTransformations: [
                { type: 'scale', scale: [0.5, 0.125, 0.125] },
                { type: 'translation', translation: [-0.5, 0, 0] },
              ],
            },
          ],
        },
      ],
    })
    const group = await store.get('.zgroup')
    if (!group) throw new Error('missing virtual group')
    const doc = await omeZarrReader.open({
      primary: { name: '.zgroup', id: 'primary', source: new MemorySource(group) },
      companions: {
        async resolve(request) {
          const key = request.kind === 'relative-name' ? request.name : request.relativeName
          if (!key) return
          const data = await store.get(key)
          if (data) return { id: key, name: key, source: new MemorySource(data) }
        },
      },
    })
    const summary = doc.datasets[0]
    if (!summary) throw new Error('missing NGFF dataset')
    const reopened = await doc.openDataset(summary.id)
    const again = createVirtualOmeZarrStore(reopened, {
      fixedIndices: [],
      includeZ: true,
      tileSize: 2,
    })
    expect(decode(await again.get('.zattrs'))).toEqual(decode(await store.get('.zattrs')))
    expect(await again.get('0/1.0.1')).toEqual(await store.get('0/1.0.1'))
    for (const [z, expected] of [
      [0, [301, 302, 304, 305]],
      [1, [201, 202, 204, 205]],
    ] as const) {
      const values: number[] = []
      for await (const block of reopened.readPlane({
        displayAxes: ['x', 'y'],
        fixedIndices: [{ axisId: 'z', index: z }],
        x: 1,
        width: 2,
      })) {
        const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
        for (let y = 0; y < block.height; y++)
          for (let x = 0; x < block.width; x++)
            values[(block.y + y) * 2 + block.x + x - 1] = view.getUint16(y * block.stride + x * 2)
        block.release?.()
      }
      expect(values).toEqual(expected)
    }
    await doc.close?.()
  })
  it('rejects ambiguous mappings, large allocations and irregular depth before I/O', async () => {
    const source = await nd2()
    const dataset: ScientificDataset = {
      descriptor: normalizeScientificDatasetDescriptor({
        ...source.descriptor,
        axes: source.descriptor.axes.map((axis) =>
          axis.id === 'z' ? { ...axis, coordinates: { type: 'lookup', values: [0, 1] } } : axis,
        ),
      }),
      readPlane() {
        throw new Error('Unexpected read')
      },
    }
    expect(() => createVirtualOmeZarrStore(dataset, volume)).toThrow(/regular/)
    expect(() => createVirtualOmeZarrStore(source, { ...volume, tileSize: 1025 })).toThrow(
      /tile size/,
    )
    expect(() => createVirtualOmeZarrStore(source, { fixedIndices: [] })).toThrow(/non-singleton/)
    expect(() =>
      createVirtualOmeZarrStore(source, {
        ...volume,
        fixedIndices: [...volume.fixedIndices, { axisId: 'z', index: 0 }],
      }),
    ).toThrow(/repeats/)
  })
})

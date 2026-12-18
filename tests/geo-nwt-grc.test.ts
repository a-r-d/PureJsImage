import { describe, expect, it } from 'vitest'
import { nwtGrcReader } from '../src/geo/readers/nwt-grc.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'
import { grcBytes, indices, northwoodHeader } from './helpers/northwood.ts'

function context(source: ImageSource) {
  return { primary: { id: 'map', source } }
}
async function open(source: ImageSource) {
  const doc = await nwtGrcReader.open(context(source))
  const ds = await doc.openDataset('grid')
  const view = ds.createView({
    levelId: ds.descriptor.primaryLevelId,
    nonSpatial: [],
    spatialDimensions: ['x', 'y'],
    sourceBands: [0],
  })
  async function crop(x: number, y: number, width: number, height: number, signal?: AbortSignal) {
    const samples: number[] = []
    for await (const t of view.readPixelRegion({
      region: { x, y, width, height },
      ...(signal ? { signal } : {}),
    })) {
      try {
        if (!(t.data instanceof Uint8Array)) throw Error('Expected native class codes')
        for (let j = 0; j < t.height; j++)
          samples.push(...t.data.subarray(j * t.rowStrideElements, j * t.rowStrideElements + width))
      } finally {
        t.release()
      }
    }
    return samples
  }
  return { ds, crop }
}
describe('Northwood classified grid', () => {
  it('reads the class table, transparent zero and center bounds without a sidecar', async () => {
    const source = new MemorySource(grcBytes())
    expect((await nwtGrcReader.probe(context(source))).confidence).toBeGreaterThan(0)
    const { ds, crop } = await open(source)
    expect(ds.descriptor.grid).toMatchObject({
      pixelToWorld: [0.25, 0, -12.125, 0, -0.25, 43.625],
      pixelRegistration: 'pixel-is-area',
      noData: { kind: 'scalar', value: 0 },
    })
    expect(ds.descriptor.spatialReference.state).toBe('unknown')
    expect(ds.descriptor.bands[0]).toMatchObject({
      colorInterpretation: 'palette',
      categorical: true,
      noData: 0,
      categories: [
        { value: 0, label: 'No Data', color: '#ffffff00' },
        { value: 1, label: 'Hill', color: '#1020f0ff' },
        { value: 2, label: 'Valley', color: '#11d229ff' },
        { value: 3, label: 'Forest', color: '#c7000dff' },
      ],
    })
    expect(await crop(0, 0, 5, 3)).toEqual(indices)
    expect(await crop(2, 1, 3, 2)).toEqual([1, 2, 0, 2, 0, 3])
  })
  it('reads only the header, table and selected row spans on a 1.92 GB source', async () => {
    const header = northwoodHeader('HGPC8', 64000, 30000)
    header[1023] = 2
    const tail = grcBytes().subarray(1039)
    const start = 1024 + 64000 * 30000
    const reads: number[][] = []
    const { crop } = await open({
      size: start + tail.length,
      async read(offset, length) {
        reads.push([offset, length])
        if (offset === 0 && length === 1024) return header
        if (offset === start && length === tail.length) return tail
        if (length !== 3) throw Error('Unbounded read')
        return Uint8Array.of(2, 0, 3)
      },
    })
    expect(reads).toEqual([
      [0, 1024],
      [start, tail.length],
    ])
    reads.length = 0
    expect(await crop(63997, 29967, 3, 33)).toEqual(
      Array.from({ length: 33 }, () => [2, 0, 3]).flat(),
    )
    expect(reads).toEqual(Array.from({ length: 33 }, (_, i) => [start - 3 - (32 - i) * 64000, 3]))
    await expect(crop(0, 0, 3, 1, AbortSignal.abort())).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(reads).toHaveLength(33)
  })
  it('rejects unknown indices when selected', async () => {
    const bytes = grcBytes()
    bytes[1024] = 4
    const { crop } = await open(new MemorySource(bytes))
    expect(await crop(1, 0, 2, 1)).toEqual([3, 2])
    await expect(crop(0, 0, 1, 1)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })
  it('distinguishes the numeric grid and rejects unverified profiles', async () => {
    expect(
      (await nwtGrcReader.probe(context(new MemorySource(northwoodHeader('HGPC1', 5, 3)))))
        .confidence,
    ).toBe(0)
    for (const [offset, value] of [
      [8, 0],
      [9, 1],
      [512, 65],
      [1023, 1],
      [1041, 2],
      [1043, 1],
      [1050, 255],
    ] as const) {
      const bytes = grcBytes()
      bytes[offset] = value
      await expect(open(new MemorySource(bytes))).rejects.toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
      })
    }
    const bytes = grcBytes()
    new DataView(bytes.buffer).setFloat64(29, 42, true)
    await expect(open(new MemorySource(bytes))).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
  })
  it('checks header, grid dimensions, class record sizes and terminator', async () => {
    const data = grcBytes()
    for (const length of [1023, 1039, 1046, 1052, data.length - 1]) {
      await expect(open(new MemorySource(data.subarray(0, length)))).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      })
    }
    for (const offset of [0, 9, 13, 1048, data.length - 1]) {
      const bytes = grcBytes()
      if (offset === 13) new DataView(bytes.buffer).setFloat64(13, NaN, true)
      else bytes[offset] = offset >= 1048 ? 255 : 0
      await expect(open(new MemorySource(bytes))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
  })
})

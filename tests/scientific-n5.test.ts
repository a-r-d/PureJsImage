import { deflateSync, gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { createScientificFileContext } from '../src/scientific/browser.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { n5Reader } from '../src/scientific/readers/n5.ts'
import { neuroglancerReader } from '../src/scientific/readers/neuroglancer.ts'
import { directoryContext, directoryFile, directoryPlane } from './helpers/scientific-directory.ts'

const attrs = {
  dimensions: [5, 2],
  blockSize: [3, 2],
  dataType: 'uint8',
  compression: { type: 'raw' },
}
const xy = { displayAxes: ['x', 'y'], fixedIndices: [] } as const
const open = async (meta: unknown, files: Record<string, Uint8Array> = {}) => {
  const { context, paths, reads } = directoryContext(meta, files)
  const doc = await n5Reader.open(context)
  return { dataset: await doc.openDataset('image-0'), doc, paths, reads }
}
const chunk = (shape: number[], values: Uint8Array) => {
  const header = Buffer.alloc(4 + 4 * shape.length)
  header.writeUInt16BE(shape.length, 2)
  for (const [i, n] of shape.entries()) header.writeUInt32BE(n, 4 + 4 * i)
  return Buffer.concat([header, values])
}

describe('N5 directory arrays', () => {
  it('recognizes root dataset attributes and resolves gzip chunks from a browser directory', async () => {
    const primary = directoryFile('sample.n5/attributes.json')
    const context = createScientificFileContext(primary, {
      companions: [directoryFile('sample.n5/0/0/0'), directoryFile('sample.n5/1/0/0')],
    })
    const registry = new ScientificReaderRegistry([n5Reader, neuroglancerReader])
    const doc = await registry.open(context)
    expect(doc.reader.id).toBe('purejsimage/n5')
    const dataset = await doc.openDataset('image-0')
    expect(dataset.descriptor.axes).toMatchObject([
      { id: 'x', length: 4, unit: 'um', coordinates: { origin: 0, step: 0.5 } },
      { id: 'y', length: 3, unit: 'um', coordinates: { origin: 0, step: 0.5 } },
      { id: 'z', length: 2, unit: 'um', coordinates: { origin: 0, step: 2 } },
    ])
    const data = await directoryPlane(dataset, {
      displayAxes: xy.displayAxes,
      fixedIndices: [{ axisId: 'z', index: 1 }],
      x: 2,
      y: 1,
      width: 2,
      height: 2,
    })
    expect([0, 2, 4, 6].map((i) => data.readUInt16BE(i))).toEqual([107, 108, 111, 112])
    await expect(
      n5Reader.probe(directoryContext({ zarr_format: 3, attributes: attrs }).context),
    ).resolves.toEqual({ confidence: 0 })
  })
  it('clips padded edges, reads only selected raw bytes and fills absent blocks with zero', async () => {
    const padded = chunk([3, 2], Uint8Array.of(3, 4, 99, 8, 9, 99))
    const { dataset, paths, reads } = await open(attrs, { '1/0': padded })
    expect(paths).toEqual([])
    expect([...(await directoryPlane(dataset, { ...xy, x: 4, width: 1 }))]).toEqual([4, 9])
    expect(paths).toEqual(['1/0'])
    expect(reads).toEqual([
      [0, 12],
      [13, 1],
      [16, 1],
    ])
    expect([...(await directoryPlane(dataset, xy))]).toEqual([0, 0, 0, 3, 4, 0, 0, 0, 8, 9])
    const { context } = directoryContext(attrs)
    await expect(n5Reader.open({ primary: context.primary })).rejects.toThrow('companion')
    expect((await n5Reader.open(context)).datasets[0]?.identity).not.toEqual(
      (await n5Reader.open(context)).datasets[0]?.identity,
    )
  })
  it('honors first-axis-fastest order, higher-dimensional chunk coordinates and the legacy compression key', async () => {
    const metadata = {
      dimensions: [2, 1, 5, 6],
      blockSize: [2, 1, 3, 2],
      axes: ['u', 'v', 'c', 't'],
      compressionType: 'raw',
      dataType: 'int16',
    }
    const data = Buffer.alloc(16)
    for (let i = 0; i < 8; i++) data.writeInt16BE(i - 11, i * 2)
    const { dataset, paths, reads } = await open(metadata, { '0/0/1/2': chunk([2, 1, 2, 2], data) })
    const plane = await directoryPlane(dataset, {
      displayAxes: ['u', 'v'],
      fixedIndices: [
        { axisId: 't', index: 5 },
        { axisId: 'c', index: 4 },
      ],
    })
    expect([plane.readInt16BE(), plane.readInt16BE(2)]).toEqual([-5, -4])
    expect(paths).toEqual(['0/0/1/2'])
    expect(reads).toEqual([
      [0, 20],
      [32, 4],
    ])
  })
  it('decodes zlib members, validates exact output sizes and checks gzip integrity', async () => {
    const values = Uint8Array.of(1, 2, 3, 4, 5, 6)
    const metadata = { ...attrs, compression: { type: 'gzip', useZlib: true } }
    const { dataset } = await open(metadata, { '0/0': chunk([3, 2], deflateSync(values)) })
    expect([...(await directoryPlane(dataset, { ...xy, width: 3 }))]).toEqual([...values])
    const gzip = { ...attrs, compression: { type: 'gzip' } }
    for (const encoded of [
      gzipSync(values.subarray(1)),
      gzipSync(values).subarray(0, 14),
      gzipSync(Buffer.alloc(7)),
    ]) {
      const { dataset } = await open(gzip, { '0/0': chunk([3, 2], encoded) })
      await expect(directoryPlane(dataset, xy)).rejects.toThrow(/gzip/i)
    }
  })
  it('rejects damaged headers, invalid extents, variable-length blocks and unsupported compressors', async () => {
    const raw = chunk([3, 2], Buffer.alloc(6))
    const variable = Buffer.from(raw)
    variable.writeUInt16BE(1)
    for (const bad of [
      variable,
      raw.subarray(0, 4),
      raw.subarray(0, -1),
      chunk([2, 2], Buffer.alloc(4)),
      chunk([3, 2, 1], Buffer.alloc(6)),
    ]) {
      const { dataset } = await open(attrs, { '0/0': bad })
      await expect(directoryPlane(dataset, xy)).rejects.toThrow('N5')
    }
    for (const patch of [
      { blockSize: [2] },
      { dimensions: [2, -1] },
      { compression: { type: 'bzip2' } },
      { compression: { type: 'gzip', useZlib: 1 } },
      { dataType: 'object' },
      { axes: ['x', 'x'] },
    ]) {
      await expect(open({ ...attrs, ...patch })).rejects.toThrow()
    }
  })
  it('bounds block dimensions, chunk counts and cancellation before touching companions', async () => {
    await expect(open({ ...attrs, blockSize: [10000, 10000] })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
    const { dataset, paths } = await open({ ...attrs, dimensions: [65537, 1], blockSize: [1, 1] })
    await expect(directoryPlane(dataset, xy)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    await expect(
      directoryPlane(dataset, { ...xy, width: 1, signal: AbortSignal.abort(new Error('stop')) }),
    ).rejects.toThrow('stop')
    expect(paths).toEqual([])
  })
})

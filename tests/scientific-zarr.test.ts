import { describe, expect, it } from 'vitest'
import { createScientificFileContext } from '../src/scientific/browser.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { astroZarrReader } from '../src/scientific/readers/astro-zarr.ts'
import { omeZarrReader } from '../src/scientific/readers/ome-zarr.ts'
import { createZarrReader, zarrReader } from '../src/scientific/readers/zarr.ts'
import { directoryContext, directoryFile, directoryPlane } from './helpers/scientific-directory.ts'

const registry = new ScientificReaderRegistry([omeZarrReader, astroZarrReader, zarrReader])
const v3 = {
  zarr_format: 3,
  node_type: 'array',
  shape: [2, 3],
  data_type: 'uint8',
  chunk_grid: { name: 'regular', configuration: { chunk_shape: [1, 2] } },
  chunk_key_encoding: { name: 'default', configuration: { separator: '/' } },
  fill_value: 44,
  codecs: [{ name: 'bytes', configuration: { endian: 'little' } }],
}
const v2 = {
  zarr_format: 2,
  dtype: '|u1',
  shape: [2, 3],
  chunks: [1, 2],
  compressor: null,
  order: 'C',
  fill_value: 0,
  filters: null,
}
const group = { zarr_format: 3, node_type: 'group', attributes: {} }
const selection = { displayAxes: ['dim1', 'dim0'], fixedIndices: [] } as const

describe('Generic Zarr', () => {
  it('keeps unnamed v3 axes neutral and requires a complete explicit plane selection', async () => {
    const root = 'sample-array.zarr/'
    const context = createScientificFileContext(directoryFile(`${root}zarr.json`), {
      companions: ['c/0/0/0', 'c/0/0/1', 'c/1/0/0', 'c/1/0/1'].map((key) =>
        directoryFile(root + key),
      ),
    })
    const doc = await registry.open(context)
    expect(doc.reader.id).toBe('purejsimage/zarr')
    const dataset = await doc.openDataset('array')
    expect(dataset.descriptor.axes.map(({ id, length, kind }) => [id, length, kind])).toEqual([
      ['dim0', 2, 'index'],
      ['dim1', 3, 'index'],
      ['dim2', 4, 'index'],
    ])
    expect(dataset.descriptor.metadata).toMatchObject({
      dimensionNames: [null, null, null],
      chunkShape: [1, 3, 2],
    })
    await expect(directoryPlane(dataset, selection)).rejects.toThrow('dim2')
    await expect(
      directoryPlane(dataset, { displayAxes: ['x', 'y'], fixedIndices: [] }),
    ).rejects.toThrow('display axis')
    const crop = await directoryPlane(dataset, {
      displayAxes: ['dim2', 'dim1'],
      fixedIndices: [{ axisId: 'dim0', index: 1 }],
      x: 1,
      y: 1,
      width: 2,
      height: 2,
    })
    expect([0, 2, 4, 6].map((i) => crop.readUInt16BE(i))).toEqual([106, 107, 110, 111])
    const transposed = await directoryPlane(dataset, {
      displayAxes: ['dim0', 'dim2'],
      fixedIndices: [{ axisId: 'dim1', index: 1 }],
      y: 1,
      height: 2,
    })
    expect([0, 2, 4, 6].map((i) => transposed.readUInt16BE(i))).toEqual([6, 106, 7, 107])
    await doc.close?.()
  })
  it('reads v2 .zattrs names, a gzip Fortran-order matrix and a series crossing time chunks', async () => {
    const root = 'sample-v2.zarr/'
    const context = createScientificFileContext(directoryFile(`${root}.zarray`), {
      companions: ['.zattrs', '0.0.0', '1.0.0'].map((key) => directoryFile(root + key)),
    })
    const doc = await registry.open(context)
    expect(doc.datasets[0]).toMatchObject({ id: 'array', name: 'Sample counts' })
    const dataset = await doc.openDataset('array')
    expect(dataset.descriptor.axes.map((a) => a.id)).toEqual(['t', 'row', 'column'])
    expect(dataset.descriptor.metadata).toMatchObject({
      attributes: { units: 'adu' },
      zarrFormat: 2,
    })
    const crop = await directoryPlane(dataset, {
      displayAxes: ['row', 'column'],
      fixedIndices: [{ axisId: 't', index: 1 }],
      width: 2,
      height: 2,
    })
    expect([0, 2, 4, 6].map((i) => crop.readUInt16BE(i))).toEqual([101, 105, 102, 106])
    const series = dataset.readSeries?.({
      axisId: 't',
      fixedIndices: [
        { axisId: 'row', index: 2 },
        { axisId: 'column', index: 3 },
      ],
    })
    if (!series) throw new Error('Missing Zarr series')
    const values = []
    for await (const b of series) {
      const data = Buffer.from(b.data)
      for (let i = 0; i < b.length; i++) values.push(data.readUInt16BE(i * 2))
      b.release?.()
    }
    expect(values).toEqual([12, 112])
    await doc.close?.()
  })
  it('resolves only intersecting chunks, fills absent samples and invalidates readers on close', async () => {
    const { context, paths } = directoryContext(v3, { 'c/0/0': Uint8Array.of(1, 2) })
    const doc = await zarrReader.open(context)
    const dataset = await doc.openDataset('array')
    expect(paths).toEqual([])
    const request = { ...selection, x: 1, width: 2, height: 1 }
    expect([...(await directoryPlane(dataset, request))]).toEqual([2, 44])
    expect(paths).toEqual(['c/0/0', 'c/0/1'])
    await expect(
      directoryPlane(dataset, { ...selection, signal: AbortSignal.abort(new Error('stop')) }),
    ).rejects.toThrow('stop')
    await doc.close?.()
    await expect(directoryPlane(dataset, request)).rejects.toThrow('closed')
    await expect(doc.openDataset('array')).rejects.toThrow('closed')
    expect(paths).toHaveLength(2)
  })
  it('resolves renamed array metadata against its directory even when root chunks exist', async () => {
    const { context, paths } = directoryContext(v2, {
      '0.0': Uint8Array.of(90, 80),
      '.zattrs': Buffer.from(JSON.stringify({ _ARRAY_DIMENSIONS: ['y', 'x'] })),
      'nested/0.0': Uint8Array.of(10, 20),
      'nested/.zattrs': Buffer.from(JSON.stringify({ _ARRAY_DIMENSIONS: ['y', 'x'] })),
    })
    const doc = await registry.open({
      ...context,
      primary: { ...context.primary, name: 'nested/renamed' },
    })
    const array = await doc.openDataset('array')
    const plane = await directoryPlane(array, {
      displayAxes: ['x', 'y'],
      fixedIndices: [],
      width: 2,
      height: 1,
    })
    expect([...plane]).toEqual([10, 20])
    expect(paths).toContain('nested/0.0')
    expect(paths).not.toContain('0.0')
    await doc.close?.()
  })
  it('opens explicit named arrays under a group without listing or opening unrelated children', async () => {
    const metadata = { ...v3, dimension_names: [null, 'dim0'] }
    const { context, paths } = directoryContext(group, {
      'nested/a/zarr.json': Buffer.from(JSON.stringify(metadata)),
      'b/zarr.json': Buffer.from(JSON.stringify(v3)),
      'nested/a/c/1/0': Uint8Array.of(7, 8),
    })
    await expect(zarrReader.probe(context)).resolves.toEqual({ confidence: 0 })
    await expect(zarrReader.open(context)).rejects.toThrow('arrayPaths')
    const reader = createZarrReader({ arrayPaths: ['nested/a', 'b'] })
    const doc = await reader.open(context)
    expect(doc.datasets.map((e) => e.id)).toEqual(['nested/a', 'b'])
    expect(paths).toEqual(['nested/a/zarr.json', 'b/zarr.json'])
    const dataset = await doc.openDataset('nested/a')
    expect(dataset.descriptor.axes.map((a) => a.id)).toEqual(['_dim0', 'dim0'])
    const crop = await directoryPlane(dataset, {
      displayAxes: ['dim0', '_dim0'],
      fixedIndices: [],
      width: 2,
      y: 1,
      height: 1,
    })
    expect([...crop]).toEqual([7, 8])
    expect(paths.at(-1)).toBe('nested/a/c/1/0')
    await doc.close?.()
  })
  it('supports rank-one v2 arrays and a named group path', async () => {
    const metadata = { ...v2, shape: [3], chunks: [2] }
    const { context } = directoryContext(
      { zarr_format: 2 },
      {
        'data/.zarray': Buffer.from(JSON.stringify(metadata)),
        'data/.zattrs': Buffer.from(JSON.stringify({ _ARRAY_DIMENSIONS: ['energy'] })),
        'data/0': Uint8Array.of(11, 22),
        'data/1': Uint8Array.of(33, 0),
      },
    )
    const doc = await createZarrReader({ arrayPaths: ['data'] }).open(context)
    const data = await doc.openDataset('data')
    expect(data.descriptor.capabilities.planeReads.kind).toBe('none')
    const series = data.readSeries?.({ axisId: 'energy', fixedIndices: [] })
    if (!series) throw new Error('Missing Zarr series')
    const values = []
    for await (const block of series) {
      values.push(...block.data)
      block.release?.()
    }
    expect(values).toEqual([11, 22, 33])
    await doc.close?.()
  })
  it('preserves OME detection, explicit astronomy selection and materialized generic array preference', async () => {
    const metadata = { ...group, attributes: { ome: { version: '0.5', multiscales: [{}] } } }
    const { context } = directoryContext(metadata)
    const combined = new ScientificReaderRegistry([
      astroZarrReader,
      omeZarrReader,
      createZarrReader({ arrayPaths: ['a'] }),
    ])
    await expect(combined.detect(context)).resolves.toMatchObject({
      reader: { id: 'purejsimage/ome-zarr' },
    })
    await expect(
      combined.detect({ ...context, readerId: 'purejsimage/astro-zarr' }),
    ).resolves.toMatchObject({ reader: { id: 'purejsimage/astro-zarr' } })
    await expect(registry.detect(directoryContext(v2).context)).resolves.toMatchObject({
      reader: { id: 'purejsimage/zarr' },
    })
  })
  it('rejects nonportable paths, unsupported arrays, malformed dimension names and missing resolvers', async () => {
    for (const path of ['a/../b', '../x', '/a', 'https://example.org', 'x\\y'])
      expect(() => createZarrReader({ arrayPaths: [path] })).toThrow()
    expect(() => createZarrReader({ arrayPaths: ['a', 'a'] })).toThrow('Duplicate')
    expect(() =>
      createZarrReader({ arrayPaths: Array.from({ length: 65 }, (_, i) => String(i)) }),
    ).toThrow('64')
    for (const metadata of [
      { ...v3, shape: [0, 2] },
      { ...v3, dimension_names: ['a', 'a'] },
      { ...v3, dimension_names: ['x'] },
      { ...v3, data_type: 'object' },
      { ...v2, dtype: '<c16' },
    ]) {
      await expect(zarrReader.open(directoryContext(metadata).context)).rejects.toThrow()
    }
    const { context } = directoryContext(v3)
    await expect(zarrReader.open({ primary: context.primary })).rejects.toThrow('companion')
    await expect(createZarrReader({ arrayPaths: ['a'] }).open(context)).rejects.toThrow(
      'group root',
    )
    await expect(
      zarrReader.open({ ...context, primary: { ...context.primary, name: '.zarray' } }),
    ).rejects.toThrow('filename')
  })
})

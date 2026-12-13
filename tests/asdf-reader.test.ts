import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { getScientificDatasetIdentity, ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { asdfReader, createAsdfReader } from '../src/scientific/readers/asdf.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

// Generated with asdf 6.0.0, asdf_standard 1.5.0 and NumPy 2.5.5. Reopen with
// asdf.open(path, validate_checksums=True) to check against the Python reader.
// asdf.AsdfFile({
//   'image': np.array([[-32768,-1,0],[1,42,32767]], dtype='>i2'),
//   'science': {'cube': ((np.arange(24)-12)/4).reshape(2,3,4).astype('<f4')},
//   'spectrum': np.array([0.25,1.5,-0.125,65536.25], dtype='<f8'),
// }, version='1.6.0').write_to('observations.asdf')
const fixture = readFileSync(new URL('./fixtures/asdf/observations.asdf', import.meta.url))
const context = (source: ImageSource) => ({ primary: { id: 'obs', name: 'obs.asdf', source } })
const open = (bytes: Uint8Array) => asdfReader.open(context(new MemorySource(bytes)))
const plane = { displayAxes: ['x', 'y'], fixedIndices: [] } as const

const collect = async <T>(stream: AsyncIterable<T>): Promise<T[]> => {
  const results: T[] = []
  for await (const item of stream) results.push(item)
  return results
}

const tracked = () => {
  const reads: { offset: number; length: number }[] = []
  const memory = new MemorySource(fixture)
  const source: ImageSource = {
    size: memory.size,
    async read(offset, length, options) {
      reads.push({ offset, length })
      return memory.read(offset, length, options)
    },
  }
  return { source, reads }
}

const legacyTree = `#ASDF 1.0.0
#ASDF_STANDARD 1.0.0
%YAML 1.1
%TAG ! tag:stsci.edu:asdf/
--- !core/asdf-1.0.0
meta: {instrument: NIR-CAMERA, obs: demo}
image: !core/ndarray-1.0.0
  source: 0
  datatype: uint16
  offset: 2
  byteorder: little
  shape: [1, 2]
...
`

// First block follows nonzero padding. Its header has 4 extension bytes,
// and its allocation has two bytes of unused space after the 6 data bytes.
const legacyFile = (tree = legacyTree) => {
  const header = new TextEncoder().encode(tree.replaceAll('\n', '\r\n'))
  const block = header.length + 52
  const bytes = new Uint8Array(block + 58 + 8)
  bytes.set(header)
  bytes.fill(32, header.length, block)
  const view = new DataView(bytes.buffer, block)
  view.setUint32(0, 0xd3424c4b)
  view.setUint16(4, 52)
  view.setBigUint64(14, 8n)
  view.setBigUint64(22, 6n)
  view.setBigUint64(30, 6n)
  bytes.set([0, 0, 1, 2, 3, 4], block + 58)
  return { bytes, view }
}

describe('standalone ASDF scientific reader', () => {
  it('detects the independently generated file by signature and exposes every array identity', async () => {
    expect(createHash('sha256').update(fixture).digest('hex')).toBe(
      'af30f8c50aa5a35f22b67ae48ab828a446ac08fe84226379003ba84c5c5e7eb9',
    )
    const registry = new ScientificReaderRegistry([asdfReader])
    const input = { primary: { id: 'unknown', source: new MemorySource(fixture) } }
    expect(await registry.detect(input)).toMatchObject({
      reader: { id: 'purejsimage/asdf' },
      stats: { reads: 1, bytes: 6 },
    })
    expect(await asdfReader.probe(context(new MemorySource(Uint8Array.of(0))))).toMatchObject({
      confidence: 0,
    })
    const doc = await registry.open(input)
    expect(doc.metadata).toMatchObject({ fileVersion: '1.0.0', standardVersion: '1.6.0' })
    expect(doc.datasets.map(({ id }) => id)).toEqual(['image', 'science/cube', 'spectrum'])
    const dataset = await doc.openDataset('image')
    expect(getScientificDatasetIdentity(dataset)).toEqual(doc.datasets[0]?.identity)
    expect(dataset.descriptor).toMatchObject({
      sampleType: 'int16',
      metadata: { shape: [2, 3], byteorder: 'big' },
    })
    const [block] = await collect(dataset.readPlane(plane))
    expect(block?.data).toEqual(Uint8Array.of(128, 0, 255, 255, 0, 0, 0, 1, 0, 42, 127, 255))
    await expect(doc.openDataset('missing')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('skips all payloads and the index at open, then reads only the selected cube rows', async () => {
    const { source, reads } = tracked()
    const reader = createAsdfReader({ limits: { rowsPerBlock: 1 } })
    const cube = await (await reader.open(context(source))).openDataset('science/cube')
    expect(cube.descriptor.axes.map(({ id, length }) => [id, length])).toEqual([
      ['x', 4],
      ['y', 3],
      ['axis0', 2],
    ])
    for (const { offset, length } of reads) {
      expect(offset + length).toBeLessThanOrEqual(1146)
      for (const [start, end] of [
        [930, 942],
        [996, 1092],
      ] as const) {
        expect(offset + length <= start || offset >= end).toBe(true)
      }
    }
    reads.length = 0
    await expect(collect(cube.readPlane(plane))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    const blocks = await collect(
      cube.readPlane({
        ...plane,
        fixedIndices: [{ axisId: 'axis0', index: 1 }],
        x: 1,
        y: 1,
        width: 2,
        height: 2,
      }),
    )
    expect(reads).toEqual([
      { offset: 1064, length: 8 },
      { offset: 1080, length: 8 },
    ])
    expect(
      blocks.map(({ data }) => {
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
        return [view.getFloat32(0), view.getFloat32(4)]
      }),
    ).toEqual([
      [1.25, 1.5],
      [2.25, 2.5],
    ])
  })

  it('keeps 1D samples as a native float64 series', async () => {
    const spectrum = await (await open(fixture)).openDataset('spectrum')
    expect(spectrum.descriptor.capabilities.planeReads.kind).toBe('none')
    if (!spectrum.readSeries) throw new Error('Missing ASDF series reader')
    const [block] = await collect(
      spectrum.readSeries({ axisId: 'axis0', fixedIndices: [], start: 1, length: 2 }),
    )
    if (!block) throw new Error('Missing ASDF series block')
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    expect([view.getFloat64(0), view.getFloat64(8)]).toEqual([1.5, -0.125])
  })

  it('honors CRLF, extended headers, offsets, padding and an absent index in legacy files', async () => {
    const image = await (await open(legacyFile().bytes)).openDataset('image')
    expect((await collect(image.readPlane(plane)))[0]?.data).toEqual(Uint8Array.of(2, 1, 4, 3))
  })

  it('skips missing trailing padding only after the complete payload', async () => {
    const { bytes } = legacyFile()
    const image = await (await open(bytes.slice(0, -2))).openDataset('image')
    expect((await collect(image.readPlane(plane)))[0]?.data).toEqual(Uint8Array.of(2, 1, 4, 3))
    await expect(open(bytes.slice(0, -3))).rejects.toMatchObject({ code: 'TRUNCATED_INPUT' })
  })

  it.each([
    ['#ASDF 1.0.0', '#ASDF 2.0.0'],
    ['#ASDF_STANDARD 1.0.0', '#ASDF_STANDARD 2.0.0'],
    ['tag:stsci.edu:asdf/', 'tag:example.com:other/'],
    ['!core/ndarray-1.0.0', '!core/ndarray-2.0.0'],
    ['source: 0', 'source: https://example.invalid/data.asdf'],
    ['source: 0', 'source: -1'],
    ['source: 0', 'data: [[0, 1]]'],
    ['offset: 2', 'strides: [4, 1]'],
    ['offset: 2', 'mask: -999'],
    ['datatype: uint16', 'datatype: float16'],
    ['datatype: uint16', 'datatype: complex64'],
    ['datatype: uint16', 'datatype: [[ascii, 2], float32]'],
    ['shape: [1, 2]', 'shape: [*, 2]'],
    ['shape: [1, 2]', 'shape: [0, 2]'],
    ['image:', 'alias: *ref\nimage:'],
    ['image:', 'object: !!python/object/apply:os.system\nimage:'],
    ['image:', 'reference:\n  $ref: file.asdf\nimage:'],
    ['image:', 'text: |\n  image:'],
  ])('refuses unsupported tree syntax or storage %s → %s', async (before, after) => {
    const { bytes } = legacyFile(legacyTree.replace(before, after))
    await expect(open(bytes)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
  })

  it.each([
    ['source: 0', 'source: 0\n  source: 0'],
    ['image:', 'image: 1\nimage:'],
    ['shape: [1, 2]', 'shape: [1, 3]'],
    ['shape: [1, 2]', 'shape: [1, -1]'],
    ['offset: 2', 'offset: 3'],
    ['offset: 2', 'offset: 01'],
    ['byteorder: little', 'byteorder: invalid'],
  ])('rejects malformed array %s → %s', async (before, after) => {
    await expect(open(legacyFile(legacyTree.replace(before, after)).bytes)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
  })

  it('rejects invalid text, missing terminators and oversized extents', async () => {
    const { bytes, view } = legacyFile()
    const noEnd = new TextEncoder().encode(legacyTree.slice(0, -4))
    await expect(open(noEnd)).rejects.toMatchObject({ code: 'TRUNCATED_INPUT' })
    view.setBigUint64(14, BigInt(Number.MAX_SAFE_INTEGER))
    await expect(open(bytes)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    bytes[50] = 0xff
    await expect(open(bytes)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    bytes[0] = 0
    await expect(open(bytes)).rejects.toThrow(/signature/u)
  })

  it('rejects streaming, unknown compression, unsafe sizes and inconsistent block extents', async () => {
    for (const offset of [6, 10]) {
      const { bytes, view } = legacyFile()
      view.setUint32(offset, offset === 6 ? 1 : 0x554e4b4e)
      await expect(open(bytes)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    }
    for (const offset of [14, 22, 30]) {
      const { bytes, view } = legacyFile()
      view.setBigUint64(offset, 1n << 53n)
      await expect(open(bytes)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
      view.setBigUint64(offset, 4n)
      await expect(open(bytes)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
    const { bytes, view } = legacyFile()
    await expect(open(bytes.slice(0, -1))).rejects.toMatchObject({ code: 'TRUNCATED_INPUT' })
    view.setUint16(4, 47)
    await expect(open(bytes)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('enforces header, array, dimension, block and read limits', async () => {
    for (const limits of [
      { maxHeaderBytes: 54 },
      { maxArrays: 2 },
      { maxDimensions: 2 },
      { maxBlocks: 2 },
      { maxElements: 6 },
    ]) {
      await expect(
        createAsdfReader({ limits }).open(context(new MemorySource(fixture))),
      ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    }
    expect(() => createAsdfReader({ limits: { maxBlocks: -1 } })).toThrow(/maxBlocks/u)
    const { source, reads } = tracked()
    const doc = await createAsdfReader({ limits: { maxRegionBytes: 4 } }).open(context(source))
    reads.length = 0
    const image = await doc.openDataset('image')
    await expect(collect(image.readPlane(plane))).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    expect(reads).toHaveLength(0)
  })

  it('stops discovery on cancellation and cancels a lazy plane between rows', async () => {
    const aborted = new AbortController()
    const reason = new Error('stop')
    let calls = 0
    const source: ImageSource = {
      size: fixture.byteLength,
      async read(offset, length) {
        calls++
        aborted.abort(reason)
        return fixture.subarray(offset, offset + length)
      },
    }
    await expect(asdfReader.open({ ...context(source), signal: aborted.signal })).rejects.toBe(
      reason,
    )
    expect(calls).toBe(1)
    const { source: original, reads } = tracked()
    const reader = createAsdfReader({ limits: { rowsPerBlock: 1 } })
    const image = await (await reader.open(context(original))).openDataset('image')
    const controller = new AbortController()
    reads.length = 0
    const iter = image.readPlane({ ...plane, signal: controller.signal })[Symbol.asyncIterator]()
    expect((await iter.next()).done).toBe(false)
    controller.abort(reason)
    await expect(iter.next()).rejects.toBe(reason)
    expect(reads).toHaveLength(1)
  })
})

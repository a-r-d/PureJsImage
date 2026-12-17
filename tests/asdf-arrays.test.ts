import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { decodeAsdfBzip2 } from '../src/scientific/formats/asdf-bzip2.ts'
import { asdfReader, createAsdfReader } from '../src/scientific/readers/asdf.ts'
import { encodeAsdf } from '../src/scientific/writers/asdf.ts'
import { MemorySource } from '../src/source.ts'

// ASDF 6.0 with NumPy ndarray references. Rebuild and verify with benchmark/astronomy/asdf-oracle.ts.
const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/asdf/${name}.asdf`, import.meta.url))
const context = (bytes: Uint8Array) => ({
  primary: { id: 'science', source: new MemorySource(bytes) },
})
const plane = { displayAxes: ['x', 'y'], fixedIndices: [] } as const
const collect = async <T>(blocks: AsyncIterable<T>): Promise<T[]> => {
  const list: T[] = []
  for await (const block of blocks) list.push(block)
  return list
}
const pixels = async (data: Uint8Array) => {
  const image = await (await asdfReader.open(context(data))).openDataset('arr')
  return collect(image.readPlane(plane))
}

describe('ASDF numeric block interoperation', () => {
  it.each(['zlib', 'lz4', 'bzp2'])(
    'expands Python %s blocks once on demand and reads numeric values',
    async (codec) => {
      const bytes = fixture(codec)
      const start = bytes.indexOf(Uint8Array.of(211, 66, 76, 75))
      const input = context(bytes)
      const spy = vi.spyOn(input.primary.source, 'read')
      const doc = await asdfReader.open(input)
      const image = await doc.openDataset('arr')
      expect(image.descriptor.metadata).toMatchObject({ compression: codec, shape: [12, 19] })
      for (const [offset, length] of spy.mock.calls)
        expect(
          offset + length <= start + 54 ||
            offset >= start + 54 + Number(bytes.readBigUInt64BE(start + 22)),
        ).toBe(true)
      spy.mockClear()
      const [block] = await collect(image.readPlane({ ...plane, x: 1, y: 2, width: 3, height: 2 }))
      expect(block?.data).toEqual(Uint8Array.of(0, 39, 0, 40, 0, 41, 0, 58, 0, 59, 0, 60))
      await collect(image.readPlane(plane))
      expect(spy).toHaveBeenCalledTimes(1)
      const series = await doc.openDataset('f')
      if (!series.readSeries) throw new Error('Missing ASDF series')
      const [part] = await collect(
        series.readSeries({ axisId: 'axis0', fixedIndices: [], start: 4, length: 2 }),
      )
      expect(part?.data).toEqual(Uint8Array.of(64, 16, 0, 0, 0, 0, 0, 0, 64, 20, 0, 0, 0, 0, 0, 0))
    },
  )
  it('selects negative X strides and reversed spectra from shared blocks', async () => {
    const input = context(fixture('views'))
    const spy = vi.spyOn(input.primary.source, 'read')
    const doc = await asdfReader.open(input)
    const sample = await doc.openDataset('sample')
    spy.mockClear()
    const [block] = await collect(sample.readPlane({ ...plane, x: 1, y: 1, width: 3, height: 2 }))
    expect([...(block?.data ?? [])]).toEqual([0, 108, 0, 106, 0, 104, 0, 146, 0, 144, 0, 142])
    expect(spy.mock.calls.map((call) => call[1])).toEqual([10, 10])
    const series = await doc.openDataset('reverse')
    if (!series.readSeries) throw new Error('Missing ASDF series')
    const [part] = await collect(
      series.readSeries({ axisId: 'axis0', fixedIndices: [], start: 1, length: 2 }),
    )
    expect(part?.data).toEqual(Uint8Array.of(64, 16, 0, 0, 0, 0, 0, 0, 64, 8, 0, 0, 0, 0, 0, 0))
    const malformed = fixture('views')
    malformed.write('001', malformed.indexOf('144'))
    await expect(asdfReader.open(context(malformed))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    const unsafe = fixture('views')
    unsafe.write('100', unsafe.indexOf('144'))
    unsafe.write('-76,', unsafe.indexOf('76, '))
    await expect(asdfReader.open(context(unsafe))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })
  it('opens a sibling block by relative name only and records both resources', async () => {
    const input = context(fixture('external'))
    const resolve = vi.fn(async () => ({
      id: 'other',
      source: new MemorySource(fixture('external0000')),
    }))
    await expect(asdfReader.open(input)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    const doc = await asdfReader.open({ ...input, companions: { resolve } })
    expect(resolve).toHaveBeenCalledWith({ kind: 'relative-name', name: 'external0000.asdf' }, {})
    expect(doc.datasets[0]?.identity.resources).toHaveLength(2)
    const image = await doc.openDataset('arr')
    const [block] = await collect(image.readPlane({ ...plane, x: 18, y: 11, width: 1, height: 1 }))
    expect(block?.data).toEqual(Uint8Array.of(0, 227))
    const bad = fixture('external')
    bad.write('../', bad.indexOf('external0000.asdf'))
    await expect(
      asdfReader.open({ ...context(bad), companions: { resolve } }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    expect(resolve).toHaveBeenCalledTimes(1)
  })
  it.each(['zlib', 'lz4', 'bzp2'])(
    'rejects bad %s lengths, damaged payloads and over-budget allocations',
    async (codec) => {
      const bytes = fixture(codec)
      const start = bytes.indexOf(Uint8Array.of(211, 66, 76, 75))
      await expect(
        createAsdfReader({ limits: { maxBlockBytes: 16 } }).open(context(bytes)),
      ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
      bytes.writeBigUInt64BE(8n, start + 30)
      bytes.write('1, 1  ', bytes.indexOf('12, 19'))
      await expect(pixels(bytes)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
      const damaged = fixture(codec)
      const payload = start + 54
      if (codec === 'bzp2') damaged[payload + 10] = (damaged[payload + 10] ?? 0) ^ 1
      else damaged[payload] = 255
      await expect(pixels(damaged)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    },
  )
  it.each(['raw', 'zlib'] as const)(
    'round trips %s arrays without conversion to Number or RGBA',
    async (compression) => {
      const file = await encodeAsdf({
        compression,
        arrays: [
          {
            name: 'raw',
            shape: [2, 2],
            values: new BigInt64Array([1n, 0n, -(1n << 63n), (1n << 63n) - 1n]),
          },
          { name: 'sci', shape: [1, 2], values: new Float64Array([-0, Number.MIN_VALUE]) },
        ],
      })
      const doc = await asdfReader.open(context(file))
      const [integers] = await collect((await doc.openDataset('raw')).readPlane(plane))
      const [floats] = await collect((await doc.openDataset('sci')).readPlane(plane))
      if (!integers || !floats) throw new Error('Missing ASDF plane')
      expect(new DataView(integers.data.buffer, integers.data.byteOffset).getBigInt64(16)).toBe(
        -(1n << 63n),
      )
      expect([...floats.data]).toEqual([128, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1])
    },
  )
  it('bounds long bzip2 runs by the decoded size and verifies the final stream CRC', () => {
    // Python bz2.compress(bytes([255])*1000000, compresslevel=1).
    const compressed = Buffer.from(
      '425a6831314159265359b05bdfc800264c804080020008a00030cc09aa69aa52432a486f177245385090b05bdfc8',
      'hex',
    )
    const output = new Uint8Array(1000000)
    decodeAsdfBzip2(compressed, output)
    expect(output.every((value) => value === 255)).toBe(true)
    expect(() => decodeAsdfBzip2(compressed, output.subarray(0, -1))).toThrow(/decoded length/)
    expect(() => decodeAsdfBzip2(compressed, new Uint8Array(output.length + 1))).toThrow(
      /decoded length/,
    )
    expect(() => decodeAsdfBzip2(compressed.subarray(0, -1), output)).toThrow(/Short/)
    compressed[compressed.length - 1] = 0
    expect(() => decodeAsdfBzip2(compressed, output)).toThrow(/CRC/)
  })
  it('handles multiple Python LZ4 chunks in one block, including its second half', async () => {
    const bytes = fixture('lz4')
    const start = bytes.indexOf(Uint8Array.of(211, 66, 76, 75))
    const size = Number(bytes.readBigUInt64BE(start + 22))
    const end = start + 54 + size
    const both = Buffer.concat([
      bytes.subarray(0, end),
      bytes.subarray(start + 54, end),
      bytes.subarray(end),
    ])
    for (const field of [14, 22, 30])
      both.writeBigUInt64BE(2n * bytes.readBigUInt64BE(start + field), start + field)
    both.write('24, 19', bytes.indexOf('12, 19'))
    const [block] = await pixels(both)
    if (!block) throw new Error('Missing LZ4 block')
    expect(block.height).toBe(24)
    expect(block.data.subarray(456)).toEqual(block.data.subarray(0, 456))
  })
  it('validates output sizes, cancellation and YAML keys before writing', async () => {
    const input = { name: 'arr', shape: [1, 2], values: new Uint8Array(2) }
    for (const bad of [
      { ...input, name: 'true' },
      { ...input, name: 'arr:\nfoo' },
      { ...input, shape: [1] },
    ]) {
      await expect(encodeAsdf({ arrays: [bad] })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
    await expect(encodeAsdf({ arrays: [input, input] })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    await expect(encodeAsdf({ arrays: [input], maxOutputBytes: 128 })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
    await expect(
      encodeAsdf({ arrays: [input], signal: AbortSignal.abort() }),
    ).rejects.toMatchObject({ name: 'AbortError' })
  })
})

import { deflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { rasterBlockToNumericTile } from '../src/scientific/numeric-tile.ts'
import { readXisfProperty, xisfReader } from '../src/scientific/readers/xisf.ts'
import { encodeXisf, type XisfImageWriteOptions } from '../src/scientific/writers/xisf.ts'
import { MemorySource } from '../src/source.ts'

const open = (input: Uint8Array) =>
  xisfReader.open({ primary: { id: 'source', source: new MemorySource(input) } })
const plane = { displayAxes: ['x', 'y'], fixedIndices: [] } as const
const mono = { width: 2, height: 2, values: Uint16Array.of(0, 1, 2, 65535) }
const encoded = (image: XisfImageWriteOptions) => encodeXisf({ images: [image] })

describe('XISF writing', () => {
  it('preserves multiple images, significant integer bits and out-of-bounds float samples', async () => {
    const values = [
      Uint8Array.of(0, 255),
      Uint16Array.of(0, 65535),
      Uint32Array.of(7, 4294967295),
      BigUint64Array.of(1n << 63n, (1n << 64n) - 1n),
      Float32Array.of(-5.5, 3.25),
      Float64Array.of(Math.PI, Infinity),
    ]
    const file = await encodeXisf({
      images: values.map((samples, i) => ({ width: 2, height: 1, id: `Ex${i}`, values: samples })),
    })
    const doc = await open(file)
    expect(doc.datasets).toHaveLength(values.length)
    for (const [index, samples] of values.entries()) {
      const ds = await doc.openDataset(`image-${index}`)
      for await (const block of ds.readPlane(plane)) {
        const tile = rasterBlockToNumericTile(block)
        try {
          expect(tile.data).toEqual(samples)
        } finally {
          tile.release()
        }
      }
    }
  })

  it.each([
    ['Byte', 'uint8', 1],
    ['UShort', 'uint16', 2],
    ['UInt', 'uint32', 4],
    ['Float', 'float32', 4],
    ['Double', 'float64', 8],
  ] as const)('opens %s image aliases', async (alias, sampleType, bytes) => {
    const xml = new TextEncoder().encode(
      `<xisf version="1.0"><Image sampleFormat="${alias}" geometry="1:1:1" location="inline:hex">${'00'.repeat(bytes)}</Image></xisf>`,
    )
    const file = new Uint8Array(16 + xml.length)
    file.set(new TextEncoder().encode('XISF0100'))
    new DataView(file.buffer).setUint32(8, xml.length, true)
    file.set(xml, 16)
    expect((await open(file)).datasets[0]?.descriptor.sampleType).toBe(sampleType)
  })

  it('converts interleaved RGB input to planar shuffled bytes, verifies checksums and keeps ROI values', async () => {
    const values = Uint16Array.from(
      { length: 32 * 16 * 3 },
      (_, i) => Math.floor(i / 3) + 1000 * (i % 3),
    )
    const file = await encoded({
      width: 32,
      height: 16,
      channels: 3,
      layout: 'interleaved',
      compression: 'zlib',
      shuffle: true,
      values,
    })
    const doc = await open(file)
    const ds = await doc.openDataset('image-0')
    expect(ds.descriptor.metadata?.['purejsimage:xisf']).toMatchObject({
      pixelStorage: 'Planar',
      colorSpace: 'RGB',
      compression: 'zlib+sh:3072:2',
    })
    expect(file.length).toBeLessThan(4096 + values.byteLength)
    for await (const block of ds.readPlane({ ...plane, x: 3, y: 5, width: 2, height: 1 })) {
      const view = new DataView(block.data.buffer)
      expect([0, 2, 4, 6, 8, 10].map((i) => view.getUint16(i))).toEqual([
        163, 164, 1163, 1164, 2163, 2164,
      ])
    }
    file[4096] = (file[4096] ?? 0) ^ 1
    await expect(ds.readPlane(plane)[Symbol.asyncIterator]().next()).rejects.toThrow(
      'checksum mismatch',
    )
  })

  it('keeps CFA, repeated FITSKeyword and scalar property metadata across page boundaries', async () => {
    const text = '<&"\n星'.repeat(1300)
    const file = await encoded({
      ...mono,
      compression: 'zlib',
      shuffle: true,
      checksum: 'sha256',
      properties: [
        { id: 'Target:Name', type: 'String', value: text },
        { id: 'Instrument:ExposureTime', type: 'Float64', value: 90 },
        { id: 'Source:Key', type: 'UInt64', value: (1n << 64n) - 1n },
      ],
      fitsKeywords: [
        { name: 'HISTORY', value: 'A & B' },
        { name: 'HISTORY', value: '<C>', comment: '"value"' },
      ],
      colorFilterArray: { width: 2, height: 2, pattern: 'RGGB', name: 'RGGB Bayer Filter' },
    })
    expect((file.length - 8) % 4096).toBe(0)
    expect(file.length).toBeGreaterThan(8192)
    const image = await (await open(file)).openDataset('image-0')
    expect(image.descriptor.metadata?.['purejsimage:xisf']).toMatchObject({
      colorFilterArray: { pattern: 'RGGB' },
      fitsKeywords: [
        { name: 'HISTORY', value: 'A & B' },
        { name: 'HISTORY', value: '<C>', comment: '"value"' },
      ],
      properties: [
        { id: 'Target:Name', value: text },
        { id: 'Instrument:ExposureTime', value: '90' },
        { id: 'Source:Key', value: '18446744073709551615' },
      ],
    })
    expect((await readXisfProperty(file, { id: 'XISF:CreatorApplication' })).value).toBe(
      'PureJsImage',
    )
    expect((await readXisfProperty(file, { id: 'Target:Name', image: 0 })).value).toBe(text)
    for await (const block of image.readPlane(plane))
      expect(block.data).toEqual(Uint8Array.of(0, 0, 0, 1, 0, 2, 255, 255))
  })

  it('rejects invalid shapes, non-XML text, unsupported layout combinations and resource overflows', async () => {
    const invalid: XisfImageWriteOptions[] = [
      { ...mono, width: Number.MAX_SAFE_INTEGER },
      { ...mono, height: 0 },
      { ...mono, colorSpace: 'RGB' },
      { ...mono, colorFilterArray: { width: 2, height: 3, pattern: 'RGGB' } },
      { ...mono, id: 'bad"key' },
      { ...mono, properties: [{ id: 'Object', type: 'String', value: 'a\0b' }] },
      { ...mono, properties: [{ id: 'Bad', type: 'UInt64', value: -1n }] },
      {
        ...mono,
        properties: [
          { id: 'Flag', type: 'Boolean', value: true },
          { id: 'Flag', type: 'Boolean', value: false },
        ],
      },
      { ...mono, fitsKeywords: [{ name: 'AB"', value: 'abc' }] },
      { ...mono, shuffle: true },
      { ...mono, bounds: [0, 1] },
    ]
    for (const image of invalid)
      await expect(encoded(image)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(encodeXisf({ images: [mono], maxBlockBytes: 7 })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
    await expect(encodeXisf({ images: [mono], maxOutputBytes: 4103 })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
    await expect(
      encodeXisf({ images: [mono], signal: AbortSignal.abort(new Error('stop')) }),
    ).rejects.toThrow('stop')
  })
})

const propertyFile = (payload: string, extra = new Uint8Array()) => {
  const header = new TextEncoder().encode(
    `<xisf version="1.0"><Image geometry="1:1:1" sampleFormat="UInt8" location="attachment:1024:1">${payload}</Image></xisf>`,
  )
  const file = new Uint8Array(1025 + extra.length)
  file.set(new TextEncoder().encode('XISF0100'))
  new DataView(file.buffer).setUint32(8, header.length, true)
  file.set(header, 16)
  file[1024] = 255
  file.set(extra, 1025)
  return file
}

describe('lazy XISF properties', () => {
  it('retrieves a big-endian attached matrix independently of the image', async () => {
    const bytes = propertyFile(
      '<Property id="Calibration" type="I16Matrix" rows="2" columns="2" byteOrder="big" location="attachment:1025:8"/>',
      Uint8Array.of(255, 255, 0, 1, 128, 0, 127, 255),
    )
    const reads: number[] = []
    const source = {
      size: bytes.length,
      async read(offset: number, length: number) {
        reads.push(offset)
        return bytes.subarray(offset, offset + length)
      },
    }
    const result = await readXisfProperty(source, { image: 0, id: 'Calibration' })
    expect(result).toEqual({
      id: 'Calibration',
      type: 'I16Matrix',
      shape: [2, 2],
      value: Int16Array.of(-1, 1, -32768, 32767),
    })
    expect(reads).toEqual([0, 16, 1025])
  })

  it('unshuffles compressed vectors, preserves integer precision and reads UTF-8 string blocks', async () => {
    const bytes = Uint8Array.from({ length: 256 }, (_, i) => (i < 32 ? i : i >= 224 ? 128 : 0))
    const encoded = deflateSync(bytes).toString('base64')
    const file = propertyFile(
      `<Property id="Vector" type="UI64Vector" length="32" location="embedded"><Data encoding="base64" compression="zlib+sh:256:8">${encoded}</Data></Property><Property id="Object" type="String" location="inline:hex">4d203432</Property>`,
    )
    const result = await readXisfProperty(file, { image: 0, id: 'Vector' })
    expect(result.value).toEqual(
      BigUint64Array.from({ length: 32 }, (_, i) => (1n << 63n) + BigInt(i)),
    )
    expect((await readXisfProperty(file, { image: 0, id: 'Object' })).value).toBe('M 42')
    await expect(
      readXisfProperty(file, { image: 0, id: 'Vector', maxPropertyBytes: 255 }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })

  it('prevents external fetches, duplicate names, malformed dimensions and unbounded output', async () => {
    for (const xml of [
      '<Property id="Test" type="String" location="url:https://example.org/"/>',
      '<Property id="Test" type="String">a</Property><Property id="Test" type="String">b</Property>',
      '<Property id="Test" type="F64Matrix" rows="2" columns="9007199254740991" location="inline:hex">00</Property>',
      '<Property id="Test" type="String" compression="zlib:200000000" location="inline:hex">00</Property>',
      '<Property id="Test" type="String" location="inline:hex">ff</Property>',
    ])
      await expect(
        readXisfProperty(propertyFile(xml), { image: 0, id: 'Test' }),
      ).rejects.toMatchObject({ code: expect.any(String) })
  })
})

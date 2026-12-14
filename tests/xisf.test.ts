import { readFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { type RasterBlock, rasterSampleBytes } from '../src/raster.ts'
import type { ScientificDataset, ScientificPlaneReadRequest } from '../src/scientific/dataset.ts'
import { getScientificDatasetIdentity, ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { createXisfReader, xisfReader } from '../src/scientific/readers/xisf.ts'
import { readRasterSample } from '../src/scientific/samples.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'
import { checkReleasedBlocks } from './helpers/released-blocks.ts'

const fixture = (name: string) => Uint8Array.from(readFileSync(`tests/fixtures/xisf/${name}.xisf`))
const resource = (source: ImageSource) => ({ primary: { id: 'image', name: 'sky.xisf', source } })
const open = (data: Uint8Array) => xisfReader.open(resource(new MemorySource(data)))

const makeFile = (contents: string, payload = new Uint8Array(0)) => {
  const header = new TextEncoder().encode(
    `<xisf version="1.0" xmlns="http://www.pixinsight.com/xisf">${contents}</xisf>`,
  )
  const result = new Uint8Array(1024 + payload.length)
  result.set(new TextEncoder().encode('XISF0100'))
  new DataView(result.buffer).setUint32(8, header.length, true)
  result.set(header, 16)
  result.set(payload, 1024)
  return result
}

const request = { displayAxes: ['x', 'y'], fixedIndices: [] } as const
const read = async (
  ds: ScientificDataset,
  window: Partial<ScientificPlaneReadRequest> = {},
): Promise<RasterBlock> => {
  const result: RasterBlock[] = []
  for await (const block of ds.readPlane({ ...request, ...window })) result.push(block)
  const first = result[0]
  if (!first || result.length !== 1) throw new Error('Expected a single XISF raster block')
  return first
}

describe('XISF scientific reader', () => {
  it('keeps held blocks intact during reuse and a short final block', async () => {
    const file = makeFile(
      '<Image geometry="1:129:1" sampleFormat="UInt8" location="attachment:1024:129"/>',
      Uint8Array.from({ length: 129 }, (_, i) => i),
    )
    const dataset = await (await open(file)).openDataset('image-0')
    await checkReleasedBlocks(dataset.readPlane(request))
  })

  // Written and read back using Python xisf 1.0.1 XISF.write(..., codec=..., shuffle=True).
  // Each 32x8 RGB channel contains its sample index plus 1000 times the channel index.
  // Floating point samples were divided by 32 then shifted by -10 (including outside bounds).
  it.each([
    ['uint16', 'zlib'],
    ['float32', 'lz4'],
    ['uint32', 'lz4hc'],
    ['float64', 'zstd'],
  ] as const)(
    'matches all independent %s %s samples and a shuffled subregion',
    async (type, codec) => {
      const source = new MemorySource(fixture(`${type}-rgb-${codec}`))
      const registry = new ScientificReaderRegistry([xisfReader])
      const doc = await registry.open(resource(source))
      expect(doc.reader.id).toBe('purejsimage/xisf')
      expect(doc.metadata.properties).toContainEqual({
        id: 'XISF:CreatorApplication',
        type: 'String',
        value: 'xisf 1.0.1',
      })
      const ds = await doc.openDataset('image-0')
      expect(getScientificDatasetIdentity(ds)).toEqual(doc.datasets[0]?.identity)
      expect(ds.descriptor.axes.map((a) => [a.id, a.length])).toEqual([
        ['x', 32],
        ['y', 8],
      ])
      expect(ds.descriptor.components.map((c) => c.kind)).toEqual(['red', 'green', 'blue'])
      expect(ds.descriptor.metadata?.['purejsimage:xisf']).toMatchObject({
        fitsKeywords: [{ name: 'OBJECT', value: "'M 42'", comment: 'Target' }],
        properties: [{ id: 'Instrument:ExposureTime', type: 'Float64', value: '90' }],
      })
      const size = rasterSampleBytes(type)
      for (const area of [
        { x: 0, y: 0, width: 32, height: 8 },
        { x: 11, y: 2, width: 5, height: 3 },
      ]) {
        const block = await read(ds, area)
        expect(block).toMatchObject({
          ...area,
          format: { channels: 3, planar: true, sampleType: type },
          stride: area.width * size,
          planeStride: area.height * area.width * size,
        })
        const dv = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
        const values = Array.from({ length: block.data.length / size }, (_, i) =>
          readRasterSample(block.data, dv, i * size, type),
        )
        const expected = values.map((_, i) => {
          const channel = Math.floor(i / (area.width * area.height))
          const x = area.x + (i % area.width)
          const y = area.y + (Math.floor(i / area.width) % area.height)
          const sample = y * 32 + x + 1000 * channel
          return type.startsWith('float') ? sample / 32 - 10 : sample
        })
        expect(values).toEqual(expected)
      }
    },
  )

  it('probes exactly the signature and reads only the requested row spans across planar channels', async () => {
    const data = makeFile(
      '<Image sampleFormat="UInt16" colorSpace="RGB" geometry="4:3:3" location="attachment:1024:72"/>',
      Uint8Array.from({ length: 72 }, (_, i) => i),
    )
    const reads: number[][] = []
    const source: ImageSource = {
      size: data.length,
      async read(offset, length) {
        reads.push([offset, length])
        return data.subarray(offset, offset + length)
      },
    }
    expect((await xisfReader.probe(resource(new MemorySource(new Uint8Array(8))))).confidence).toBe(
      0,
    )
    expect((await xisfReader.probe(resource(source))).confidence).toBe(1)
    expect(reads).toEqual([[0, 8]])
    const reader = createXisfReader({ limits: { maxBlockBytes: 1 } })
    const ds = await (await reader.open(resource(source))).openDataset('image-0')
    expect(reads.every(([start]) => start === 0 || start === 16)).toBe(true)
    const roi = await read(ds, { x: 1, y: 1, width: 2, height: 2 })
    expect(reads.slice(3)).toEqual([
      [1034, 4],
      [1042, 4],
      [1058, 4],
      [1066, 4],
      [1082, 4],
      [1090, 4],
    ])
    expect(roi.data).toEqual(
      Uint8Array.of(
        11,
        10,
        13,
        12,
        19,
        18,
        21,
        20,
        35,
        34,
        37,
        36,
        43,
        42,
        45,
        44,
        59,
        58,
        61,
        60,
        67,
        66,
        69,
        68,
      ),
    )
  })

  it('keeps independent image identities, native 64-bit samples, alpha and CFA metadata', async () => {
    const data = makeFile(
      `
      <Image id="high" sampleFormat="UInt64" geometry="1:1:1" location="inline:hex">
        01 00 00 00 00 00 00 80
        <ColorFilterArray width="2" height="2" pattern="RGGB"/>
        <FITSKeyword name="HISTORY" value="R&amp;G"/><FITSKeyword name="HISTORY" value="B"/>
      </Image>
      <Image id="preview" geometry="2:1:4" sampleFormat="UInt8" pixelStorage="Normal" colorSpace="RGB" location="embedded">
        <Data encoding="base64"> AQID BAUG Bwg= </Data>
      </Image>
      <Image id="lab" geometry="1:1:3" sampleFormat="UInt16" byteOrder="big" pixelStorage="Normal" colorSpace="CIELab" location="attachment:1024:6"/>
    `,
      Uint8Array.of(0, 1, 0, 2, 0, 3),
    )
    const doc = await open(data)
    expect(doc.datasets.map((item) => item.name)).toEqual(['high', 'preview', 'lab'])
    await expect(doc.openDataset('other')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    const high = await doc.openDataset('image-0')
    expect(high.descriptor.metadata?.['purejsimage:xisf']).toMatchObject({
      colorFilterArray: { pattern: 'RGGB' },
      fitsKeywords: [
        { name: 'HISTORY', value: 'R&G' },
        { name: 'HISTORY', value: 'B' },
      ],
    })
    expect(new DataView((await read(high)).data.buffer).getBigUint64(0)).toBe(0x8000000000000001n)
    const rgba = await doc.openDataset('image-1')
    expect(rgba.descriptor.components[3]?.kind).toBe('alpha')
    expect(await read(rgba, { x: 1, width: 1 })).toMatchObject({
      format: { channels: 4, planar: false },
      data: Uint8Array.of(5, 6, 7, 8),
    })
    const lab = await doc.openDataset('image-2')
    expect((await read(lab)).data).toEqual(Uint8Array.of(0, 1, 0, 2, 0, 3))
  })

  it('reads little-endian interleaved floats without clipping or interpreting nonfinite values', async () => {
    const values = new Uint8Array(48)
    const view = new DataView(values.buffer)
    for (let i = 0; i < 12; i += 1) view.setFloat32(i * 4, i - 6.5, true)
    view.setUint32(44, 0x7fc01234, true)
    const doc = await open(
      makeFile(
        '<Image geometry="2:2:3" sampleFormat="Float32" colorSpace="RGB" bounds="0:1" pixelStorage="Normal" location="attachment:1024:48"/>',
        values,
      ),
    )
    const roi = await read(await doc.openDataset('image-0'), { x: 1, width: 1 })
    expect(roi.format.planar).toBe(false)
    expect(roi.stride).toBe(12)
    const output = new DataView(roi.data.buffer, roi.data.byteOffset, roi.data.byteLength)
    expect([0, 4, 8, 12, 16].map((i) => output.getFloat32(i))).toEqual([-3.5, -2.5, -1.5, 2.5, 3.5])
    expect(output.getUint32(20)).toBe(0x7fc01234)
  })

  it('handles compressed and stored subblocks split inside shuffled byte lanes', async () => {
    const first = deflateSync(new Uint8Array(33).fill(5))
    const tail = new Uint8Array(31).fill(9)
    const bytes = Uint8Array.from([...first, ...tail])
    const doc = await open(
      makeFile(
        `<Image geometry="8:4:1" sampleFormat="UInt16" compression="zlib+sh:64:2"
      subblocks="${first.length},33:31,31" location="attachment:1024:${bytes.length}"/>`,
        bytes,
      ),
    )
    const ds = await doc.openDataset('image-0')
    expect((await read(ds, { width: 2, height: 1 })).data).toEqual(Uint8Array.of(5, 5, 9, 5))
  })

  it('limits each emitted block and stops on iterator return or in-flight cancellation', async () => {
    const data = makeFile(
      '<Image geometry="10:80:1" sampleFormat="UInt8" location="attachment:1024:800"/>',
      new Uint8Array(800),
    )
    const controller = new AbortController()
    const reads: number[] = []
    const source: ImageSource = {
      size: data.length,
      async read(offset, length, options) {
        if (offset >= 1024) {
          reads.push(length)
          if (options?.signal === controller.signal) controller.abort(new Error('stop'))
        }
        return data.subarray(offset, offset + length)
      },
    }
    const ds = await (await xisfReader.open(resource(source))).openDataset('image-0')
    for await (const block of ds.readPlane(request)) {
      expect(block.height).toBe(32)
      break
    }
    expect(reads).toEqual([320])
    await expect(read(ds, { signal: controller.signal, width: 1 })).rejects.toThrow('stop')
    await expect(read(ds, { signal: controller.signal })).rejects.toThrow('stop')
    expect(reads).toEqual([320, 1])
  })

  it('preflights embedded and inline data under the same block limit', async () => {
    const reader = createXisfReader({ limits: { maxBlockBytes: 1 } })
    for (const xml of [
      '<Image geometry="2:1:1" sampleFormat="UInt8" location="embedded"><Data encoding="base64">AQI=</Data></Image>',
      '<Image geometry="2:1:1" sampleFormat="UInt8" location="inline:hex">0102</Image>',
    ]) {
      await expect(reader.open(resource(new MemorySource(makeFile(xml))))).rejects.toMatchObject({
        code: 'LIMIT_EXCEEDED',
      })
    }
  })

  it('rejects corrupt checksums before attempting decompression', async () => {
    const data = fixture('uint16-rgb-zlib')
    data[4096] = 0
    const ds = await (await open(data)).openDataset('image-0')
    await expect(read(ds)).rejects.toThrow('checksum mismatch')
  })

  it('checks header, decoded size and actual inflation against independent byte limits', async () => {
    const prefix = makeFile('')
    new DataView(prefix.buffer).setUint32(8, 4_194_305, true)
    await expect(open(prefix)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    const reader = createXisfReader({ limits: { maxBlockBytes: 1024 } })
    await expect(
      reader.open(resource(new MemorySource(fixture('uint16-rgb-zlib')))),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    const bomb = Uint8Array.from(deflateSync(new Uint8Array(32768)))
    const doc = await open(
      makeFile(
        `<Image geometry="8:8:1" sampleFormat="UInt8" compression="zlib:64" location="attachment:1024:${bomb.length}"/>`,
        bomb,
      ),
    )
    await expect(read(await doc.openDataset('image-0'))).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
  })

  it.each([
    ['<!DOCTYPE xisf SYSTEM "file:///dev/null">', 'INVALID_INPUT'],
    ['<Image sampleFormat="Complex32" geometry="1:1:1"/>', 'UNSUPPORTED_OPERATION'],
    ['<Image sampleFormat="UInt8" geometry="1:1:2:3"/>', 'UNSUPPORTED_OPERATION'],
    [
      '<Image sampleFormat="UInt8" geometry="2:1:1" location="url:https://example.org/a"/>',
      'UNSUPPORTED_OPERATION',
    ],
    [
      '<Image sampleFormat="UInt8" geometry="2:1:1" location="attachment:1024:2" compression="other:2"/>',
      'UNSUPPORTED_OPERATION',
    ],
    [
      '<Image sampleFormat="UInt8" geometry="2:1:1" location="attachment:1024:2" compression="zlib:2" subblocks="1,1"/>',
      'INVALID_INPUT',
    ],
    [
      '<Image sampleFormat="UInt8" geometry="2:1:1" location="attachment:1024:2" compression="lz4:400"/>',
      'INVALID_INPUT',
    ],
    [
      '<Image sampleFormat="UInt8" geometry="2:1:1" location="attachment:1024:1"/>',
      'INVALID_INPUT',
    ],
    [
      '<Image sampleFormat="UInt8" geometry="2:1:1" location="attachment:1024:3"/>',
      'TRUNCATED_INPUT',
    ],
    ['<Image sampleFormat="UInt8" geometry="2:1:1" location="attachment:16:2"/>', 'INVALID_INPUT'],
    ['<Image sampleFormat="UInt8" geometry="9007199254740991:2:1"/>', 'LIMIT_EXCEEDED'],
    ['<Image sampleFormat="UInt8" geometry="0:1:1"/>', 'INVALID_INPUT'],
  ])('rejects %s', async (contents, code) => {
    await expect(open(makeFile(contents, Uint8Array.of(1, 2)))).rejects.toMatchObject({ code })
  })
})

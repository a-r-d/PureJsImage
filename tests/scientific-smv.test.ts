import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset } from '../src/scientific/dataset.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { enviReader } from '../src/scientific/readers/envi.ts'
import { smvReader } from '../src/scientific/readers/smv.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

const fixture = () => readFileSync('tests/fixtures/scientific-containers/adsc.img')
const registry = new ScientificReaderRegistry([smvReader])
const open = (source: ImageSource) =>
  registry.open({ primary: { id: 'detector', name: 'untitled.bin', source } })
const read = (bytes: Uint8Array) => open(new MemorySource(bytes))
const header = fixture().toString('ascii', 0, 512).trimEnd()
const replace = (key: string, value: string) =>
  Buffer.concat([Buffer.from(header.replace(key, value).padEnd(512, ' ')), fixture().subarray(512)])

const values = async (dataset: ScientificDataset, x = 0, y = 0, signal?: AbortSignal) => {
  const result: number[] = []
  for await (const block of dataset.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: [],
    x,
    y,
    ...(signal ? { signal } : {}),
  })) {
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    for (let row = 0; row < block.height; row++)
      for (let column = 0; column < block.width; column++)
        result.push(view.getUint16(row * block.stride + column * 2))
    block.release?.()
  }
  return result
}

describe('ADSC SMV', () => {
  it('recognizes SMV by its header even with a shared IMG extension and preserves native detector rows', async () => {
    const registry = new ScientificReaderRegistry([enviReader, smvReader])
    const doc = await registry.open({
      primary: { id: 'detector', name: 'frame.img', source: new MemorySource(fixture()) },
    })
    expect(doc.reader.id).toBe('purejsimage/smv')
    expect(doc.metadata).toMatchObject({
      width: 3,
      height: 2,
      headerBytes: 512,
      byteOrder: 'big_endian',
    })
    const image = await doc.openDataset('image')
    expect(image.descriptor).toMatchObject({
      sampleType: 'uint16',
      axes: [
        {
          id: 'x',
          length: 3,
          unit: 'mm',
          coordinates: { type: 'linear', origin: 0, step: 0.125 },
          calibration: { locator: 'PIXEL_SIZE', resourceId: 'detector' },
        },
        { id: 'y', length: 2, unit: 'mm', coordinates: { type: 'linear', origin: 0, step: 0.125 } },
      ],
      metadata: {
        smv: { header: { BEAM_CENTER_X: '0.125', DETECTOR_SN: '901', WAVELENGTH: '0.979381' } },
      },
    })
    expect(await values(image)).toEqual([1, 256, 65535, 0, 4096, 42])
    const unrelated = new MemorySource(Buffer.from('R-AXIS-CS 1.0-2.0'))
    await expect(
      registry.open({ primary: { id: 'detector', name: 'frame.img', source: unrelated } }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_FORMAT' })
  })

  it('uses the final corrected ADSC dimensions only when the payload resolves them', async () => {
    const data = Buffer.concat([
      Buffer.from(
        header
          .replace('big_endian', 'little_endian')
          .replace('SIZE1=3;', 'SIZE1=1;SIZE2=1;CCD_IMAGE_SATURATION=65535;\nSIZE1=3;')
          .replace('SIZE2=2;', 'SIZE2=2;CCD_IMAGE_SATURATION=65535;\nData_type=unsigned short int;')
          .replace('PIXEL_SIZE=0.125;', '')
          .padEnd(512, ' '),
      ),
      fixture().subarray(512).swap16(),
    ])
    const image = await (await read(data)).openDataset('image')
    expect(image.descriptor.metadata?.smv).toMatchObject({
      widths: [1, 3],
      heights: [1, 2],
      byteOrder: 'little_endian',
    })
    expect(image.descriptor.axes[0]?.coordinates).toEqual({ type: 'index' })
    expect(await values(image)).toEqual([1, 256, 65535, 0, 4096, 42])
    await expect(read(replace('SIZE1=3;', 'SIZE1=2;SIZE2=3;SIZE1=3;'))).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
    await expect(read(replace('SIZE1=3;', 'SIZE1=1;SIZE1=3;'))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
  })

  it('skips a padded 1024-byte header and reads only the requested subrows from a borrowing source', async () => {
    const extended = header
      .replace('512;', '1024;')
      .replace('TYPE=', `COMMENT=${'x'.repeat(540)};\nTYPE=`)
      .replaceAll('\n', '\r\n')
    const data = Buffer.concat([Buffer.from(extended.padEnd(1024, '\0')), fixture().subarray(512)])
    const scratch = new Uint8Array(512)
    const reads: number[][] = []
    const doc = await open({
      size: data.length,
      async read(start, length) {
        reads.push([start, length])
        scratch.fill(0)
        scratch.set(data.subarray(start, start + length))
        return scratch.subarray(0, length)
      },
    })
    const image = await doc.openDataset('image')
    expect(reads.every(([start = 0, length = 0]) => start + length <= 1024)).toBe(true)
    reads.length = 0
    expect(await values(image, 1)).toEqual([256, 65535, 4096, 42])
    expect(reads).toEqual([
      [1026, 4],
      [1032, 4],
    ])
    await expect(values(image, 0, 0, AbortSignal.abort())).rejects.toMatchObject({
      name: 'AbortError',
    })
    await expect(values(image, 0, 2)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect(reads).toHaveLength(2)
  })

  it('rejects non-ADSC payloads, conflicting byte orders and compressed or multidimensional images', async () => {
    for (const data of [
      replace('big_endian', 'native'),
      replace('TYPE=', 'BYTE_ORDER=little_endian;TYPE='),
      replace('TYPE=', 'Data_type=signed short int;TYPE='),
      replace('unsigned_short', 'signed_short'),
      replace('DIM=2;', 'DIM=3;SIZE3=2;'),
      replace('DIM=2;', 'DIM=2;SIZE3=1;'),
      replace('DIM=2;', 'DIM=2;COMPRESSION=gzip;'),
      replace('DIM=2;', 'DIM=2;NAMES={ x y };'),
    ])
      await expect(read(data)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
  })

  it('checks the header boundary, dimensions, pitch and exact payload size', async () => {
    for (const data of [
      fixture().subarray(0, 510),
      fixture().subarray(0, -1),
      Buffer.concat([fixture(), Buffer.from([0])]),
      replace('512;', '513;'),
      replace('512;', '1024;'),
      replace('SIZE1=3;', 'SIZE1=0;'),
      replace('SIZE2=2;', 'SIZE2=2x;'),
      replace('SIZE2=2;', 'SIZE2=2'),
      replace('PIXEL_SIZE=0.125;', 'PIXEL_SIZE=NaN;'),
      replace('PIXEL_SIZE=0.125;', 'PIXEL_SIZE=0;'),
      replace('}', ''),
      replace('}', '}data'),
    ])
      await expect(read(data)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    for (const data of [replace('512;', '524288;'), replace('SIZE1=3;', 'SIZE1=9007199254740991;')])
      await expect(read(data)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })
})

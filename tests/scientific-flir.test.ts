import { readFileSync } from 'node:fs'
import { PNG } from 'pngjs'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset } from '../src/scientific/dataset.ts'
import { type ScientificOpenContext, ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { createFlirReader, flirReader } from '../src/scientific/readers/flir.ts'
import { jpegReader } from '../src/scientific/readers/jpeg.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

const folder = 'tests/fixtures/scientific-containers/'
const camera = readFileSync(`${folder}camera.flir.jpg`)
const png = readFileSync(`${folder}png.flir.jpg`)
const registry = new ScientificReaderRegistry([jpegReader, flirReader])
const input = (
  bytes: Uint8Array,
  source: ImageSource = new MemorySource(bytes),
): ScientificOpenContext => ({
  primary: { id: 'capture', name: 'photo.jpg', source },
})

const crop = async (dataset: ScientificDataset, x = 1, y = 1, width = 2, height = 2) => {
  const samples: number[] = []
  for await (const block of dataset.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: [],
    x,
    y,
    width,
    height,
  })) {
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    const words = block.format.sampleType === 'uint16'
    for (let row = 0; row < block.height; row++) {
      for (let i = 0; i < block.width * block.format.channels; i++) {
        const at = row * block.stride
        samples.push(words ? view.getUint16(at + 2 * i) : view.getUint8(at + i))
      }
    }
    block.release?.()
  }
  return samples
}

// Both synthetic files start with two APP1 fragments after SOI. Build single
// fragment variants for malformed records without editing the JPEG preview.
const unpack = (bytes: Buffer) => {
  const second = 4 + bytes.readUInt16BE(4)
  const tail = second + 2 + bytes.readUInt16BE(second + 2)
  return {
    frame: Buffer.concat([bytes.subarray(14, second), bytes.subarray(second + 12, tail)]),
    preview: Buffer.concat([bytes.subarray(0, 2), bytes.subarray(tail)]),
    second,
  }
}
const { preview, second } = unpack(camera)
const pack = (frame: Buffer) => {
  const app1 = Buffer.from('ffe10000464c495200010000', 'hex')
  app1.writeUInt16BE(frame.length + 10, 2)
  return Buffer.concat([preview.subarray(0, 2), app1, frame, preview.subarray(2)])
}

describe('FLIR radiometric JPEG', () => {
  it('keeps the detector, preview and visible photograph separate', async () => {
    const doc = await registry.open(input(camera))
    expect(doc.reader.id).toBe('purejsimage/flir')
    expect(doc.metadata.flir).toEqual({ cameraModel: 'Synthetic thermal camera', fragmentCount: 2 })
    expect(
      doc.datasets.map((d) => [
        d.id,
        d.descriptor.axes.map((a) => a.length),
        d.descriptor.sampleType,
      ]),
    ).toEqual([
      ['thermal', [4, 3], 'uint16'],
      ['preview', [8, 6], 'uint8'],
      ['visible', [6, 4], 'uint8'],
    ])
    for (const summary of doc.datasets) {
      expect(summary.identity.resources.map((r) => r.id)).toEqual(['capture'])
      expect(summary.descriptor.metadata?.flir).toMatchObject({ role: summary.id })
    }
    const thermal = await doc.openDataset('thermal')
    expect(thermal.descriptor.components).toEqual([
      { id: 'counts', name: 'Detector counts', kind: 'intensity' },
    ])
    expect(thermal.descriptor.metadata?.flir).toMatchObject({
      encoding: 'raw',
      byteOrder: 'little',
    })
    expect(await crop(thermal)).toEqual([17011, 17012, 17021, 17022])
    expect(await crop(await doc.openDataset('preview'))).toEqual(Array(12).fill(32))
    expect(await crop(await doc.openDataset('visible'))).toEqual(Array(12).fill(210))
    await expect(doc.openDataset('temperature')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('reads only selected detector bytes across a fragment split inside a word', async () => {
    const reads: [number, number][] = []
    const source: ImageSource = {
      size: camera.length,
      async read(start, length) {
        reads.push([start, length])
        return camera.subarray(start, start + length)
      },
    }
    const doc = await registry.open(input(camera, source))
    // FFF words occupy [206,217) and [229,242), separated by a marker.
    for (const [start, length] of reads) {
      const end = start + length
      expect(end <= 206 || (start >= 217 && end <= 229) || start >= 242).toBe(true)
    }
    reads.length = 0
    expect(await crop(await doc.openDataset('thermal'))).toEqual([17011, 17012, 17021, 17022])
    expect(reads).toEqual([
      [216, 1],
      [229, 3],
      [236, 4],
    ])
  })

  it('uses the thermal record word order independently from the FFF directory', async () => {
    const { frame } = unpack(camera)
    frame.subarray(160, 216).swap16()
    const doc = await registry.open(input(pack(frame)))
    const thermal = await doc.openDataset('thermal')
    expect(thermal.descriptor.metadata?.flir).toMatchObject({ byteOrder: 'big' })
    expect(await crop(thermal)).toEqual([17011, 17012, 17021, 17022])
  })

  it('unpacks split PNG16 words, with an explicit override for standard network byte order', async () => {
    const doc = await registry.open(input(png))
    expect(doc.datasets.map((d) => d.id)).toEqual(['thermal', 'preview'])
    const thermal = await doc.openDataset('thermal')
    expect(thermal.descriptor.metadata?.flir).toMatchObject({
      encoding: 'png',
      byteOrder: 'little',
    })
    expect(await crop(thermal)).toEqual([17011, 17012, 17021, 17022])
    expect(await crop(thermal, 0, 0, 4, 1)).toEqual([17000, 17001, 17002, 17003])
    const standard = await createFlirReader({ pngByteOrder: 'big' }).open(input(png))
    expect(standard.reader.version).not.toBe(doc.reader.version)
    const direct = await standard.openDataset('thermal')
    expect(direct.descriptor.metadata?.flir).toMatchObject({ byteOrder: 'big' })
    expect(await crop(direct)).toEqual([0x7342, 0x7442, 0x7d42, 0x7e42])
  })

  it('skips large EXIF segments and leaves ordinary JPEG files with the JPEG reader', async () => {
    const exif = Buffer.alloc(60002)
    exif.writeUInt16BE(0xffe1)
    exif.writeUInt16BE(exif.length - 2, 2)
    exif.write('Exif\0\0FLIR Systems', 4)
    const insert = (data: Buffer) => Buffer.concat([data.subarray(0, 2), exif, data.subarray(2)])
    const detection = await registry.detect({
      ...input(insert(camera)),
      probeLimits: { maxTotalBytes: 32, maxTotalReads: 4 },
    })
    expect(detection.reader.id).toBe('purejsimage/flir')
    expect((await registry.detect(input(insert(preview)))).reader.id).toBe('purejsimage/jpeg')
    expect((await flirReader.probe(input(png.subarray(0, 8)))).confidence).toBe(0)
    await expect(flirReader.open(input(preview))).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
  })

  it('rejects missing, repeated and inconsistent JPEG fragments', async () => {
    const missing = Buffer.concat([camera.subarray(0, second), preview.subarray(2)])
    const repeated = Buffer.from(camera)
    repeated[second + 10] = 0
    const inconsistent = Buffer.from(camera)
    inconsistent[second + 11] = 2
    for (const bytes of [missing, repeated, inconsistent])
      await expect(registry.open(input(bytes))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('rejects out-of-bounds and overlapping records and contradictory dimensions', async () => {
    const variants: [number, number][] = [
      [24, 0xffff_ffff], // directory position
      [64 + 12, 0xffff_ffff], // detector position
      [64 + 16, 55], // mismatched data length
      [96 + 12, 176], // visible image overlapping detector
    ]
    for (const [at, value] of variants) {
      const { frame } = unpack(camera)
      frame.writeUInt32BE(value, at)
      await expect(registry.open(input(pack(frame)))).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      })
    }
    const { frame } = unpack(png)
    frame.writeUInt16LE(5, 98)
    await expect(registry.open(input(pack(frame)))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    const embedded = unpack(camera).frame
    embedded.writeUInt16LE(4, 218)
    await expect(registry.open(input(pack(embedded)))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
  })

  it('refuses unknown encodings, ambiguous thermal records and eight-bit PNG data', async () => {
    const unknown = unpack(camera).frame
    unknown.writeUInt16BE(7, 66)
    const duplicate = unpack(camera).frame
    duplicate.writeUInt16BE(1, 96)
    const image = new PNG({ width: 4, height: 3 })
    image.data.fill(255)
    const gray = PNG.sync.write(image, { colorType: 0, inputColorType: 6, bitDepth: 8 })
    const eightBit = Buffer.concat([unpack(png).frame.subarray(0, 128), gray])
    eightBit.writeUInt32LE(32 + gray.length, 80)
    for (const frame of [unknown, duplicate, eightBit])
      await expect(registry.open(input(pack(frame)))).rejects.toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
      })
  })

  it('rejects excessive directory sizes and propagates cancellation', async () => {
    const { frame } = unpack(camera)
    frame.writeUInt32BE(1025, 28)
    await expect(registry.open(input(pack(frame)))).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
    const signal = AbortSignal.abort(new Error('cancelled'))
    await expect(flirReader.open({ ...input(camera), signal })).rejects.toThrow('cancelled')
  })
})

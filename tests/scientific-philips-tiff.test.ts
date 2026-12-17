import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { openTiffDocument } from '../src/codecs/tiff.ts'
import { readTiffTilePresence } from '../src/codecs/tiff-read.ts'
import type { ScientificDataset, ScientificPlaneReadRequest } from '../src/scientific/dataset.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { philipsTiffReader } from '../src/scientific/readers/philips-tiff.ts'
import { tiffReader } from '../src/scientific/readers/tiff.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

const bytes = (name = 'philips') =>
  readFileSync(`tests/fixtures/scientific-containers/${name}.tiff`)
const context = (source: ImageSource) => ({ primary: { id: 'slide', name: 'slide.tiff', source } })
const open = (data = bytes()) =>
  new ScientificReaderRegistry([tiffReader, philipsTiffReader]).open(
    context(new MemorySource(data)),
  )
const changed = (from: string, to: string) => {
  const data = bytes()
  const offset = data.indexOf(from)
  if (offset < 0 || from.length !== to.length) throw new Error('Invalid Philips TIFF fixture edit')
  data.write(to, offset)
  return context(new MemorySource(data))
}

const read = async (
  dataset: ScientificDataset,
  options: Partial<ScientificPlaneReadRequest> = {},
) => {
  const { x = 0, y = 0, width = 2, height = 1 } = options
  const channels = dataset.descriptor.components.length
  const result = new Uint8Array(width * height * channels)
  let pixels = 0
  for await (const block of dataset.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: [],
    width,
    height,
    ...options,
  })) {
    const column = block.x - x
    const row = block.y - y
    for (let i = 0; i < block.height; i++)
      result.set(
        block.data.subarray(i * block.stride, i * block.stride + block.width * channels),
        ((row + i) * width + column) * channels,
      )
    pixels += block.width * block.height
    block.release?.()
  }
  expect(pixels).toBe(width * height)
  return [...result]
}

// The synthetic classic TIFF stores separate LONG offsets and SHORT byte counts.
const tileTable = (data: Buffer, tag: 324 | 325) => {
  const start = data.readUInt32LE(4)
  const count = data.readUInt16LE(start)
  for (let i = 0; i < count; i++) {
    const entry = start + 2 + i * 12
    if (data.readUInt16LE(entry) === tag) return data.readUInt32LE(entry + 8)
  }
  throw new Error('Missing tile table')
}

describe('Philips TIFF', () => {
  it('uses the rounded XML spacing ratio and strips padding from the reduced level', async () => {
    const doc = await open()
    expect(doc.reader.id).toBe('purejsimage/philips-tiff')
    expect(doc.datasets.map(({ id }) => id)).toEqual(['pyramid', 'macro', 'label'])
    const pyramid = await doc.openDataset('pyramid')
    expect(pyramid.descriptor).toMatchObject({
      sampleType: 'uint8',
      components: [{ kind: 'red' }, { kind: 'green' }, { kind: 'blue' }, { kind: 'alpha' }],
      axes: [
        {
          id: 'x',
          unit: 'µm',
          length: 48,
          coordinates: { step: 0.27 },
          calibration: { resourceId: 'slide' },
        },
        { id: 'y', unit: 'µm', length: 48, coordinates: { step: 0.31 } },
      ],
      metadata: {
        philips: {
          missingTiles: 'transparent',
          levels: [
            { ifd: 0, downsample: 1 },
            { ifd: 2, downsample: 2, paddedWidth: 32, paddedHeight: 32 },
          ],
        },
      },
    })
    expect(pyramid.descriptor.levels[1]).toMatchObject({
      axisLengths: [
        { axisId: 'x', length: 24 },
        { axisId: 'y', length: 24 },
      ],
      axisCoordinates: [{ coordinates: { step: 0.54 } }, { coordinates: { step: 0.62 } }],
    })
    expect(await read(pyramid)).toEqual([10, 20, 30, 255, 11, 20, 32, 255])
    expect(await read(pyramid, { resolutionLevel: 1 })).toEqual([60, 70, 80, 255, 61, 70, 82, 255])
    expect(await read(pyramid, { x: 22, y: 23, resolutionLevel: 1 })).toEqual([
      82, 93, 147, 255, 83, 93, 149, 255,
    ])
    await expect(read(pyramid, { x: 23, resolutionLevel: 1 })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    await expect(read(pyramid, { signal: AbortSignal.abort() })).rejects.toMatchObject({
      name: 'AbortError',
    })
  })

  it('returns alpha zero only for absent tiles, including partial edges on all four sides', async () => {
    const pyramid = await (await open()).openDataset('pyramid')
    const result = await read(pyramid, { x: 13, y: 15, width: 21, height: 20 })
    const expected: number[] = []
    for (let y = 15; y < 35; y++)
      for (let x = 13; x < 34; x++) {
        if (x >= 16 && x < 32 && y >= 16 && y < 32) expected.push(0, 0, 0, 0)
        else expected.push(10 + x, 20 + y, 30 + 2 * x + y, 255)
      }
    expect(result).toEqual(expected)
    expect(await read(pyramid, { resolutionLevel: 1, x: 16, y: 16, width: 1 })).toEqual([
      76, 86, 128, 255,
    ])
  })

  it('reads JPEG BigTIFF with shared tables and agrees with libtiff across tiles', async () => {
    const doc = await open(bytes('philips-jpeg'))
    const pyramid = await doc.openDataset('pyramid')
    expect(await read(pyramid, { x: 16, y: 16 })).toEqual([0, 0, 0, 0, 0, 0, 0, 0])
    const values = await read(pyramid, { x: 14, y: 32, width: 4, height: 2 })
    // TIFFReadTile with JPEGCOLORMODE_RGB on the synthetic 4:4:4 BigTIFF.
    const reference = [
      23, 53, 91, 25, 53, 92, 28, 53, 94, 28, 52, 96, 24, 54, 92, 24, 54, 92, 28, 53, 94, 29, 53,
      97,
    ]
    for (const [i, value] of reference.entries()) {
      const offset = 4 * Math.floor(i / 3)
      expect(Math.abs((values[offset + (i % 3)] ?? NaN) - value)).toBeLessThanOrEqual(2)
      expect(values[offset + 3]).toBe(255)
    }
  })

  it('prefers a stripped TIFF macro and decodes the XML-only baseline JPEG label', async () => {
    const doc = await open()
    const macro = await doc.openDataset('macro')
    expect(macro.descriptor.metadata).toMatchObject({
      philips: { kind: 'macro', storage: 'directory', ifd: 1 },
    })
    expect(await read(macro, { x: 2, y: 1 })).toEqual([112, 121, 135, 113, 121, 137])
    const label = await doc.openDataset('label')
    expect(label.descriptor).toMatchObject({
      axes: [
        { id: 'x', length: 6 },
        { id: 'y', length: 4 },
      ],
      metadata: { philips: { kind: 'label', storage: 'xml' } },
    })
    const values = await read(label)
    const reference = [32, 79, 151, 40, 80, 152] // libjpeg via Pillow
    for (const [i, value] of reference.entries())
      expect(Math.abs((values[i] ?? NaN) - value)).toBeLessThanOrEqual(2)
  })

  it('uses the TIFF range index without touching present tile payloads for an empty crop', async () => {
    const data = bytes()
    const source = new MemorySource(data)
    const reads: number[] = []
    const tileStart = data.readUInt32LE(tileTable(data, 324))
    const tileEnd = data.readUInt32LE(4)
    const tracked: ImageSource = {
      size: 8_000_000_000,
      read(offset, length, options) {
        // The shared 16-byte header read overlaps the classic TIFF's first eight payload bytes.
        const header = offset === 0 && length <= 16
        if (!header && offset < tileEnd && offset + length > tileStart) reads.push(offset)
        return source.read(offset, length, options)
      },
    }
    const doc = await philipsTiffReader.open(context(tracked))
    const pyramid = await doc.openDataset('pyramid')
    expect(await read(pyramid, { x: 20, y: 25 })).toEqual([0, 0, 0, 0, 0, 0, 0, 0])
    expect(reads).toEqual([])
    expect(await read(pyramid, { x: 15, y: 16 })).toEqual([25, 36, 76, 255, 0, 0, 0, 0])
    expect(reads).toEqual([data.readUInt32LE(tileTable(data, 324) + 3 * 4)])
  })

  it('keeps ordinary TIFF decode strict and validates tile presence selections', async () => {
    const tiff = await openTiffDocument(new MemorySource(bytes()))
    const decoder = await tiff.topLevelDirectories[0]?.createRasterDecoder()
    if (!decoder) throw new Error('Missing tiled directory')
    expect(await readTiffTilePresence(decoder, 1, 0, 2)).toEqual(Uint8Array.of(1, 0, 1))
    await expect(readTiffTilePresence(decoder, 3, 0, 1)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    const normal = decoder.decode({ x: 16, y: 16, width: 1, height: 1 })[Symbol.asyncIterator]()
    await expect(normal.next()).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it.each([324, 325])('rejects an unmatched zero in tile table %i', async (tag) => {
    const data = bytes()
    if (tag === 324) data.writeUInt32LE(0, tileTable(data, 324))
    else data.writeUInt16LE(0, tileTable(data, 325))
    const dataset = await (await open(data)).openDataset('pyramid')
    await expect(read(dataset)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('probes only hinted resources and recognizes both TIFF signatures with reused buffers', async () => {
    for (const name of ['philips', 'philips-jpeg']) {
      const data = bytes(name)
      const buffer = new Uint8Array(4096)
      let count = 0
      const source: ImageSource = {
        size: data.length,
        async read(offset, length) {
          count++
          buffer.fill(0)
          buffer.set(data.subarray(offset, offset + length))
          return buffer.subarray(0, length)
        },
      }
      expect(
        (await philipsTiffReader.probe({ primary: { id: 'other', source, name: 'other.x3p' } }))
          .confidence,
      ).toBe(0)
      expect(count).toBe(0)
      expect((await philipsTiffReader.probe(context(source))).confidence).toBe(1)
      expect(count).toBe(5)
    }
    for (const input of [
      changed('Philips DP', 'Another DP'),
      changed('DPUfsImport', 'DPUfsSource'),
    ]) {
      expect((await philipsTiffReader.probe(input)).confidence).toBe(0)
      await expect(philipsTiffReader.open(input)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
  })

  it.each([
    [
      'PIIM_PIXEL_DATA_REPRESENTATION_NUMBER">1',
      'PIIM_PIXEL_DATA_REPRESENTATION_NUMBER">0',
      'INVALID_INPUT',
    ],
    ['PIM_DP_IMAGE_COLUMNS">48', 'PIM_DP_IMAGE_COLUMNS">32', 'INVALID_INPUT'],
    [
      'PIIM_PIXEL_DATA_REPRESENTATION_ROWS">32',
      'PIIM_PIXEL_DATA_REPRESENTATION_ROWS">31',
      'INVALID_INPUT',
    ],
    ['0.000454545', '0.000350000', 'UNSUPPORTED_OPERATION'],
    ['0.00031', '0.00000', 'INVALID_INPUT'],
    ['level=1', 'level=2', 'INVALID_INPUT'],
    ['LABELIMAGE', 'MACROIMAGE', 'INVALID_INPUT'],
    ['/9j/', '!9j/', 'INVALID_INPUT'],
  ])('rejects conflicting Philips metadata %s', async (from, to, code) => {
    await expect(philipsTiffReader.open(changed(from, to))).rejects.toMatchObject({ code })
  })
})

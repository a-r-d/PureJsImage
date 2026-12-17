import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ScientificDataset, ScientificPlaneReadRequest } from '../src/scientific/dataset.ts'
import {
  getScientificDatasetIdentity,
  type ScientificOpenContext,
  ScientificReaderRegistry,
} from '../src/scientific/reader.ts'
import { jpegReader } from '../src/scientific/readers/jpeg.ts'
import { miraxReader } from '../src/scientific/readers/mirax.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

const scan = 'tests/fixtures/scientific-containers/mirax-example/scan'
const preview = readFileSync(`${scan}.mrxs`)
const ini = readFileSync(`${scan}/Slidedat.ini`, 'utf8')
const index = readFileSync(`${scan}/Index.dat`)
const data = readFileSync(`${scan}/Data0000.dat`)

const context = (
  options: {
    header?: string
    index?: Uint8Array
    data?: Uint8Array | ImageSource
    missing?: string
  } = {},
): ScientificOpenContext => {
  const binary = options.data ?? data
  const files = new Map<string, ImageSource>([
    ['batch/scan/Slidedat.ini', new MemorySource(new TextEncoder().encode(options.header ?? ini))],
    ['batch/scan/Index.dat', new MemorySource(options.index ?? index)],
    ['batch/scan/Data0000.dat', binary instanceof Uint8Array ? new MemorySource(binary) : binary],
  ])
  return {
    primary: { id: 'slide', name: 'batch/scan.mrxs', source: new MemorySource(preview) },
    companions: {
      async resolve(request) {
        if (request.kind !== 'relative-name' || request.name === options.missing) return undefined
        const source = files.get(request.name)
        return source && { id: request.name, name: request.name, source }
      },
    },
  }
}

const open = async (options?: Parameters<typeof context>[0]) => {
  const doc = await new ScientificReaderRegistry([miraxReader]).open(context(options))
  return doc.openDataset('image')
}

const read = async (
  dataset: ScientificDataset,
  request: Partial<ScientificPlaneReadRequest> = {},
) => {
  let pixels: number[] | undefined
  for await (const block of dataset.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: [],
    ...request,
  })) {
    try {
      expect(pixels).toBeUndefined()
      expect(block.format).toEqual({ sampleType: 'uint8', channels: 4, planar: false })
      expect([block.x, block.y]).toEqual([request.x ?? 0, request.y ?? 0])
      pixels = Array.from(block.data)
    } finally {
      block.release?.()
    }
  }
  if (!pixels) throw new Error('Expected a MIRAX region')
  return pixels
}

const dark = [40, 40, 40, 255]
const light = [180, 180, 180, 255]
const blank = [0, 0, 0, 0]

describe('MIRAX MRXS level 0', () => {
  it('opens the named directory, preserves companion identity and calibrates both axes', async () => {
    const image = await open()
    expect(image.descriptor.axes).toMatchObject([
      {
        id: 'x',
        kind: 'space',
        unit: 'µm',
        length: 44,
        coordinates: { type: 'linear', origin: 0, step: 0.25 },
        calibration: { kind: 'embedded', resourceId: 'batch/scan/Slidedat.ini' },
      },
      {
        id: 'y',
        kind: 'space',
        unit: 'µm',
        length: 8,
        coordinates: { type: 'linear', origin: 0, step: 0.5 },
      },
    ])
    expect(getScientificDatasetIdentity(image)?.resources.map((r) => r.id)).toEqual([
      'batch/scan/Data0000.dat',
      'batch/scan/Index.dat',
      'batch/scan/Slidedat.ini',
      'slide',
    ])
    // OpenSlide 4.0.1 read_region((13, 3), 0, (2, 1)) on the synthetic directory.
    expect(await read(image, { x: 13, y: 3, width: 2, height: 1 })).toEqual([...dark, ...light])
    expect(await read(image, { x: 29, y: 6, width: 2, height: 2 })).toEqual([
      ...light,
      ...blank,
      ...light,
      ...blank,
    ])
  })

  it('distinguishes a .mrxs JPEG preview from ordinary JPEG files', async () => {
    const input = context()
    const registry = new ScientificReaderRegistry([jpegReader, miraxReader])
    expect((await registry.open(input)).reader.id).toBe('purejsimage/mirax')
    await expect(registry.open({ primary: input.primary })).rejects.toThrow(
      'batch/scan/Slidedat.ini',
    )
    expect(
      (await miraxReader.probe({ ...input, primary: { ...input.primary, name: 'scan.jpg' } }))
        .confidence,
    ).toBe(0)
    expect(
      (
        await miraxReader.probe({
          ...input,
          primary: { ...input.primary, source: new MemorySource(index) },
        })
      ).confidence,
    ).toBe(0)
  })

  it('accepts saved slides with a truncated UTF-16 data header and ignores unused data files', async () => {
    const wide = Buffer.from(data)
    wide.write(data.subarray(5, 37).toString('ascii'), 5, 32, 'utf16le')
    wide.set([48, 0, 48], 37)
    const header = ini.replace('FILE_COUNT = 1', 'FILE_COUNT = 2\nFILE_1 = Data0001.dat')
    const image = await open({ data: wide, header })
    expect(await read(image, { x: 2, y: 0, width: 1, height: 1 })).toEqual(dark)
  })

  it('leaves a gap when an active camera has no JPEG entry', async () => {
    const sparse = Buffer.from(index)
    sparse.writeUInt32LE(1, 72)
    const image = await open({ index: sparse })
    expect(await read(image, { x: 15, y: 4, width: 2, height: 1 })).toEqual([...dark, ...blank])
  })

  it('reads only intersecting payloads and leaves unindexed fields transparent', async () => {
    const reads: number[][] = []
    const scratch = new Uint8Array(data.length + 3)
    const image = await open({
      data: {
        size: data.length,
        async read(offset, length) {
          reads.push([offset, length])
          scratch.fill(0)
          scratch.set(data.subarray(offset, offset + length), 3)
          return scratch.subarray(3, 3 + length)
        },
      },
    })
    expect(reads).toEqual([
      [0, 40],
      [296, 27],
    ])
    expect(await read(image, { x: 40, y: 1, width: 1, height: 1 })).toEqual(blank)
    expect(reads.length).toBe(2)
    expect(await read(image, { x: 27, y: 7, width: 1, height: 1 })).toEqual(light)
    expect(reads.slice(2)).toEqual([[954, 631]])
    expect(await read(image, { x: 0, y: 1, width: 1, height: 1 })).toEqual(dark)
    expect(reads.slice(3)).toEqual([[323, 631]])
  })

  it('uses measured signed XY positions and logical overlap order even for reversed index records', async () => {
    const order = Buffer.from(index)
    index.copy(order, 80, 96, 112)
    index.copy(order, 96, 80, 96)
    const offsets = Buffer.from(data)
    offsets.writeInt32LE(-1, 297)
    offsets.writeInt32LE(12, 306)
    offsets.writeInt32LE(1, 310)
    const image = await open({ index: order, data: offsets })
    expect(await read(image, { x: 11, y: 0, width: 2, height: 2 })).toEqual([
      ...dark,
      ...dark,
      ...dark,
      ...light,
    ])
    expect(await read(image, { x: 27, y: 1, width: 2, height: 1 })).toEqual([...light, ...blank])
  })

  it('resolves a seam where the next logical JPEG row overrides the right camera', async () => {
    // Two camera columns, each covering a 2 by 2 JPEG grid. The lower left
    // tile has logical index 5, the offset upper right tile has index 2.
    const header = ini
      .replace('IMAGENUMBER_X = 3', 'IMAGENUMBER_X = 4')
      .replace('IMAGENUMBER_Y = 1', 'IMAGENUMBER_Y = 2')
      .replace('DivisionsPerSide = 1', 'DivisionsPerSide = 2')
    const order = Buffer.from(index)
    order.writeUInt32LE(5, 80)
    order.writeUInt32LE(2, 96)
    order.writeUInt32LE(18, 156)
    const offsets = Buffer.from(data)
    offsets.writeInt32LE(30, 306)
    offsets.writeInt32LE(2, 310)
    const image = await open({ index: order, data: offsets, header })
    expect(await read(image, { x: 30, y: 7, width: 1, height: 3 })).toEqual([
      ...light,
      ...dark,
      ...dark,
    ])
  })

  it('splits concatenated JPEGs and skips inactive camera fragments', async () => {
    const header = ini
      .replace('IMAGENUMBER_X = 3', 'IMAGENUMBER_X = 4')
      .replace('IMAGENUMBER_Y = 1', 'IMAGENUMBER_Y = 2')
      .replace('CONCAT_FACTOR = 0', 'CONCAT_FACTOR = 1')
    const order = Buffer.from(index)
    order.writeUInt32LE(2, 96)
    order.writeUInt32LE(data.length, 152)
    order.writeUInt32LE(8 * 9, 156)
    const offsets = Buffer.alloc(8 * 9)
    offsets[0] = 1
    offsets[9] = 1
    offsets.writeInt32LE(7, 10)
    offsets[54] = 1
    offsets.writeInt32LE(14, 55)
    offsets.writeInt32LE(4, 59)
    const image = await open({ index: order, data: Buffer.concat([data, offsets]), header })
    expect(await read(image, { x: 14, y: 3, width: 2, height: 2 })).toEqual([
      ...dark,
      ...blank,
      ...light,
      ...light,
    ])
  })

  it.each(['Slidedat.ini', 'Index.dat', 'Data0000.dat'])(
    'reports a missing %s with its name',
    async (file) => {
      const missing = `batch/scan/${file}`
      await expect(open({ missing })).rejects.toThrow(missing)
    },
  )

  it.each([
    ['CURRENT_SLIDE_VERSION = 1.9', 'CURRENT_SLIDE_VERSION = 2.2', /brightfield/],
    ['[GENERAL]', '[GENERAL]\nSLIDE_CREATION_FINISHED = False', /incomplete/i],
    ['[GENERAL]', '[LAYER_0_SECTION]\nSQRT2_RESIZED = True\n[GENERAL]', /resampling/],
    ['[GENERAL]', '[GENERAL/other]', /section/],
    ['VIMSLIDE_POSITION_BUFFER', 'StitchingIntensityLayer', /position_buffer/i],
    ['Data0000.dat', '../Data0000.dat', /filename/],
    ['JPEG', 'PNG', /JPEG/],
    ['IMAGENUMBER_X = 3', 'IMAGENUMBER_X = 262145', /exceeds/],
    ['DIGITIZER_HEIGHT = 8', 'DIGITIZER_HEIGHT = 8\nDIGITIZER_HEIGHT = 9', /duplicate/i],
  ] as const)(
    'rejects unsupported or unsafe Slidedat.ini values for %s',
    async (original, change, message) => {
      await expect(open({ header: ini.replace(original, change) })).rejects.toThrow(message)
    },
  )

  it.each([
    [5, 0, /identifier/],
    [37, 0xffffffff, /pointer/],
    [72, 500, /truncated/i],
    [76, 72, /repeated/i],
    [84, data.length, /bounds/],
    [88, 1048577, /1 MiB/],
    [92, 1, /file index/],
    [96, 0, /duplicate/],
    [100, 323, /overlapping/i],
    [156, 18, /camera grid/],
  ] as const)('rejects an invalid index word at byte %i', async (at, value, message) => {
    const damaged = Buffer.from(index)
    damaged.writeUInt32LE(value, at)
    await expect(open({ index: damaged })).rejects.toThrow(message)
  })

  it('reports mismatched slide identities and malformed camera flags', async () => {
    const damaged = Buffer.from(data)
    damaged[5] = 0
    await expect(open({ data: damaged })).rejects.toThrow(/identifier/)
    damaged.set(data)
    damaged[296] = 2
    await expect(open({ data: damaged })).rejects.toThrow(/camera flag/)
  })

  it('fails a damaged intersecting JPEG instead of treating it as a sparse tile', async () => {
    const damaged = Buffer.from(data)
    damaged[953] = 0
    const image = await open({ data: damaged })
    expect(await read(image, { x: 20, y: 1, width: 1, height: 1 })).toEqual(light)
    await expect(read(image, { x: 1, y: 1, width: 1, height: 1 })).rejects.toThrow(/incomplete/i)
    const wrongSize = await open({
      header: ini.replace('DIGITIZER_HEIGHT = 8', 'DIGITIZER_HEIGHT = 9'),
    })
    await expect(read(wrongSize)).rejects.toThrow(/dimensions/)
  })

  it('bounds the requested output before touching payloads and honors cancellation', async () => {
    const header = ini
      .replace('IMAGENUMBER_X = 3', 'IMAGENUMBER_X = 9')
      .replace('IMAGENUMBER_Y = 1', 'IMAGENUMBER_Y = 3')
      .replace('DivisionsPerSide = 1', 'DivisionsPerSide = 3')
      .replace('DIGITIZER_WIDTH = 16', 'DIGITIZER_WIDTH = 1024')
      .replace('DIGITIZER_HEIGHT = 8', 'DIGITIZER_HEIGHT = 1024')
    const image = await open({ header })
    await expect(read(image)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    await expect(read(image, { resolutionLevel: 1 })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    await expect(read(image, { displayAxes: ['y', 'x'] })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    await expect(read(image, { signal: AbortSignal.abort(new Error('Stop')) })).rejects.toThrow(
      'Stop',
    )
  })
})

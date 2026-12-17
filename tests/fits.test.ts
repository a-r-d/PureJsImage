import { describe, expect, it } from 'vitest'
import type { RasterSampleType } from '../src/raster.ts'
import { openFits } from '../src/scientific/formats/fits.ts'
import { nearestSpectralChannel, ScientificReaderRegistry } from '../src/scientific/index.ts'
import { fitsReader } from '../src/scientific/readers/fits.ts'
import { readRasterSample } from '../src/scientific/samples.ts'
import { encodeFitsCompressed } from '../src/scientific/writers/fits.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

type FixtureValue = string | boolean | number

interface FixtureHdu {
  readonly primary: boolean
  readonly bitpix: number
  readonly dimensions: readonly number[]
  readonly values?: readonly FixtureValue[]
  readonly extensionType?: string
  readonly extraCards?: readonly string[]
}

const valueText = (value: FixtureValue): string => {
  if (typeof value === 'string') return `'${value.replaceAll("'", "''")}'`
  if (typeof value === 'boolean') return value ? 'T' : 'F'
  return String(value)
}

const card = (keyword: string, value?: FixtureValue, comment?: string): string => {
  const prefix = keyword.padEnd(8, ' ')
  if (value === undefined) return `${prefix}${comment ?? ''}`.padEnd(80, ' ')
  const text = valueText(value)
  const field = typeof value === 'string' ? text.padEnd(20, ' ') : text.padStart(20, ' ')
  return `${prefix}= ${field}${comment ? ` / ${comment}` : ''}`.padEnd(80, ' ').slice(0, 80)
}

const sampleBytes = (bitpix: number): number => Math.abs(bitpix) / 8

const dataBytes = (bitpix: number, values: readonly FixtureValue[]): Uint8Array => {
  const output = new Uint8Array(values.length * sampleBytes(bitpix))
  const view = new DataView(output.buffer)
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index]
    if (typeof value !== 'number') throw new Error('FITS fixture samples must be numeric')
    const offset = index * sampleBytes(bitpix)
    if (bitpix === 8) view.setUint8(offset, value)
    else if (bitpix === 16) view.setInt16(offset, value, false)
    else if (bitpix === 32) view.setInt32(offset, value, false)
    else if (bitpix === 64) view.setBigInt64(offset, BigInt(value), false)
    else if (bitpix === -32) view.setFloat32(offset, value, false)
    else view.setFloat64(offset, value, false)
  }
  return output
}

const hduBytes = (options: FixtureHdu): Uint8Array => {
  const cards = [
    card(
      options.primary ? 'SIMPLE' : 'XTENSION',
      options.primary ? true : (options.extensionType ?? 'IMAGE'),
    ),
    card('BITPIX', options.bitpix),
    card('NAXIS', options.dimensions.length),
    ...options.dimensions.map((dimension, index) => card(`NAXIS${index + 1}`, dimension)),
    ...(options.primary ? [] : [card('PCOUNT', 0), card('GCOUNT', 1)]),
    ...(options.extraCards ?? []),
    card('END'),
  ]
  const headerLength = Math.ceil((cards.length * 80) / 2_880) * 2_880
  const values = options.values ?? []
  const data = dataBytes(options.bitpix, values)
  const dataLength = Math.ceil(data.byteLength / 2_880) * 2_880
  const output = new Uint8Array(headerLength + dataLength)
  output.fill(0x20, 0, headerLength)
  output.set(new TextEncoder().encode(cards.join('')))
  output.set(data, headerLength)
  return output
}

const documentBytes = (...hdus: readonly FixtureHdu[]): Uint8Array => {
  const parts = hdus.map(hduBytes)
  const output = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0))
  let offset = 0
  for (const part of parts) {
    output.set(part, offset)
    offset += part.byteLength
  }
  return output
}

const readValues = async (
  dataset: Awaited<ReturnType<Awaited<ReturnType<typeof openFits>>['openImage']>>,
  request: {
    readonly z: number
    readonly x?: number
    readonly y?: number
    readonly width?: number
    readonly height?: number
  } = { z: 0 },
): Promise<number[]> => {
  const values: number[] = []
  for await (const block of dataset.readPlane({ c: 0, t: 0, ...request })) {
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    const bytes = sampleBytesForType(block.format.sampleType)
    for (let row = 0; row < block.height; row += 1) {
      for (let x = 0; x < block.width; x += 1) {
        values.push(
          readRasterSample(
            block.data,
            view,
            row * block.stride + x * bytes,
            block.format.sampleType,
          ),
        )
      }
    }
  }
  return values
}

const sampleBytesForType = (sampleType: RasterSampleType): number =>
  sampleType === 'uint8' || sampleType === 'int8'
    ? 1
    : sampleType === 'uint16' || sampleType === 'int16' || sampleType === 'float16'
      ? 2
      : sampleType === 'uint32' || sampleType === 'int32' || sampleType === 'float32'
        ? 4
        : 8

class RecordingSource implements ImageSource {
  readonly size: number
  readonly reads: { readonly offset: number; readonly length: number }[] = []
  readonly #bytes: Uint8Array

  constructor(bytes: Uint8Array) {
    this.#bytes = bytes
    this.size = bytes.byteLength
  }

  async read(offset: number, length: number): Promise<Uint8Array> {
    this.reads.push({ offset, length })
    return this.#bytes.subarray(offset, Math.min(this.size, offset + length))
  }
}

describe('FITS scientific image arrays', () => {
  it('preserves undefined value cards and comments without inventing a metadata value', async () => {
    const raw =
      'PDC_VAR =                      / PDC variability goodness metric for target'.padEnd(80)
    const bytes = documentBytes({
      primary: true,
      bitpix: 8,
      dimensions: [1],
      values: [5],
      extraCards: [raw, 'MISSING = '.padEnd(80), card('EMPTY', '')],
    })
    const document = await openFits(bytes)
    const cards = document.hdus[0]?.cards
    expect(cards?.find((card) => card.keyword === 'PDC_VAR')).toEqual({
      kind: 'value',
      keyword: 'PDC_VAR',
      raw,
      comment: 'PDC variability goodness metric for target',
    })
    const dataset = await document.openImage(0)
    expect(dataset.metadata).not.toHaveProperty('PDC_VAR')
    expect(dataset.metadata).not.toHaveProperty('MISSING')
    expect(dataset.metadata).toHaveProperty('EMPTY', '')
    expect(await readValues(dataset)).toEqual([5])
  })

  it('keeps both ORIGIN strings in order and reads the cube without choosing an origin', async () => {
    const first = card('ORIGIN', 'STScI-STSDAS', 'original pipeline')
    const second = card('ORIGIN', 'NOAO-IRAF', 'later export')
    const bytes = documentBytes({
      primary: true,
      bitpix: -32,
      dimensions: [2, 1, 2],
      values: [1, 2, 3, 4],
      extraCards: [first, card('BSCALE', 2), second],
    })
    const document = await openFits(bytes)
    const origins = document.hdus[0]?.cards.filter((entry) => entry.keyword === 'ORIGIN')
    expect(origins?.map((entry) => entry.raw)).toEqual([first, second])
    const image = await document.openImage(0)
    expect(image.metadata).not.toHaveProperty('ORIGIN')
    expect(image.metadata).toHaveProperty('BSCALE', '2')
    expect(await readValues(image, { z: 1 })).toEqual([6, 8])
  })

  it('summarizes matching origins per HDU and keeps a conflict ambiguous after a third card', async () => {
    const first = card('ORIGIN', 'original')
    const second = card('ORIGIN', 'export')
    const image = { bitpix: 8, dimensions: [1], values: [7] }
    const document = await openFits(
      documentBytes(
        { ...image, primary: true, extraCards: [first, second, first] },
        { ...image, primary: false, extraCards: [second, second] },
      ),
    )
    expect((await document.openImage(0)).metadata).not.toHaveProperty('ORIGIN')
    expect((await document.openImage(1)).metadata).toHaveProperty('ORIGIN', 'export')
  })

  it.each([
    ['NAXIS1', [card('NAXIS1', 2)]],
    ['BITPIX', [card('BITPIX', 8)]],
    ['BSCALE', [card('BSCALE', 1), card('BSCALE', 2)]],
    ['ORIGIN', [card('ORIGIN', 'first'), card('ORIGIN', 2)]],
    ['ORIGIN', [card('ORIGIN', 1), card('ORIGIN', 'second')]],
  ] as const)('rejects ambiguous or malformed repeated %s values', async (keyword, extraCards) => {
    const bytes = documentBytes({
      primary: true,
      bitpix: 8,
      dimensions: [1],
      values: [1],
      extraCards,
    })
    await expect(openFits(bytes)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: `FITS header repeats ${keyword}`,
    })
  })

  it.each([
    [8, 'uint8', [0, 127, 255]],
    [16, 'int16', [-32_768, 0, 32_767]],
    [32, 'int32', [-2_000_000_000, 0, 2_000_000_000]],
    [64, 'int64', [-Number.MAX_SAFE_INTEGER, 0, Number.MAX_SAFE_INTEGER]],
    [-32, 'float32', [-1.5, 0.25, 100.5]],
    [-64, 'float64', [-1.25, Math.PI, 1e100]],
  ] as const)('decodes BITPIX=%i big-endian samples as %s', async (bitpix, sampleType, values) => {
    const document = await openFits(
      documentBytes({ primary: true, bitpix, dimensions: [3], values }),
    )
    const dataset = await document.openImage(0)
    expect(dataset.sampleType).toBe(sampleType)
    const decoded = await readValues(dataset)
    values.forEach((value, index) => {
      expect(decoded[index]).toBeCloseTo(value, bitpix === -32 ? 5 : 12)
    })
  })

  it('maps 1D, 2D, and selected 3D Z/ROI arrays onto raster coordinates', async () => {
    const one = await openFits(
      documentBytes({ primary: true, bitpix: 8, dimensions: [4], values: [1, 2, 3, 4] }),
    )
    const oneDataset = await one.openImage(0)
    expect([oneDataset.sizeX, oneDataset.sizeY, oneDataset.sizeZ]).toEqual([4, 1, 1])
    const two = await openFits(
      documentBytes({ primary: true, bitpix: 16, dimensions: [3, 2], values: [0, 1, 2, 3, 4, 5] }),
    )
    expect(
      await readValues(await two.openImage(0), { z: 0, x: 1, y: 0, width: 2, height: 2 }),
    ).toEqual([1, 2, 4, 5])
    const cubeValues = Array.from({ length: 24 }, (_, index) => index)
    const cube = await openFits(
      documentBytes({ primary: true, bitpix: 32, dimensions: [4, 3, 2], values: cubeValues }),
    )
    expect(
      await readValues(await cube.openImage(0), { z: 1, x: 1, y: 1, width: 2, height: 2 }),
    ).toEqual([17, 18, 21, 22])
  })

  it('opens an IMAGE extension after an empty primary and retains typed/repeated header cards', async () => {
    const bytes = documentBytes(
      { primary: true, bitpix: 8, dimensions: [] },
      {
        primary: false,
        bitpix: 16,
        dimensions: [2, 2],
        values: [1, 2, 3, 4],
        extraCards: [
          card('OBJECT', "M87's core", 'slash / remains in comment'),
          card('COMMENT', undefined, ' first note'),
          card('COMMENT', undefined, ' second note'),
          card('HISTORY', undefined, ' calibrated'),
          card('CUSTOM', 42),
        ],
      },
    )
    const document = await openFits(bytes)
    expect(document.hdus).toHaveLength(2)
    expect(document.hdus[0]?.canOpenRaster).toBe(false)
    expect(document.hdus[1]).toMatchObject({
      primary: false,
      extensionType: 'IMAGE',
      dimensions: [2, 2],
      canOpenRaster: true,
    })
    expect(document.hdus[1]?.cards.filter(({ keyword }) => keyword === 'COMMENT')).toHaveLength(2)
    expect(document.hdus[1]?.cards.find(({ keyword }) => keyword === 'OBJECT')).toMatchObject({
      value: "M87's core",
      comment: 'slash / remains in comment',
    })
    expect(await readValues(await document.openImage(1))).toEqual([1, 2, 3, 4])
  })

  it('preserves bytes when BLANK is outside the stored domain', async () => {
    const fits = await openFits(
      documentBytes({
        primary: true,
        bitpix: 8,
        dimensions: [3],
        values: [0, 255, 123],
        extraCards: [card('BLANK', -9999)],
      }),
    )
    const image = await fits.openImage(0)
    expect(image.sampleType).toBe('uint8')
    expect(await readValues(image)).toEqual([0, 255, 123])
  })

  it('applies BSCALE/BZERO, preserves unsigned conventions, and maps integer BLANK to NaN', async () => {
    const scaled = await openFits(
      documentBytes({
        primary: true,
        bitpix: 16,
        dimensions: [3],
        values: [-2, 0, 2],
        extraCards: [card('BSCALE', 0.5), card('BZERO', 10)],
      }),
    )
    const scaledDataset = await scaled.openImage(0)
    expect(scaledDataset.sampleType).toBe('float64')
    expect(await readValues(scaledDataset)).toEqual([9, 10, 11])

    const unsigned = await openFits(
      documentBytes({
        primary: true,
        bitpix: 16,
        dimensions: [3],
        values: [-32_768, 0, 32_767],
        extraCards: [card('BZERO', 32_768)],
      }),
    )
    const unsignedDataset = await unsigned.openImage(0)
    expect(unsignedDataset.sampleType).toBe('uint16')
    expect(await readValues(unsignedDataset)).toEqual([0, 32_768, 65_535])

    const blank = await openFits(
      documentBytes({
        primary: true,
        bitpix: 32,
        dimensions: [3],
        values: [1, -999, 3],
        extraCards: [card('BLANK', -999), card('BSCALE', 2), card('BZERO', 1)],
      }),
    )
    const blankValues = await readValues(await blank.openImage(0))
    expect(blankValues[0]).toBe(3)
    expect(blankValues[1]).toBeNaN()
    expect(blankValues[2]).toBe(7)
  })

  it('preserves floating-point NaN and infinities', async () => {
    const document = await openFits(
      documentBytes({
        primary: true,
        bitpix: -64,
        dimensions: [3],
        values: [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY],
      }),
    )
    const values = await readValues(await document.openImage(0))
    expect(values[0]).toBeNaN()
    expect(values[1]).toBe(Number.POSITIVE_INFINITY)
    expect(values[2]).toBe(Number.NEGATIVE_INFINITY)
  })

  it('reads only selected cube regions after aligned header parsing', async () => {
    const values = Array.from({ length: 512 * 256 * 3 }, (_, index) => index % 32_000)
    const bytes = documentBytes({ primary: true, bitpix: 16, dimensions: [512, 256, 3], values })
    const source = new RecordingSource(bytes)
    const document = await openFits(source, { maxInputBytes: bytes.byteLength, rowsPerBlock: 1 })
    const dataset = await document.openImage(0)
    const before = document.sourceBytesRead
    expect(await readValues(dataset, { z: 2, x: 20, y: 30, width: 5, height: 2 })).toHaveLength(10)
    expect(dataset.sourceBytesRead - before).toBe(20)
    expect(source.reads.every(({ length }) => length < bytes.byteLength)).toBe(true)
  })

  it('shares the header budget across extensions without counting image data', async () => {
    const bytes = documentBytes(
      { primary: true, bitpix: 8, dimensions: [1], values: [3] },
      {
        primary: false,
        bitpix: 8,
        dimensions: [1],
        values: [7],
        extraCards: Array.from({ length: 36 }, () => card('HISTORY', undefined, 'data reduction')),
      },
    )
    await expect(openFits(bytes, { maxHeaderBlocks: 2 })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
    const doc = await openFits(bytes, { maxHeaderBlocks: 3 })
    expect(await readValues(await doc.openImage(1))).toEqual([7])
  })

  it('enumerates image HDUs and preserves arbitrary FITS rank in ScientificDataset', async () => {
    const values = Array.from({ length: 2 * 2 * 2 * 2 }, (_, index) => index)
    const bytes = documentBytes({
      primary: true,
      bitpix: 16,
      dimensions: [2, 2, 2, 2],
      values,
      extraCards: [
        card('CTYPE3', 'FREQ'),
        card('CUNIT3', 'Hz'),
        card('CRVAL3', 100),
        card('CRPIX3', 1),
        card('CDELT3', 5),
        card('CTYPE4', 'TIME'),
      ],
    })
    const document = await new ScientificReaderRegistry([fitsReader]).open({
      primary: { id: 'ranked', source: new MemorySource(bytes) },
    })
    expect(document.datasets.map(({ id }) => id)).toEqual(['hdu-0'])
    expect(document.datasets[0]?.identity).toMatchObject({
      kind: 'scientific-dataset',
      reader: { id: 'purejsimage/fits', version: '1.0.0' },
      datasetId: 'hdu-0',
      resources: [{ id: 'ranked', identity: { size: bytes.byteLength } }],
    })
    const dataset = await document.openDataset('hdu-0')
    expect(dataset.descriptor.axes).toMatchObject([
      { id: 'x', length: 2 },
      { id: 'y', length: 2 },
      {
        id: 'axis-3',
        name: 'FREQ',
        kind: 'spectral',
        unit: 'Hz',
        length: 2,
        coordinates: { type: 'linear', origin: 100, step: 5 },
        calibration: {
          kind: 'derived',
          resourceId: 'ranked',
          locator: 'fits:hdu:0/header:CRVAL3,CRPIX3,CDELT3,CUNIT3',
          formula: 'fits-linear-wcs-v1',
        },
      },
      { id: 'axis-4', name: 'TIME', kind: 'time', length: 2 },
    ])
    const blocks = []
    for await (const block of dataset.readPlane({
      displayAxes: ['x', 'y'],
      fixedIndices: [
        { axisId: 'axis-4', index: 1 },
        { axisId: 'axis-3', index: 0 },
      ],
    })) {
      blocks.push(block)
    }
    const block = blocks[0]
    if (block === undefined) throw new Error('FITS scientific block is missing')
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    expect([0, 2, 4, 6].map((offset) => view.getInt16(offset, false))).toEqual([8, 9, 10, 11])

    const direct = await openFits(bytes)
    await expect(direct.openImage(0)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
  })

  const wavelengthCube = async (matrix: Record<string, number | string>) => {
    const bytes = await encodeFitsCompressed({
      compression: 'RICE_1',
      dimensions: [1, 1, 3],
      values: Uint8Array.of(5, 50, 100),
      header: { CTYPE3: 'WAVE', CUNIT3: 'nm', CRPIX3: 2, CRVAL3: 540, CDELT3: 10, ...matrix },
    })
    const document = await fitsReader.open({
      primary: { id: 'cube', source: new MemorySource(bytes) },
    })
    return document.openDataset('hdu-1')
  }

  it('selects the correct wavelength on separable descending PC and CD axes', async () => {
    for (const matrix of [
      { PC3_3: -1, PC3_1: 0 },
      { CD3_3: -10, CD1_1: 1, CD2_2: 1 },
    ] as const) {
      const dataset = await wavelengthCube(matrix)
      expect(dataset.descriptor.axes[2]?.coordinates).toEqual({
        type: 'linear',
        origin: 550,
        step: -10,
      })
      expect(dataset.descriptor.axes[2]?.calibration).toMatchObject({
        locator: expect.stringContaining('PC3_3' in matrix ? 'PC3_3' : 'CD3_3'),
      })
      expect(nearestSpectralChannel(dataset, 530, 'axis-3')).toMatchObject({
        channel: 2,
        selected: 530,
      })
    }
  })

  it.each(['VRAD', 'VOPT'])('selects %s channels at the default linear FITS step', async (type) => {
    const bytes = hduBytes({
      primary: true,
      bitpix: 8,
      dimensions: [1, 1, 3],
      values: [5, 50, 100],
      extraCards: [
        card('CTYPE3', type),
        card('CUNIT3', 'km/s'),
        card('CRPIX3', 2),
        card('CRVAL3', 10),
      ],
    })
    const doc = await fitsReader.open({ primary: { id: 'cube', source: new MemorySource(bytes) } })
    const dataset = await doc.openDataset('hdu-0')
    expect(dataset.descriptor.axes[2]?.kind).toBe('spectral')
    expect(nearestSpectralChannel(dataset, 11, 'axis-3')).toMatchObject({
      channel: 2,
      selected: 11,
      unit: 'km/s',
    })
  })

  it('omits linear calibration for coupled axes without rejecting the cube', async () => {
    for (const key of ['PC3_1', 'PC1_3', 'CD3_1', 'CD1_3']) {
      const dataset = await wavelengthCube({
        [key.startsWith('CD') ? 'CD3_3' : 'PC3_3']: -1,
        [key]: 0.25,
      })
      expect(dataset.descriptor.axes[2]?.coordinates).toEqual({ type: 'index' })
      expect(dataset.descriptor.axes[2]?.calibration).toBeUndefined()
      expect(() => nearestSpectralChannel(dataset, 530, 'axis-3')).toThrow(/calibration/)
    }
  })

  it('does not fall back to CDELT for invalid or unsupported WCS', async () => {
    for (const cards of [
      { PC003003: -1 },
      { PC03_3: -1 },
      { PC3_3: 0 },
      { PC3_3: 'unknown' },
      { PC3_3: -1, CD3_3: 10 },
      { CD1_1: 1, CD2_2: 1 },
      { WCSAXES: 2 },
      { CTYPE3: 'WAVE-LOG' },
      { CROTA3: 10 },
    ] as const) {
      const dataset = await wavelengthCube(cards)
      expect(dataset.descriptor.axes[2]?.coordinates).toEqual({ type: 'index' })
      expect(dataset.descriptor.axes[2]?.calibration).toBeUndefined()
    }
  })

  it('rejects malformed headers, unsafe arrays, unsupported HDUs, and truncated data', async () => {
    const valid = hduBytes({ primary: true, bitpix: 8, dimensions: [2, 2], values: [1, 2, 3, 4] })
    const noEnd = valid.slice()
    noEnd.fill(0x20, 5 * 80, 6 * 80)
    await expect(openFits(noEnd)).rejects.toMatchObject({ code: 'INVALID_INPUT' })

    const reordered = valid.slice()
    reordered.set(valid.subarray(80, 160), 0)
    reordered.set(valid.subarray(0, 80), 80)
    await expect(openFits(reordered)).rejects.toMatchObject({ code: 'INVALID_INPUT' })

    const invalidBitpix = valid.slice()
    invalidBitpix.set(new TextEncoder().encode(card('BITPIX', 24)), 80)
    await expect(openFits(invalidBitpix)).rejects.toMatchObject({ code: 'INVALID_INPUT' })

    const huge = hduBytes({
      primary: true,
      bitpix: -64,
      dimensions: [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
    })
    await expect(openFits(huge)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })

    await expect(openFits(valid.subarray(0, 2_881))).rejects.toMatchObject({
      code: 'TRUNCATED_INPUT',
    })

    const int64 = await openFits(
      documentBytes({
        primary: true,
        bitpix: 64,
        dimensions: [1],
        values: [1],
        extraCards: [card('BSCALE', 2)],
      }),
    )
    await expect(int64.openImage(0)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })

    const table = await openFits(
      documentBytes(
        { primary: true, bitpix: 8, dimensions: [] },
        {
          primary: false,
          extensionType: 'BINTABLE',
          bitpix: 8,
          dimensions: [4, 1],
          values: [0, 0, 0, 0],
        },
      ),
    )
    await expect(table.openImage(1)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })

    const four = await openFits(
      documentBytes({ primary: true, bitpix: 8, dimensions: [1, 1, 1, 1], values: [1] }),
    )
    await expect(four.openImage(0)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
  })
})

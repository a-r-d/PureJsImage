import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { type RasterBlock, rasterSampleBytes } from '../src/raster.ts'
import {
  integrateSpectralRange,
  projectScientificVolume,
  renderScientificPlane,
  ScientificReaderRegistry,
} from '../src/scientific/index.ts'
import { createFitsReader, fitsReader, openFits } from '../src/scientific/readers/fits.ts'
import { readRasterBigIntSample, readRasterSample } from '../src/scientific/samples.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

// Astropy 8.0.3 CompImageHDU fixtures. The lossless arrays are defined below.
// The quantized source was sin(i * .34) * 13 + i * .25 with a NaN, exact zeros
// and a constant patch. quantize_level=4, dither_seed=4791, tile_shape=(4,12).
// quantized-pixels.bin contains the *decoded* Astropy arrays in FITS byte order.
const fixture = (name: string) =>
  Uint8Array.from(readFileSync(new URL(`fixtures/astro-tiles/${name}`, import.meta.url)))
const bytes = fixture('astropy.fits.fz')
const gzip = fixture('astropy.fits.fz.gz')
const quantized = fixture('astropy-quantized.fits.fz')
const blockSize = 2880
const firstData = 2 * blockSize

class Ranges implements ImageSource {
  readonly size = bytes.length
  readonly reads: [number, number][] = []
  // Reuse one buffer to catch consumers that retain it after the next read.
  readonly scratch = new Uint8Array(blockSize)
  async read(offset: number, length: number): Promise<Uint8Array> {
    this.reads.push([offset, length])
    this.scratch.set(bytes.subarray(offset, offset + length))
    return this.scratch.subarray(0, length)
  }
}

const samples = async (
  stream: AsyncIterable<RasterBlock>,
  width: number,
  height = 1,
  x = 0,
  y = 0,
): Promise<(number | bigint)[]> => {
  const result = new Array<number | bigint>(width * height)
  let count = 0
  for await (const block of stream) {
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.length)
    const type = block.format.sampleType
    const step = rasterSampleBytes(type)
    for (let j = 0; j < block.height; j++) {
      for (let i = 0; i < block.width; i++) {
        const offset = j * block.stride + i * step
        const index = (j + block.y - y) * width + block.x - x + i
        if (index < 0 || index >= result.length || result[index] !== undefined)
          throw new Error('Invalid tile coverage')
        result[index] =
          type === 'int64' || type === 'uint64'
            ? readRasterBigIntSample(view, offset, type)
            : readRasterSample(block.data, view, offset, type)
        count++
      }
    }
  }
  expect(count).toBe(width * height)
  return result
}

const plane = { z: 0, t: 0 }
const cube = (x: number, y: number, z: number) => (x + 7 * y + 35 * z) * 11 - 452
const sequence = (i: number) => i * 20100001 - 1000000000
const registry = new ScientificReaderRegistry([fitsReader])

const modify = (array: Uint8Array, key: string, value: string, header = blockSize) => {
  const decoder = new TextDecoder()
  for (let start = header; start < header + blockSize * 2; start += 80) {
    if (decoder.decode(array.subarray(start, start + 8)).trim() !== key) continue
    array.set(new TextEncoder().encode(value.padEnd(80)), start)
    return
  }
  throw new Error(`Missing fixture keyword ${key}`)
}

describe('FITS tiled image HDUs', () => {
  it('renders, projects and integrates a region crossing four Rice tiles split into strips', async () => {
    const reader = new ScientificReaderRegistry([createFitsReader({ rowsPerBlock: 1 })])
    const doc = await reader.open({
      primary: { id: 'astro', name: 'star.fits.fz', source: new MemorySource(bytes) },
    })
    const image = await doc.openDataset('hdu-1')
    const region = { x: 2, y: 1, width: 5, height: 4 }
    const displayAxes = ['x', 'y'] as const
    const plane = { displayAxes, fixedIndices: [{ axisId: 'axis-3', index: 1 }] }
    const expected = Array.from({ length: 20 }, (_, i) =>
      cube(2 + (i % 5), 1 + Math.floor(i / 5), 1),
    )
    const display = await renderScientificPlane(image, {
      plane,
      ...region,
      range: { mode: 'dataset' },
    })
    expect(display.finiteSamples).toBe(20)
    expect(display.range).toEqual({ min: 32, max: 307 })
    const pixels: number[] = []
    for await (const row of display.pixels) {
      expect([row.x, row.y, row.width]).toEqual([2, 1 + pixels.length / 15, 5])
      pixels.push(...row.data)
    }
    expect(pixels).toEqual(
      expected.flatMap((value) => {
        const gray = Math.round((255 * (value - 32)) / 275)
        return [gray, gray, gray]
      }),
    )
    const selection = { displayAxes, fixedIndices: [] }
    const mean = projectScientificVolume(image, { ...selection, axis: 'axis-3', mode: 'mean' })
    const area = integrateSpectralRange(image, { spectralAxis: 'axis-3', from: 200, to: 206 })
    expect(await samples(mean.readPlane({ ...selection, ...region }), 5, 4, 2, 1)).toEqual(expected)
    expect(await samples(area.readPlane({ ...selection, ...region }), 5, 4, 2, 1)).toEqual(
      expected.map((value) => value * 6),
    )
  })

  it('opens only headers and reads just the intersecting tile, even for a slice inside a 3D tile', async () => {
    const source = new Ranges()
    const doc = await openFits(source, { rowsPerBlock: 1 })
    expect(doc.hdus).toHaveLength(11)
    expect(doc.hdus[1]).toMatchObject({
      bitpix: 16,
      dimensions: [7, 5, 3],
      tileDimensions: [4, 3, 2],
      compression: 'RICE_1',
      extensionType: 'BINTABLE',
      dataByteOffset: firstData,
      canOpenScientificRaster: true,
    })
    expect(doc.hdus[1]?.cards.find((card) => card.keyword === 'NAXIS1')?.value).toBe(8)
    const image = await doc.openImage(1)
    expect(image.channels[0]?.unit).toBe('adu')
    expect(source.reads).toHaveLength(11)
    expect(doc.sourceBytesRead).toBe(11 * blockSize)
    await expect(doc.openTable(1)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    const selected = image.readPlane({ z: 1, t: 0, x: 5, y: 3, width: 2, height: 2 })
    expect(await samples(selected, 2, 2, 5, 3)).toEqual([
      cube(5, 3, 1),
      cube(6, 3, 1),
      cube(5, 4, 1),
      cube(6, 4, 1),
    ])
    const view = new DataView(bytes.buffer)
    const descriptor = firstData + 3 * 8
    const heap = firstData + 8 * 8
    expect(source.reads.slice(11)).toEqual([
      [descriptor, 8],
      [heap + view.getInt32(descriptor + 4), view.getInt32(descriptor)],
    ])
    expect(image.sourceBytesRead - 11 * blockSize).toBe(8 + view.getInt32(descriptor))
    for (const z of [0, 1, 2]) {
      expect(await samples(image.readPlane({ t: 0, z }), 7, 5)).toEqual(
        Array.from({ length: 35 }, (_, i) => cube(i % 7, Math.floor(i / 7), z)),
      )
    }
  })

  it('retains native integer widths, pseudo-unsigned offsets, floating infinities and signed zero', async () => {
    const doc = await openFits(bytes)
    const f64 = [
      Number.NaN,
      Infinity,
      -Infinity,
      -0,
      0,
      1.0000000000000002,
      0.25,
      3.125,
      -10,
      Math.PI,
    ]
    const i64 = [-(1n << 63n), -1n, 0n, (1n << 63n) - 1n]
    const cases = [
      [2, 'uint8', [0, 1, 2, 0, 127, 127, 127, 255, 255, 10, 0, 3]],
      [3, 'uint16', [0, 32768, 65535]],
      [4, 'float64', f64],
      [5, 'float32', f64.map(Math.fround)],
      [7, 'int32', Array.from({ length: 120 }, (_, i) => sequence(i))],
      [8, 'int64', i64],
      [9, 'uint64', [0n, 1n, 1n << 63n, (1n << 64n) - 1n]],
      [10, 'int64', i64],
    ] as const
    for (const [id, type, expected] of cases) {
      const dataset = await doc.openImage(id)
      expect(dataset.sampleType).toBe(type)
      expect(await samples(dataset.readPlane(plane), dataset.sizeX, dataset.sizeY)).toEqual(
        expected,
      )
    }
  })

  it('enumerates logical images and reads arbitrary ranked slices and regions through the scientific reader', async () => {
    const doc = await registry.open({
      primary: { id: 'astro', name: 'star.fits.fz', source: new MemorySource(bytes) },
    })
    expect(doc.datasets.map(({ id }) => id)).toEqual(
      Array.from({ length: 10 }, (_, i) => `hdu-${i + 1}`),
    )
    const cube = await doc.openDataset('hdu-1')
    expect(cube.descriptor.axes[2]).toMatchObject({
      name: 'FREQ',
      length: 3,
      unit: 'Hz',
      coordinates: { type: 'linear', origin: 200, step: 3 },
    })
    expect(cube.descriptor.metadata?.['purejsimage:fits']).toMatchObject({
      compression: 'RICE_1',
      tileDimensions: [4, 3, 2],
    })
    const four = await doc.openDataset('hdu-6')
    expect(four.descriptor.axes.map((axis) => axis.length)).toEqual([5, 4, 3, 2])
    for (const z of [0, 1, 2])
      for (const t of [0, 1]) {
        const blocks = four.readPlane({
          displayAxes: ['x', 'y'],
          fixedIndices: [
            { axisId: 'axis-3', index: z },
            { axisId: 'axis-4', index: t },
          ],
          x: 2,
          y: 2,
          width: 3,
          height: 2,
        })
        expect(await samples(blocks, 3, 2, 2, 2)).toEqual(
          [12, 13, 14, 17, 18, 19].map((i) => sequence(i + z * 20 + t * 60)),
        )
      }
  })

  it('matches every Astropy sample after no dithering, both subtractive modes and gzip fallback', async () => {
    const expected = fixture('quantized-pixels.bin')
    const view = new DataView(expected.buffer, expected.byteOffset, expected.length)
    const doc = await openFits(quantized)
    let offset = 0
    for (let i = 1; i <= 3; i++) {
      const image = await doc.openImage(i)
      const reference = Array.from({ length: 25 * 13 }, () => {
        const v = i === 2 ? view.getFloat64(offset) : view.getFloat32(offset)
        offset += i === 2 ? 8 : 4
        return v
      })
      expect(await samples(image.readPlane(plane), 25, 13)).toEqual(reference)
      expect(
        await samples(image.readPlane({ ...plane, x: 4, y: 3, width: 2, height: 1 }), 2, 1, 4, 3),
      ).toEqual(reference.slice(79, 81))
    }
    expect(offset).toBe(expected.length)
  })

  it('supports Q descriptors, non-default heap gaps, BZERO/BSCALE and BLANK together', async () => {
    const changed = bytes.slice()
    const view = new DataView(changed.buffer)
    const heap = firstData + 8 * 8
    const newHeap = firstData + 16 * 8 + 32
    const oldSize = (await openFits(bytes)).hdus[1]?.dataByteLength ?? 0
    changed.copyWithin(newHeap, heap, firstData + oldSize)
    for (let i = 7; i >= 0; i--) {
      const count = view.getInt32(firstData + 8 * i)
      const offset = view.getInt32(firstData + 8 * i + 4)
      view.setBigInt64(firstData + 16 * i, BigInt(count))
      view.setBigInt64(firstData + 16 * i + 8, BigInt(offset))
    }
    modify(changed, 'NAXIS1', 'NAXIS1  = 16')
    modify(changed, 'TFORM1', "TFORM1  = '1QB(23)'")
    modify(changed, 'PCOUNT', `PCOUNT  = ${oldSize - 64 + 32}`)
    modify(changed, 'CTYPE3', 'THEAP   = 160')
    modify(changed, 'CUNIT3', 'BZERO   = 15')
    modify(changed, 'CRVAL3', 'BSCALE  = 0.5')
    modify(changed, 'CRPIX3', 'BLANK   = -452')
    const image = await (await openFits(changed)).openImage(1)
    expect(image.sampleType).toBe('float64')
    expect(await samples(image.readPlane({ ...plane, width: 3, height: 1 }), 3)).toEqual([
      NaN,
      15 - 441 / 2,
      15 - 430 / 2,
    ])
    view.setBigInt64(firstData + 8, 1n << 60n)
    await expect(samples(image.readPlane(plane), 7, 5)).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
  })

  it('uses default row tiles, default 32-bit Rice words and a legacy raw fallback', async () => {
    const changed = bytes.slice(0, firstData + blockSize)
    for (const [key, value] of Object.entries({
      NAXIS1: 16,
      NAXIS2: 2,
      PCOUNT: 20,
      TFIELDS: 2,
      ZNAXIS1: 6,
      ZNAXIS2: 2,
      ZNAXIS3: 1,
      ZCMPTYPE: "'RICE_ONE'",
    }))
      modify(changed, key, `${key.padEnd(8)}= ${value}`)
    for (const key of ['ZTILE1', 'ZTILE2', 'ZTILE3', 'ZNAME1', 'ZNAME2', 'ZVAL1', 'ZVAL2'])
      modify(changed, key, '')
    modify(changed, 'CTYPE3', "TTYPE2  = 'UNCOMPRESSED_DATA'")
    modify(changed, 'CUNIT3', "TFORM2  = 'PI(6)'")
    changed.fill(0, firstData)
    const view = new DataView(changed.buffer)
    view.setInt32(firstData, 8)
    view.setInt32(firstData + 24, 6)
    view.setInt32(firstData + 28, 8)
    // Astropy Rice1 vector of six int32 samples, plus one row of raw int16.
    changed.set([0, 0, 0, 2, 0x14, 0x9c, 0x10, 0x20], firstData + 32)
    for (let i = 0; i < 6; i++) view.setInt16(firstData + 40 + 2 * i, i - 5)
    const image = await (await openFits(changed)).openImage(1)
    expect(await samples(image.readPlane(plane), 6, 2)).toEqual([
      2, 3, 1, 1, 5, 10, -5, -4, -3, -2, -1, 0,
    ])
    view.setInt32(firstData + 8, 6)
    await expect(samples(image.readPlane(plane), 6, 2)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
  })

  it('recognizes gzip only after bounded decompression of a SIMPLE card and checks the expansion limit', async () => {
    const doc = await openFits(gzip)
    const image = await doc.openImage(3)
    expect(await samples(image.readPlane(plane), 3)).toEqual([0, 32768, 65535])
    expect(doc.sourceBytesRead).toBe(gzip.length)
    const primary = { id: 'wrapped', source: new MemorySource(gzip) }
    const detected = await registry.detect({ primary })
    expect(detected.stats.reads).toBe(2)
    expect(detected.stats.bytes).toBeLessThanOrEqual(80 + 4096)
    // A large member cannot be fully inflated during detection.
    const large = new MemorySource(gzipSync(bytes, { level: 0 }))
    const partial = await registry.detect({ primary: { id: 'large', source: large } })
    expect(partial.stats.bytes).toBe(80 + 4096)
    expect((await registry.open({ primary })).datasets).toHaveLength(10)
    await expect(openFits(gzip, { maxDecodedBytes: bytes.length - 1 })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
    await expect(
      registry.detect({
        primary: {
          ...primary,
          name: 'bad.fits.gz',
          source: new MemorySource(gzipSync(new Uint8Array(2880))),
        },
      }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_FORMAT' })
  })

  it('rejects malformed descriptors, bad grids and unsafe claims before following a heap range', async () => {
    for (const [key, card] of [
      ['ZTILE1', 'ZTILE1  = 0'],
      ['ZNAXIS3', 'ZNAXIS3 = 5'],
      ['NAXIS1', 'NAXIS1  = 7'],
      ['BUNIT', 'THEAP   = 12'],
      ['TFORM1', "TFORM1  = '1PI(23)'"],
    ] as const) {
      const changed = bytes.slice()
      modify(changed, key, card)
      await expect(openFits(changed)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
    for (const [field, value] of [
      [0, -1],
      [0, 0],
      [0, 24],
      [4, -1],
      [4, 1000000],
    ] as const) {
      const changed = bytes.slice()
      new DataView(changed.buffer).setInt32(firstData + field, value)
      const doc = await openFits(changed)
      const image = await doc.openImage(1)
      await expect(samples(image.readPlane(plane), 7, 5)).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      })
      expect(doc.sourceBytesRead).toBe(11 * blockSize + 8)
    }
    const limited = await openFits(bytes, { maxDecodedBytes: 40 })
    const image = await limited.openImage(4)
    await expect(
      samples(image.readPlane({ ...plane, width: 1, height: 1 }), 1),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    expect(limited.sourceBytesRead).toBe(11 * blockSize)
  })

  it('keeps other HDUs accessible and refuses unsupported compression and quantization', async () => {
    const changed = bytes.slice()
    modify(changed, 'ZCMPTYPE', "ZCMPTYPE= 'HCOMPRESS_1'")
    const doc = await openFits(changed)
    expect(doc.hdus[1]?.canOpenScientificRaster).toBe(false)
    await expect(doc.openImage(1)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    expect(await samples((await doc.openImage(3)).readPlane(plane), 3)).toEqual([0, 32768, 65535])
    const bad = quantized.slice()
    modify(bad, 'EXTNAME', "ZQUANTIZ= 'UNKNOWN'")
    await expect((await openFits(bad)).openImage(1)).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
  })

  it('stops reading on abort or early iterator return', async () => {
    const doc = await openFits(bytes, { rowsPerBlock: 1 })
    const controller = new AbortController()
    const image = await doc.openImage(1)
    const stream = image.readPlane({ ...plane, signal: controller.signal })[Symbol.asyncIterator]()
    expect((await stream.next()).value).toMatchObject({ x: 0, y: 0, width: 4, height: 1 })
    const before = doc.sourceBytesRead
    controller.abort()
    await expect(stream.next()).rejects.toMatchObject({ name: 'AbortError' })
    expect(doc.sourceBytesRead).toBe(before)
    await expect(openFits(bytes, { signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    })
    const iterator = image.readPlane(plane)[Symbol.asyncIterator]()
    await iterator.next()
    const after = doc.sourceBytesRead
    await iterator.return?.()
    expect(doc.sourceBytesRead).toBe(after)
  })
})

it('enforces the registry limit on the inflated file before reading images', async () => {
  const primary = { id: 'bounded', name: 'tile.fits.gz', source: new MemorySource(gzip) }
  const reader = createFitsReader({ maxDecodedBytes: bytes.length - 1 })
  await expect(new ScientificReaderRegistry([reader]).open({ primary })).rejects.toMatchObject({
    code: 'LIMIT_EXCEEDED',
  })
})

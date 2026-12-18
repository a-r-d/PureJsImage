import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { decodeJpeg2000NativeGrayFrame } from '../src/codecs/jpeg2000-native.ts'
import { createTiffCodec, openTiffDocument, tiffCodec } from '../src/codecs/tiff.ts'
import { readTiffMetadata } from '../src/codecs/tiff-read.ts'
import { createGeoTiffReader } from '../src/geo/readers/geotiff.ts'
import { openJpegXlSequence } from '../src/jpegxl.ts'
import { resolveLimits } from '../src/limits.ts'
import { MemorySource } from '../src/source.ts'
import { checkCompressedMap, compressedMaps } from './helpers/geo-compression.ts'

const fixture = (id: string) =>
  Uint8Array.from(readFileSync(new URL(`./fixtures/geo-compression/${id}.tif`, import.meta.url)))

it.each(compressedMaps)('reads %s native windows and skips unrelated segments', async (id) => {
  const bytes = fixture(id)
  const reads: number[] = []
  const byte = id.endsWith('-8')
  const first = id.includes('-') ? 368 : id === 'lerc_zstd' ? 554 : 400
  const source = {
    size: bytes.length,
    async read(p: number, n: number) {
      if (p + n > first) reads.push(p)
      return bytes.subarray(p, p + n)
    },
  }
  const doc = await openTiffDocument(source, { openJpegXlSequence })
  const raster = await doc.getDirectory(0)?.createRasterDecoder()
  if (!raster) throw Error('Missing compressed raster')
  expect(reads).toEqual([])
  let count = 0
  for await (const b of raster.decode({ x: 30, y: 14, width: 5, height: 7 })) {
    count += b.width * b.height
    b.release?.()
  }
  expect(count).toBe(35)
  // Adjacent tiles on each of the two rows coalesce into one read.
  expect(reads).toHaveLength(2)
  expect(Math.min(...reads)).toBeGreaterThan(first)
  await expect(checkCompressedMap(new MemorySource(bytes), byte)).resolves.toBe(35)
  await expect(
    checkCompressedMap(new MemorySource(bytes), byte, { x: 0, y: 0, width: 35, height: 21 }),
  ).resolves.toBe(735)
  const decoder = await doc.getDirectory(0)?.createImageDecoder()
  if (!decoder) throw Error('No TIFF display decoder')
  const pixel: number[] = []
  for await (const b of decoder.decode({ x: 1, y: 1, width: 1, height: 1 })) {
    pixel.push(...b.data)
    b.release?.()
  }
  expect(pixel).toEqual(byte ? [36] : [6, 36])
})

async function read(bytes: Uint8Array, xl = true, maxDecodedBytes = 1024 * 1024 * 16) {
  const doc = await openTiffDocument(new MemorySource(bytes), {
    maxDecodedBytes,
    ...(xl ? { openJpegXlSequence } : {}),
  })
  const directory = doc.getDirectory(0)
  if (!directory) throw Error('Missing directory')
  const decoder = await directory.createRasterDecoder()
  for await (const b of decoder.decode({ x: 0, y: 0, width: 1, height: 1 })) b.release?.()
}
const irreversibleError = {
  code: 'UNSUPPORTED_OPERATION',
  message: 'TIFF JPEG 2000 requires complete reversible coding',
}
it('rejects irreversible JPEG 2000 instead of returning rounded native samples', async () => {
  await expect(read(fixture('irreversible'))).rejects.toMatchObject(irreversibleError)
})
it('rejects irreversible JPEG 2000 from the header before reading tile packets', async () => {
  const b = fixture('irreversible')
  // The first tile codestream starts at 400. Its 9-7 COD and SOT header are intact; the packet
  // data after SOD (codestream 125 through the tile end at 321) is replaced with garbage.
  b.fill(0xff, 400 + 125, 400 + 321)
  const codestream = b.subarray(400, 400 + 323)
  const packetError = (() => {
    try {
      decodeJpeg2000NativeGrayFrame(codestream)
    } catch (error: unknown) {
      return error
    }
    return undefined
  })()
  expect(packetError).toMatchObject({ name: 'ImageError' })
  expect(packetError).not.toMatchObject({ message: irreversibleError.message })
  expect(() =>
    decodeJpeg2000NativeGrayFrame(codestream, { requireBitPreserving: irreversibleError.message }),
  ).toThrow(irreversibleError.message)
  await expect(read(b)).rejects.toMatchObject(irreversibleError)
})
const jpegXlError = {
  code: 'UNSUPPORTED_OPERATION',
  message: 'TIFF JPEG XL requires openJpegXlSequence from purejsimage/jpegxl',
}
it('requires explicit JPEG XL composition', async () => {
  await expect(read(fixture('jpegxl'), false)).rejects.toMatchObject(jpegXlError)
})
it('rejects JPEG XL TIFFs at open without openJpegXlSequence', async () => {
  const bytes = fixture('jpegxl')
  const segmentReads: number[] = []
  const source = {
    size: bytes.length,
    async read(p: number, n: number) {
      if (p + n > 400) segmentReads.push(p)
      return bytes.subarray(p, p + n)
    },
  }
  const limits = resolveLimits({})
  await expect(tiffCodec.metadata(source, limits, {})).rejects.toMatchObject(jpegXlError)
  await expect(
    tiffCodec.preservedMetadata?.(source, limits, { exif: false, icc: true }),
  ).rejects.toMatchObject(jpegXlError)
  await expect(tiffCodec.createDecoder?.(source, limits, {})).rejects.toMatchObject(jpegXlError)
  const directory = (await openTiffDocument(source)).getDirectory(0)
  await expect(directory?.createRasterDecoder()).rejects.toMatchObject(jpegXlError)
  await expect(directory?.createImageDecoder()).rejects.toMatchObject(jpegXlError)
  expect(segmentReads).toEqual([])
  await expect(
    createGeoTiffReader().open({ primary: { id: 'map', source: new MemorySource(bytes) } }),
  ).rejects.toMatchObject(jpegXlError)
})
it('opens and decodes JPEG XL TIFFs when openJpegXlSequence is configured', async () => {
  const bytes = fixture('jpegxl')
  const limits = resolveLimits({})
  await expect(
    readTiffMetadata(new MemorySource(bytes), limits, {}, openJpegXlSequence),
  ).resolves.toMatchObject({ format: 'tiff', width: 35, height: 21 })
  const codec = createTiffCodec({ openJpegXlSequence })
  await expect(codec.metadata(new MemorySource(bytes), limits, {})).resolves.toMatchObject({
    format: 'tiff',
    width: 35,
    height: 21,
  })
  await expect(
    codec.preservedMetadata?.(new MemorySource(bytes), limits, { exif: false, icc: true }),
  ).resolves.toBeDefined()
  const decoder = await codec.createDecoder?.(new MemorySource(bytes), limits, {})
  if (!decoder) throw Error('No TIFF decoder')
  const pixel: number[] = []
  for await (const b of decoder.decode({ x: 1, y: 1, width: 1, height: 1 })) {
    pixel.push(...b.data)
    b.release?.()
  }
  expect(pixel).toEqual([6, 36])
})
it.each(['jpegxl', 'jpeg2000', 'lerc_zstd', 'zstd'])(
  'rejects broken %s frames and bounds allocations',
  async (id) => {
    const b = fixture(id)
    await expect(read(b, true, 256)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    b.fill(0, id === 'lerc_zstd' ? 554 : 400, id === 'lerc_zstd' ? 570 : 416)
    await expect(read(b)).rejects.toMatchObject({ name: 'ImageError' })
  },
)
it.each(['jpegxl', 'jpeg2000'])('rejects %s sample and photometric mismatches', async (id) => {
  const b = fixture(id)
  const view = new DataView(b.buffer)
  const set = (tag: number, n: number) => {
    for (let i = 10; i < 10 + 12 * view.getUint16(8, true); i += 12)
      if (view.getUint16(i, true) === tag) {
        view.setUint16(i + 8, n, true)
        return
      }
    throw Error('Tag missing')
  }
  set(258, 8)
  await expect(read(b)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  set(262, 2)
  await expect(read(b)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
})

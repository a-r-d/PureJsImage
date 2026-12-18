import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { openTiffDocument } from '../src/codecs/tiff.ts'
import { openJpegXlSequence } from '../src/jpegxl.ts'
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
it('rejects irreversible JPEG 2000 instead of returning rounded native samples', async () => {
  await expect(read(fixture('irreversible'))).rejects.toMatchObject({
    code: 'UNSUPPORTED_OPERATION',
  })
})
it('requires explicit JPEG XL composition', async () => {
  await expect(read(fixture('jpegxl'), false)).rejects.toMatchObject({
    code: 'UNSUPPORTED_OPERATION',
  })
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

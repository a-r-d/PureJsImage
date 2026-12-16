import sharp from 'sharp'
import { expect, it } from 'vitest'
import { avifCodec } from '../src/codec-entries/avif.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { MemorySource } from '../src/source.ts'
import { HostileSource } from './hostile-source.ts'
import { Image } from './image-library.ts'

const width = 137
const height = 75
const pixels = Uint8Array.from({ length: width * height * 4 }, (_, i) => (i * 17 + (i >>> 6)) % 251)
const encode = () =>
  Image.fromRaw(pixels, { width, height, format: 'rgba8' })
    .avif({ tileSize: 64, lossless: 'rgb' })
    .toBuffer()

it('reads just the requested grid cells and their alpha, including during a second crop', async () => {
  const bytes = await encode()
  const original = new HostileSource(bytes)
  // Each of the first six mdat boxes holds one color and one alpha item.
  const ranges = []
  for (let offset = 0; offset < bytes.length; ) {
    const end = offset + bytes.readUInt32BE(offset)
    if (bytes.toString('ascii', offset + 4, offset + 8) === 'mdat')
      ranges.push({ start: offset + 8, end })
    offset = end
  }
  const cells = ranges.slice(0, 6)
  const reads: number[] = []
  const decoder = await avifCodec.createDecoder?.(
    {
      size: bytes.length,
      async read(offset, length) {
        const cell = cells.findIndex(({ start, end }) => offset < end && offset + length > start)
        if (cell >= 0) reads.push(cell)
        return original.read(offset, length)
      },
    },
    defaultImageLimits,
  )
  if (!decoder) throw new Error('Missing AVIF decoder')
  expect(reads).toEqual([])
  for (const [x, y, expected] of [
    [130, 66, [5, 5]],
    [60, 62, [0, 0, 1, 1, 3, 3, 4, 4]],
  ] as const) {
    const area = { x, y, width: 7, height: 9 }
    const oracle = await sharp(bytes)
      .extract({ left: x, top: y, width: area.width, height: area.height })
      .raw()
      .toBuffer()
    const data = Buffer.alloc(oracle.length)
    reads.length = 0
    for await (const block of decoder.decode(area)) {
      data.set(block.data, block.y * block.stride)
      if (y === 62 && block.y === 0) expect(reads.toSorted()).toEqual([0, 0, 1, 1])
    }
    expect(reads.toSorted()).toEqual(expected)
    expect(data).toEqual(oracle)
  }
  reads.length = 0
  await expect(
    decoder.decode({ signal: AbortSignal.abort() })[Symbol.asyncIterator]().next(),
  ).rejects.toMatchObject({ name: 'AbortError' })
  expect(reads).toEqual([])
})

it('checks the extents of unrequested AVIF cells before decoding a grid', async () => {
  const bytes = await encode()
  // iloc v0, four bytes of flags, four bytes of header, one 14-byte entry per item.
  const lastAlpha = bytes.indexOf('iloc') + 12 + 13 * 14
  expect(bytes.readUInt16BE(lastAlpha)).toBe(14)
  bytes.writeUInt32BE(bytes.length, lastAlpha + 6)
  await expect(
    avifCodec.createDecoder?.(new MemorySource(bytes), defaultImageLimits),
  ).rejects.toThrow(/extent exceeds/)
})

it('only reads the chroma neighbors of a boundary crop, without their alpha items', async () => {
  const bytes = await Image.fromRaw(new Uint8Array(130 * 130 * 4).fill(93), {
    width: 130,
    height: 130,
    format: 'rgba8',
  })
    .avif({ tileSize: 64, quality: 80, chromaSubsampling: '420' })
    .toBuffer()
  const ranges = []
  for (let offset = 0; offset < bytes.length; ) {
    const end = offset + bytes.readUInt32BE(offset)
    if (bytes.toString('ascii', offset + 4, offset + 8) === 'mdat')
      ranges.push({ start: offset + 8, end })
    offset = end
  }
  const cells = ranges.slice(0, 9)
  const reads: number[] = []
  const decoder = await avifCodec.createDecoder?.(
    {
      size: bytes.length,
      async read(offset, length) {
        const index = cells.findIndex(({ start, end }) => offset < end && offset + length > start)
        if (index >= 0) reads.push(index)
        return bytes.subarray(offset, offset + length)
      },
    },
    defaultImageLimits,
  )
  if (!decoder) throw new Error('Missing AVIF decoder')
  for (const [at, expected] of [
    [63, [0, 0, 1, 3, 4]],
    [64, [0, 1, 3, 4, 4]],
    [65, [4, 4]],
    [129, [8, 8]],
  ] as const) {
    reads.length = 0
    const output = []
    for await (const block of decoder.decode({ x: at, y: at, width: 1, height: 1 }))
      output.push(block.data[3])
    expect(output).toEqual([93])
    expect(reads.toSorted()).toEqual(expected)
  }
})

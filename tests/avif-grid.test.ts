import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { avifCorpusDirectory } from '../benchmark/avif/corpus.ts'
import { createWasmAvifAccelerator } from '../src/accelerator-entries/wasm-avif-node.ts'
import { avifCodec } from '../src/codec-entries/avif.ts'
import { av1ToRgbaRegion, decodeRestrictedAv1Intra } from '../src/codecs/av1-intra.ts'
import { inspectAvifBitstreams } from '../src/codecs/avif.ts'
import { createGridStrips, parseCodedImageFrame } from '../src/codecs/avif-decode.ts'
import { explainImage } from '../src/explain.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { MemorySource } from '../src/source.ts'
import { createTestImageLibrary } from './image-library.ts'

const accelerated = createWasmAvifAccelerator({ minimumPixels: 1 }).accelerate(avifCodec)

// Hashes from cropping the full decoded RGBA image before enabling grid region decode.
const cases = [
  {
    file: 'sofa_grid1x5_420.avif',
    region: { x: 81, y: 655, width: 192, height: 96 },
    hash: '3b16d4f8373d59b796883602e24b9a38debc0772631967b886daf6e3bd2282ca',
  },
  {
    // The deterministic source in prepare-mirror-fixtures.ts starts at (23, 29)
    // after adding the clean aperture origin. This crop crosses both tile seams.
    file: 'libavif-imir-clap-irot-grid-alpha-160x160.avif',
    region: { x: 7, y: 5, width: 101, height: 85 },
    hash: '3941caacb2c41a5a891488a0279f236c391f04b769bd51693fcd1f352c4275df',
  },
  {
    // Gain-map resampling must keep the coordinates of the full image.
    file: 'libavif_color_grid_gainmap_different_grid.avif',
    region: { x: 229, y: 381, width: 113, height: 87 },
    hash: 'e8f95b635509407679cd1bff1eaa4d144d00e1c8fb16b12d1cea3bea3387f2cc',
  },
]

it.each(cases)(
  'pushes a crop into the AVIF grid decoder for $file',
  async ({ file, region, hash }) => {
    const input = await readFile(join(avifCorpusDirectory, file))
    for (const codec of [avifCodec, accelerated]) {
      const library = createTestImageLibrary([codec])
      const cropped = (await library.open(input)).crop(region)
      expect(await explainImage(cropped.avif())).toMatchObject({
        decoderRegion: region,
        pushedOperations: ['crop'],
        fullFrameFallbackReasons: [],
      })
      const { data, width, height } = await cropped.toRaw()
      expect([width, height]).toEqual([region.width, region.height])
      expect(createHash('sha256').update(data).digest('hex')).toBe(hash)
    }
  },
)

// Both fixtures use version-0 iloc with one four-byte offset and length per
// item. Move all the mdat offsets forward by the size of the extra iref child.
const withPrem = async (file: string, color: number, alpha: number) => {
  const bytes = await readFile(join(avifCorpusDirectory, file))
  const prem = Buffer.from([0, 0, 0, 14, ...Buffer.from('prem'), 0, color, 0, 1, 0, alpha])
  const meta = bytes.indexOf('meta') - 4
  const iref = bytes.indexOf('iref') - 4
  const iloc = bytes.indexOf('iloc') - 4
  const end = iref + bytes.readUInt32BE(iref)
  for (const box of [meta, iref]) bytes.writeUInt32BE(bytes.readUInt32BE(box) + prem.length, box)
  for (let offset = iloc + 22; offset < iloc + bytes.readUInt32BE(iloc); offset += 14) {
    bytes.writeUInt32BE(bytes.readUInt32BE(offset) + prem.length, offset)
  }
  return Buffer.concat([bytes.subarray(0, end), prem, bytes.subarray(end)])
}

const pairedGrid = 'libavif-imir-clap-irot-grid-alpha-160x160.avif'
const cellAlpha = 'libavif-color-grid-alpha-items-80x80.avif'

it('normalizes premultiplied alpha once across a grid seam', async () => {
  const bytes = await withPrem(pairedGrid, 1, 6)
  // Source (79, 85) to (81, 86) from prepare-mirror-fixtures.ts, converted
  // to straight RGB by rounding each channel times 255 divided by alpha.
  const expected = new Uint8Array([
    2, 55, 202, 230, 16, 59, 38, 237, 29, 63, 29, 244, 5, 65, 187, 239, 19, 68, 44, 246, 31, 72, 49,
    253,
  ])
  for (const codec of [avifCodec, accelerated]) {
    const image = await createTestImageLibrary([codec]).open(bytes)
    const result = await image.crop({ x: 63, y: 61, width: 3, height: 2 }).toRaw()
    expect(result.data).toEqual(expected)
  }
})

it.each([
  [pairedGrid, 1, 7, 'INVALID_INPUT'], // Grid linked to a cell instead of its auxiliary grid.
  [cellAlpha, 2, 6, 'INVALID_INPUT'], // Alpha belongs to a different cell.
  [cellAlpha, 2, 5, 'UNSUPPORTED_OPERATION'], // Only one cell is premultiplied.
] as const)(
  'rejects an inconsistent prem reference in %s from %i to %i',
  async (file, from, to, code) => {
    const image = await createTestImageLibrary([avifCodec]).open(await withPrem(file, from, to))
    await expect(image.toRaw()).rejects.toMatchObject({ code })
  },
)

it.each([8, 10, 12] as const)(
  'interpolates %i-bit chroma across four cells and clamps the padded canvas',
  async (bitDepth) => {
    const width = 130
    const height = 78
    const pixels = Uint16Array.from(
      { length: width * height * 4 },
      (_, i) => (i * 981 + 41 * (i >> 6)) & 65535,
    )
    const images = createTestImageLibrary([avifCodec])
    const input = await images
      .fromRaw(pixels, { width, height, format: 'rgba16' })
      .avif({ tileSize: 64, quality: 84, chromaSubsampling: '420', bitDepth })
      .toUint8Array()
    const image = await images.open(input, { colorOutput: 'preserve' })
    const { data } = await image.toRaw()
    if (bitDepth === 8) {
      // Native RGBA8 from jSquash AVIF 2.1.1.
      expect(createHash('sha256').update(data).digest('hex')).toBe(
        'ddfb974a189c861c6087f14a9829e89a3ee711604b68838872b0b196006fea02',
      )
    } else {
      const { default: decode, init } = await import('@jsquash/avif/decode.js')
      await init(
        await WebAssembly.compile(
          await readFile('node_modules/@jsquash/avif/codec/dec/avif_dec.wasm'),
        ),
      )
      const oracle = await decode(Uint8Array.from(input).buffer, { bitDepth })
      if (!oracle) throw new Error('Missing AVIF reference pixels')
      const max = (1 << bitDepth) - 1
      let color = 0,
        alpha = 0
      for (let i = 0; i < pixels.length; i++) {
        const error = Math.abs(Math.round((Number(data[i]) * max) / 65535) - Number(oracle.data[i]))
        if (i % 4 === 3) alpha = Math.max(alpha, error)
        else color = Math.max(color, error)
      }
      expect(color).toBeLessThanOrEqual(1)
      expect(alpha).toBe(0)
    }
    const wasm = await createTestImageLibrary([accelerated]).open(input, {
      colorOutput: 'preserve',
    })
    for (const crop of [
      { x: 63, y: 63, width: 1, height: 1 },
      { x: 64, y: 64, width: 1, height: 1 },
      { x: 61, y: 31, width: 69, height: 47 },
    ]) {
      const expected = data.slice(0, crop.width * crop.height * 4)
      for (let row = 0; row < crop.height; row++) {
        const start = ((crop.y + row) * width + crop.x) * 4
        expected.set(data.subarray(start, start + crop.width * 4), row * crop.width * 4)
      }
      for (const source of [image, wasm])
        expect((await source.crop(crop).toRaw()).data).toEqual(expected)
    }
  },
  30000,
)

it('matches a single 4:2:2 frame split at a horizontal chroma boundary', async () => {
  const source = new MemorySource(
    await readFile(join(avifCorpusDirectory, 'fox.profile2.8bpc.yuv422.avif')),
  )
  const { codedImages, nclx } = await inspectAvifBitstreams(source)
  const coded = codedImages[0]
  if (!coded) throw new Error('Missing 4:2:2 reference frame')
  const { sequence } = coded
  const frame = decodeRestrictedAv1Intra(sequence, parseCodedImageFrame(coded, defaultImageLimits))
  const crop = { x: 61, y: 5, width: 5, height: 11 }
  const grid = { columns: 2, rows: 1, width: 66, height: 64 }
  const strips = createGridStrips(grid, 64, 64, crop, sequence.chromaSubsampling, nclx, false)
  if (!strips) throw new Error('Missing 4:2:2 strips')
  const expected = av1ToRgbaRegion(sequence, { ...frame, width: 66, chromaWidth: 33 }, crop, nclx)
  for (const column of [0, 1]) {
    const cell = {
      ...frame,
      width: 64,
      height: 64,
      chromaWidth: 32,
      chromaHeight: 64,
      y: frame.y.subarray(column * 64),
      u: frame.u.subarray(column * 32),
      v: frame.v.subarray(column * 32),
    }
    const area = column === 0 ? { ...crop, x: 60, width: 4 } : { ...crop, x: 0, width: 2 }
    strips.add(column, 0, cell, area, sequence)
  }
  expect([...strips.finish()].map((block) => block.data)).toEqual([expected])
})

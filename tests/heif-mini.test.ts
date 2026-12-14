import { describe, expect, it } from 'vitest'
import { main10PqFixture } from '../benchmark/heif/compatibility/generated-fixtures.ts'
import { experimentalHeicCodec } from '../src/codec-entries/experimental/heic.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import { box, heifSequence } from './fixtures/heif-sequence.ts'
import { createTestImageLibrary } from './image-library.ts'

const Image = createTestImageLibrary([experimentalHeicCodec, pngCodec])

// Repackage the x265 white IDR or the Main 10/PQ fixture, retaining their
// original hvcC and length-prefixed slice bytes. Only the mini header varies.
const mini = (header: string, brand = 'heic') => {
  const pq = brand === 'heix'
  const source = pq ? Buffer.from(main10PqFixture()) : heifSequence()
  const configuration = source.indexOf('hvcC')
  const media = source.indexOf('mdat')
  const payload = box(
    'mini',
    Buffer.from(header, 'hex'),
    source.subarray(configuration + 4, configuration - 4 + source.readUInt32BE(configuration - 4)),
    source.subarray(media + 4 + (pq ? 0 : 16), media - 4 + source.readUInt32BE(media - 4)),
  )
  return Buffer.concat([box('ftyp', 'mif3', brand), payload])
}

describe('HEIF minimized image boxes', () => {
  it.each([
    ['compact', '00081f3e206b001e'],
    ['15-bit dimensions', '0008801f003e206b001e'],
    ['early compact syntax', '00089f3e106b001e'],
  ])('decodes the white IDR with %s', async (_label, header) => {
    const image = await Image.open(mini(header))
    expect(await image.metadata()).toMatchObject({
      format: 'heif',
      width: 32,
      height: 32,
      bitDepth: 8,
      hasAlpha: false,
      frames: 1,
      colorProfile: {
        kind: 'nclx',
        primaries: 1,
        transferCharacteristics: 13,
        matrixCoefficients: 6,
        fullRange: false,
      },
    })
    // libheif 1.23.2 renders both current layouts as solid opaque white.
    const raw = await image.toRaw({ format: 'rgba8' })
    expect(raw.data).toEqual(new Uint8Array(32 * 32 * 4).fill(255))
  })

  it('applies explicit CICP range and reports the compact orientation', async () => {
    // orientation 6, explicit hvc1/hvcC and full-range 1/13/6. libheif
    // gives RGB 235 because the mini range takes precedence over the VUI.
    const image = await Image.open(mini('2a0d801f003e0043419a1d98cc5a1d98d0e06b001e'))
    expect((await image.metadata()).orientation).toBe(6)
    const raw = await image.toRaw({ format: 'rgba8' })
    expect(raw.data.every((value, i) => value === (i % 4 === 3 ? 255 : 235))).toBe(true)
  })

  it('renders Main 10/PQ with a 28-bit data size exactly like the original item', async () => {
    const image = await Image.open(mini('02081f3e4848804e0e00000336', 'heix'))
    expect(await image.metadata()).toMatchObject({
      bitDepth: 10,
      colorProfile: {
        kind: 'nclx',
        primaries: 9,
        transferCharacteristics: 16,
        matrixCoefficients: 9,
      },
    })
    const original = await Image.open(main10PqFixture())
    expect(await image.png().toBuffer()).toEqual(await original.png().toBuffer())
  })

  it.each([
    ['oversized media', '00081f3e206b0020'],
    ['unclaimed media', '00081f3e206b001c'],
    ['invalid alignment', '00081f3e206b001f'],
    ['dimensions disagree with SPS', '00081e3e206b001e'],
  ])('rejects %s', async (_label, header) => {
    const image = await Image.open(mini(header))
    await expect(image.metadata()).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('rejects truncated headers and ambiguous image locations', async () => {
    const valid = mini('00081f3e206b001e')
    const truncated = Buffer.concat([
      box('ftyp', 'mif3', 'heic'),
      box('mini', Buffer.from('0008800000000000', 'hex')),
    ])
    for (const bytes of [
      truncated,
      Buffer.concat([valid, box('mini')]),
      Buffer.concat([valid, box('meta', 0)]),
    ]) {
      const image = await Image.open(bytes)
      await expect(image.metadata()).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
  })

  it('rejects embedded alpha and metadata chunks instead of misreading their offsets', async () => {
    for (const flags of [4, 1]) {
      const input = mini('00081f3e206b001e')
      input[24] = flags
      const image = await Image.open(input)
      await expect(image.metadata()).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    }
  })

  it('honors image limits before decoding', async () => {
    const image = await Image.open(mini('00081f3e206b001e'), { limits: { maxWidth: 31 } })
    await expect(image.toRaw()).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })
})

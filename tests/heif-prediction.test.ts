import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { experimentalHeicCodec } from '../src/codec-entries/experimental/heic.ts'
import { box, movingBlockSamples } from './fixtures/heif-sequence.ts'
import { createTestImageLibrary } from './image-library.ts'

const Image = createTestImageLibrary([experimentalHeicCodec])

const faults = [
  'missing link',
  'dangling link',
  'self link',
  'cycle',
  'wrong dimensions',
  'truncated rref',
] as const

// Package the x265 samples as two still items. Only item 2 is the primary
// picture. Its essential rref property names the pred link to item 1.
const predictedStill = (fault?: (typeof faults)[number]): Buffer => {
  const { configuration, block, shifted } = movingBlockSamples
  const ftyp = box('ftyp', 'mif2', 0, 'mif2mif1')
  const etyp = box('etyp', box('tyco', 'predheic'))
  const offset = ftyp.length + etyp.length + 8
  const first = fault === 'cycle' ? shifted : block
  const reference = fault === 'dangling link' ? 3 : fault === 'self link' ? 2 : 1
  const count = Buffer.from([0, 1])
  const meta = box(
    'meta',
    0,
    box('hdlr', 0, 0, 'pict', 0, 0, 0, 'Still\0'),
    box('pitm', 0, Buffer.from([0, 2])),
    box(
      'iloc',
      0,
      0x44000002,
      1 << 16,
      count,
      offset,
      first.length,
      2 << 16,
      count,
      offset + first.length,
      shifted.length,
    ),
    box(
      'iinf',
      0,
      Buffer.from([0, 2]),
      box('infe', 2 << 24, 1 << 16, 'hvc1', 'Reference\0'),
      box('infe', 2 << 24, 2 << 16, 'hvc1', 'Primary\0'),
    ),
    box(
      'iref',
      0,
      ...(fault === 'missing link' ? [] : [box('pred', Buffer.from([0, 2, 0, 1, 0, reference]))]),
      ...(fault === 'cycle' ? [box('pred', Buffer.from([0, 1, 0, 1, 0, 2]))] : []),
    ),
    box(
      'iprp',
      box(
        'ipco',
        box('hvcC', configuration),
        box('ispe', 0, 32, 32),
        box('rref', 0, fault === 'truncated rref' ? 2 : 1, 'pred'),
        box('ispe', 0, fault === 'wrong dimensions' ? 16 : 32, 32),
      ),
      box(
        'ipma',
        0,
        2,
        Buffer.from(fault === 'cycle' ? [0, 1, 3, 0x81, 4, 0x83] : [0, 1, 2, 0x81, 4]),
        Buffer.from([0, 2, 3, 0x81, 2, 0x83]),
      ),
    ),
  )
  return Buffer.concat([ftyp, etyp, box('mdat', first, shifted), meta])
}

describe('HEIC predicted still images', () => {
  it('renders the predicted primary as a single still image', async () => {
    const image = await Image.open(predictedStill())
    expect(await image.metadata()).toMatchObject({
      format: 'heif',
      width: 32,
      height: 32,
      frames: 1,
    })
    const { data } = await image.toRaw({ format: 'rgba8' })
    // FFmpeg 7.1.5 decoded the second frame of the original x265 MP4 as RGBA.
    expect(createHash('sha256').update(data).digest('hex')).toBe(
      '1696278480a1a82561d8e63b537cbadedea2531682341336e4e07dfa80683200',
    )
  })

  it.each(faults)('rejects malformed prediction metadata (%s)', async (fault) => {
    const image = await Image.open(predictedStill(fault))
    await expect(image.toRaw()).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })
})

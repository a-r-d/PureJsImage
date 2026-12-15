// 32x32 YUV420p pictures with Y=16,235 and neutral chroma, encoded at 10 fps
// by FFmpeg 7.1.5 with libx265, bframes=0:scenecut=0:keyint=20:info=0:open-gop=0.
// The independent variant forces an IDR on both frames. The P variants use
// a single preceding reference. Repack the samples with unequal delays.
const configuration = Buffer.from(
  'AQFgAAAAkAAAAAAAHvAA/P34+AAADwOgAAEAGEABDAH//wFgAAADAJAAAAMAAAMAHpKAkKEAAQAnQgEBAWAAAAMAkAAAAwAAAwAeoEIIWWSrkyuaAgAAAwACAAADABQQogABAAZEAcFz0Ik=',
  'base64',
)
const black = Buffer.from('0000000c2801af1180e883d7ffdebf70', 'hex')
const white = Buffer.from('0000000c2801af1180e883d6d3ddb8f0', 'hex')
const predicted = Buffer.from('0000000f0201d0097e10c623f518984cfa2c3e', 'hex')

// A 16x16 white square on black moves from (8,8) to (12,8).
const block = Buffer.from('000000182801af1180f98863fcd7ef99f7dc0d360d02cd970b1007b4', 'hex')
const shifted = Buffer.from('0000000d0201d0097e10c623fbf2e31a28', 'hex')

export const movingBlockSamples = { configuration, block, shifted }

// With ref=1 the same square takes another step to (16,8). The third
// sample references the first P picture. The burst stores its IDR as an item.
const chainConfiguration = Buffer.from(
  'AQFgAAAAkAAAAAAAHvAA/P34+AAADwOgAAEAGEABDAH//wFgAAADAJAAAAMAAAMAHroCQKEAAQAnQgEBAWAAAAMAkAAAAwAAAwAeoEIIWW6uTK5oCAAAAwAIAAADAFBAogABAAZEAcFz0Ik=',
  'base64',
)
const anchor = Buffer.from('000000182801af1180f9907ffaa477ccfbef4a9b068166cb858803da', 'hex')
const third = Buffer.from('0000000b0201d011ff84318840fa0a', 'hex')

// Same motion as shifted, with delta_poc_s0_minus1 changed from 0 to 63
// and the slice header byte-aligned again before the original CABAC data.
const sparseShift = Buffer.from('0000000f0201d2014081e10c6230fbf2e31a28', 'hex')

// The eight-bit POC starts five bits into the slice header after the
// length and two-byte NAL header.
const predictionChain = (length: number, pocStep: 1 | 64) => {
  const predicted = Array.from({ length: length - 1 }, (_, index) => {
    const sample = Buffer.from(pocStep === 1 ? shifted : sparseShift)
    const poc = ((index + 1) * pocStep) & 255
    sample.writeUInt16BE((sample.readUInt16BE(6) & 0xf807) | (poc << 3), 6)
    return sample
  })
  return [anchor, ...predicted] as const
}

export const pictures = {
  chain: [anchor, shifted, third],
  burst: [shifted, third],
  independent: [black, white],
  flat: [black, predicted],
  'moving-block': [block, shifted],
  'missing-reference': [predicted, white],
} as const

const u32 = (value: number): Buffer => {
  const bytes = Buffer.alloc(4)
  bytes.writeUInt32BE(value)
  return bytes
}

export const box = (type: string, ...fields: (Buffer | string | number)[]): Buffer => {
  const data = Buffer.concat(
    fields.map((field) => (typeof field === 'number' ? u32(field) : Buffer.from(field))),
  )
  return Buffer.concat([u32(data.length + 8), Buffer.from(type), data])
}

// The poster differs from frame zero. A burst links its sole track via brst.
const poster = (offset: number, burst: boolean) =>
  box(
    'meta',
    0,
    box('hdlr', 0, 0, 'pict', 0, 0, 0, 'Poster\0'),
    box('pitm', 0, Buffer.from([0, 2])),
    box('iinf', 0, Buffer.from([0, 1]), box('infe', 2 << 24, 2 << 16, 'hvc1', 'Poster\0')),
    box(
      'iloc',
      0,
      0x44000001,
      2 << 16,
      Buffer.from([0, 1]),
      offset,
      burst ? anchor.length : white.length,
    ),
    box(
      'iprp',
      box('ipco', box('ispe', 0, 32, 32), box('hvcC', burst ? chainConfiguration : configuration)),
      box('ipma', 0, 1, Buffer.from([0, 2, 2, 1, 0x82])),
    ),
    ...(burst ? [box('grpl', box('brst', 0, 3, 1, 1))] : []),
  )

const matrix = [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000]

export const heifSequence = ({
  prediction,
  chainLength,
  pocStep = 1,
  composition,
  chunkOffset,
  plays = 1,
  withPoster = false,
  thumbnail = false,
  icc,
}: {
  prediction?: Exclude<keyof typeof pictures, 'independent'>
  chainLength?: number
  pocStep?: 1 | 64
  composition?: { version: 0 | 1; offsets: readonly number[] }
  chunkOffset?: number
  plays?: number
  withPoster?: boolean
  thumbnail?: boolean
  icc?: Uint8Array
} = {}): Buffer => {
  const burst = prediction === 'burst'
  const chained = prediction === 'chain' || burst
  const samples =
    prediction === 'chain' && chainLength
      ? predictionChain(chainLength, pocStep)
      : pictures[prediction ?? 'independent']
  const ftyp = box('ftyp', 'msf1', 0, 'msf1hevciso8', withPoster || burst ? 'heicmif1' : '')
  const mediaOffset = ftyp.length + 8
  const firstSample = mediaOffset + (burst ? anchor.length : 0)
  const mdat = box(
    'mdat',
    ...(burst ? [anchor] : []),
    ...samples,
    ...(thumbnail ? [white, black] : []),
  )
  const milliseconds = chained ? 100 * samples.length : 350
  const visual = Buffer.alloc(78)
  visual.writeUInt16BE(1, 6) // self-contained data reference
  visual.writeUInt16BE(32, 24)
  visual.writeUInt16BE(32, 26)
  visual.writeUInt32BE(72 << 16, 28)
  visual.writeUInt32BE(72 << 16, 32)
  visual.writeUInt16BE(1, 40)
  visual.writeUInt16BE(24, 74)
  visual.writeUInt16BE(0xffff, 76)
  const entry = box(
    'hvc1',
    visual,
    ...(icc ? [box('colr', 'prof', Buffer.from(icc))] : []),
    box('hvcC', chained ? chainConfiguration : configuration),
    box('ccst', 0, prediction ? 0x04000000 : 0),
  )
  const stbl = box(
    'stbl',
    box('stsd', 0, 1, entry),
    chained ? box('stts', 0, 1, samples.length, 9000) : box('stts', 0, 2, 1, 9000, 1, 22500),
    box('stsc', 0, 1, 1, samples.length, 1),
    box('stsz', 0, 0, samples.length, ...samples.map((sample) => sample.length)),
    box('stco', 0, 1, chunkOffset ?? firstSample),
    ...(composition
      ? [
          box(
            'ctts',
            composition.version << 24,
            composition.offsets.length,
            ...composition.offsets.flatMap((offset) => [1, offset >>> 0]),
          ),
        ]
      : []),
    ...(prediction ? [box('stss', 0, 1, prediction === 'missing-reference' ? 2 : 1)] : []),
  )
  const dinf = box('dinf', box('dref', 0, 1, box('url ', 1)))
  const mdia = box(
    'mdia',
    box('mdhd', 0, 0, 0, 90000, milliseconds * 90, 0x55c40000),
    box('hdlr', 0, 0, 'pict', 0, 0, 0, 'Pictures\0'),
    box('minf', box('vmhd', 1, 0, 0), dinf, stbl),
  )
  const duration = plays === 0 ? 0xffffffff : plays * milliseconds
  const edits = plays === 1 ? [] : [box('edts', box('elst', 1, 1, milliseconds, 0, 0x10000))]
  const tkhd = box('tkhd', 3, 0, 0, 1, 0, duration, 0, 0, 0, 0, ...matrix, 32 << 16, 32 << 16)
  const mvhd = box(
    'mvhd',
    0,
    0,
    0,
    1000,
    duration,
    0x10000,
    0x01000000,
    0,
    0,
    ...matrix,
    Buffer.alloc(24),
    thumbnail ? 3 : 2,
  )
  const tracks = [box('trak', tkhd, ...edits, mdia)]
  if (thumbnail) {
    // Reverse the sample order to make accidental selection of the main track visible.
    const header = Buffer.from(tkhd)
    header.writeUInt32BE(2, 20)
    const thumb = Buffer.from(mdia)
    thumb.writeUInt32BE(
      firstSample + samples.reduce((sum, sample) => sum + sample.length, 0),
      thumb.indexOf('stco') + 12,
    )
    tracks.push(box('trak', header, box('tref', box('thmb', 1)), ...edits, thumb))
  }
  const moov = box('moov', mvhd, ...tracks)
  const meta = burst
    ? [poster(mediaOffset, true)]
    : withPoster
      ? [poster(mediaOffset + samples[0].length, false)]
      : []
  return Buffer.concat([ftyp, mdat, ...meta, moov])
}

// Two RGB8 pixels in the master and one red pixel in its preview.
export const heifUncompressedPreview = (): Buffer => {
  const ftyp = box('ftyp', 'mif1', 0, 'mif1')
  const offset = ftyp.length + 8
  const mdat = box('mdat', Buffer.from([0, 0, 0, 0, 0, 0, 255, 0, 0]))
  const item = (id: number) => box('infe', 2 << 24, id << 16, 'unci', 'RGB\0')
  const locations = [1, 2].flatMap((id) => [
    id << 16,
    Buffer.from([0, 1]),
    id === 1 ? offset : offset + 6,
    id === 1 ? 6 : 3,
  ])
  const components = Buffer.from([0, 0, 7, 0, 0, 0, 1, 7, 0, 0, 0, 2, 7, 0, 0])
  const meta = box(
    'meta',
    0,
    box('hdlr', 0, 0, 'pict', 0, 0, 0, 'Images\0'),
    box('pitm', 0, Buffer.from([0, 1])),
    box('iinf', 0, Buffer.from([0, 2]), item(1), item(2)),
    box('iloc', 0, 0x44000002, ...locations),
    box('iref', 0, box('thmb', Buffer.from([0, 2, 0, 1, 0, 1]))),
    box(
      'iprp',
      box(
        'ipco',
        box('ispe', 0, 2, 1),
        box('ispe', 0, 1, 1),
        box('cmpd', 3, Buffer.from([0, 4, 0, 5, 0, 6])),
        box('uncC', 0, 0, 3, components, 0x10000, 0, 0, 0, 0, 0),
      ),
      box('ipma', 0, 2, Buffer.from([0, 1, 3, 1, 3, 4, 0, 2, 3, 2, 3, 4])),
    ),
  )
  return Buffer.concat([ftyp, mdat, meta])
}

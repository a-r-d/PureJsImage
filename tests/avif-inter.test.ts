import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import {
  avifAnimationAlphaFixturePath,
  avifAnimationFixturePath,
} from '../benchmark/avif/animation-fixture.ts'
import { av1ObuType, parseAv1Obus } from '../src/codecs/av1.ts'
import { parseAv1AnimationFrame, parseAv1FrameObus } from '../src/codecs/av1-frame.ts'
import {
  type Av1AnimationReference,
  decodeAv1AnimationFrame,
  supportsRestrictedAv1IntraRows,
} from '../src/codecs/av1-intra.ts'
import { avifCodec } from '../src/codecs/avif.ts'
import {
  type AvifCodedImageInspection,
  inspectAvifInput,
  inspectTrackSample,
} from '../src/codecs/avif-metadata.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { MemorySource } from '../src/source.ts'
import { Image } from './image-library.ts'

const readSamples = async (path: string, role: 'color' | 'alpha') => {
  const source = new MemorySource(new Uint8Array(readFileSync(path)))
  const { tracks } = await inspectAvifInput(source, defaultImageLimits)
  const track = tracks?.[role]
  if (!track) throw new Error('Missing AVIF animation track')
  const result: AvifCodedImageInspection[] = []
  for (let index = 0; index < track.samples.sizes.length; index++) {
    const previous = track.samples.syncSamples[index] === 1 ? undefined : result.at(-1)?.sequence
    result.push(await inspectTrackSample(source, track, index, role, previous))
  }
  return result
}

const samples = async (path: string) => {
  const [initial, next] = await readSamples(path, 'color')
  if (!initial || !next) throw new Error('Missing AVIF samples')
  const { sequence, obus } = initial
  const key = parseAv1FrameObus(sequence, obus).header
  const first = next.obus.find((obu) => obu.type === av1ObuType.frame)
  if (!first) throw new Error('Missing inter frame')
  return { sequence, key, first }
}

// FFmpeg 7.1.5: ffmpeg -i colors-animated-*.avif -map 0:2 -c:v copy -bsf:v trace_headers -f null -
it.each([
  { path: avifAnimationAlphaFixturePath, bits: 8, quantizer: 76, filter: 0, bytes: 16 },
  { path: avifAnimationFixturePath, bits: 12, quantizer: 79, filter: 4, bytes: 17 },
])(
  'reads the first $bits-bit inter header at the FFmpeg tile boundary',
  async ({ path, quantizer, filter, bytes }) => {
    const { sequence, key, first } = await samples(path)
    expect(key).toMatchObject({ showableFrame: false, refreshFrameFlags: 255 })
    const frame = parseAv1AnimationFrame(sequence, [first], [key])
    if ('showExisting' in frame) throw new Error('Missing inter frame')
    expect(supportsRestrictedAv1IntraRows(frame)).toBe(false)
    expect(frame).toMatchObject({
      header: {
        showableFrame: true,
        orderHint: 1,
        refreshFrameFlags: 2,
        headerBytes: bytes,
        disableFrameEndUpdateCdf: false,
        baseQuantizer: quantizer,
        inter: {
          primaryRefFrame: 6,
          refFrameIdx: [0, 0, 0, 0, 0, 0, 0],
          allowHighPrecisionMv: true,
          interpolationFilter: filter,
          useRefFrameMvs: true,
        },
      },
    })
    for (let end = 0; end <= bytes; end++) {
      const truncated = { ...first, payload: first.payload.subarray(0, end) }
      expect(() => parseAv1AnimationFrame(sequence, [truncated], [key])).toThrow(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      )
    }
  },
)

it('keeps the same timing, references and tile bytes after splitting a frame OBU', async () => {
  const { sequence, key, first } = await samples(avifAnimationAlphaFixturePath)
  const payload = first.payload
  // FFmpeg locates the first alignment bit at payload bit 123. In a
  // standalone header it becomes the mandatory trailing one bit.
  const split = parseAv1Obus(
    Uint8Array.of(
      0x1a,
      16,
      ...payload.subarray(0, 15),
      0x10,
      0x22,
      payload.length - 16,
      ...payload.subarray(16),
    ),
  )
  expect(parseAv1AnimationFrame(sequence, split, [key])).toEqual(
    parseAv1AnimationFrame(sequence, [first], [key]),
  )
  const [header, group] = split
  if (!header || !group) throw new Error('Missing split frame')
  for (const invalid of [
    [group, header],
    [header, { ...group, temporalId: 1 }],
  ]) {
    expect(() => parseAv1AnimationFrame(sequence, invalid, [key])).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    )
  }
  for (const type of [av1ObuType.tileList, av1ObuType.redundantFrameHeader]) {
    expect(() => parseAv1AnimationFrame(sequence, [header, { ...group, type }], [key])).toThrow(
      expect.objectContaining({ code: 'UNSUPPORTED_OPERATION' }),
    )
  }
})

it('reads dimensions from the selected reference and rejects oversized explicit dimensions', async () => {
  const { sequence, key, first } = await samples(avifAnimationAlphaFixturePath)
  const payload = first.payload.slice()
  payload[0] = (payload[0] ?? 0) | 1 // frame_size_override_flag
  // At bit 48, found_ref replaces render_and_frame_size_different.
  payload[6] = (payload[6] ?? 0) | 0x80
  const parse = () => parseAv1AnimationFrame(sequence, [{ ...first, payload }], [key])
  expect(parse()).toEqual(parseAv1AnimationFrame(sequence, [first], [key]))
  payload[6] = 1 // seven found_ref flags clear, then frame_width_minus_1 = 255
  payload[7] = 0xfe
  expect(parse).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }))
})

it.each([
  { feature: 'short references', bit: 26 },
  { feature: 'segmentation', bit: 71 },
  { feature: 'compound prediction', bit: 113 },
  { feature: 'global motion', bit: 116 },
])('rejects unsupported inter $feature before reading tile data', async ({ bit }) => {
  const { sequence, key, first } = await samples(avifAnimationAlphaFixturePath)
  const payload = first.payload.slice()
  payload[bit >> 3] = (payload[bit >> 3] ?? 0) | (0x80 >> (bit & 7))
  expect(() => parseAv1AnimationFrame(sequence, [{ ...first, payload }], [key])).toThrow(
    expect.objectContaining({ code: 'UNSUPPORTED_OPERATION' }),
  )
})

it('allows showing a saved inter frame but rejects absent and unshowable slots', async () => {
  const { sequence, key, first } = await samples(avifAnimationAlphaFixturePath)
  const frame = parseAv1AnimationFrame(sequence, [first], [key])
  if ('showExisting' in frame) throw new Error('Missing inter frame')
  const show = parseAv1Obus(Uint8Array.of(0x1a, 1, 0x98)) // show_existing_frame, slot 1, trailing bit
  expect(parseAv1AnimationFrame(sequence, show, [key, frame.header])).toEqual({ showExisting: 1 })
  for (const refs of [[key], [key, key]]) {
    expect(() => parseAv1AnimationFrame(sequence, show, refs)).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    )
  }
  expect(() => parseAv1AnimationFrame(sequence, [first], [])).toThrow(
    expect.objectContaining({ code: 'INVALID_INPUT' }),
  )
  expect(() => parseAv1FrameObus(sequence, [first])).toThrow(
    expect.objectContaining({ code: 'UNSUPPORTED_OPERATION' }),
  )
})

// Hashes match both libdav1d and libaom-av1, -map 0:1 -pix_fmt rgba -f hash -.
const animationHash = async (input: Uint8Array) => {
  const decoder = await avifCodec.createAnimationDecoder?.(
    new MemorySource(input),
    defaultImageLimits,
  )
  if (!decoder) throw new Error('Missing AVIF animation decoder')
  const hash = createHash('sha256')
  for await (const frame of decoder.frames()) {
    expect(frame.durationMs).toBe(250)
    for await (const block of frame.decode()) hash.update(block.data)
  }
  return hash.digest('hex')
}

// FFmpeg 7.1.5 -f lavfi -i 'nullsrc=size=32x32:rate=4,format=gray,geq=lum=64+32*N'
// -frames:v 4 -c:v libaom-av1 -pix_fmt gray -g 20 -lag-in-frames 0 -cpu-used 5
// -crf 30 -color_range pc -loop 1. Replace the final sample with the three-byte
// frame header 1a 01 98 (show slot 1), adjusting stsz and mdat lengths.
it('redisplays an older P frame both during iteration and on a direct seek', async () => {
  const input = readFileSync('test-fixtures/avif/show-existing.avif')
  expect(await animationHash(input)).toBe(
    '841574d3db2cfe81a52eff65db1095a9afe1f48b8fac788085bf781b1e4f42a0',
  )
  const selected = await (await Image.open(input, { frame: 3 })).toRaw()
  expect(selected.data).toEqual((await (await Image.open(input, { frame: 1 })).toRaw()).data)
  input[input.length - 1] = 0x88 // Slot 0 contains a shown key frame.
  await expect((await Image.open(input, { frame: 3 })).toRaw()).rejects.toMatchObject({
    code: 'INVALID_INPUT',
  })
})

// Same encoder options with -aom-params sb-size=64, original samples and
// 'nullsrc=size=128x128:rate=4,format=gray,geq=lum=56+floor(X/64)*32+floor(Y/64)*128'.
it('retains four different 64x64 blocks across three zero-motion frames', async () => {
  const input = readFileSync('test-fixtures/avif/zero-motion.avif')
  expect(await animationHash(input)).toBe(
    '1caa248ed6c9766e28a832da262a017ef23838ba9bcb44c7d2af40d085493ee5',
  )
})

// FFmpeg 7.1.5 -f lavfi -i 'nullsrc=size=64x64:rate=4,format=gray,geq=lum=mod(2*X+2*Y+16*N\,256)'
// -frames:v 2 -c:v libaom-av1 -pix_fmt gray -g 20 -lag-in-frames 0 -cpu-used 5
// -crf 0 -color_range pc -loop 1. The second frame shifts the diagonal ramp.
it('decodes horizontal and vertical NEWMV, nearest candidates and local warp', async () => {
  const input = readFileSync('test-fixtures/avif/new-motion.avif')
  const key = await (await Image.open(input, { frame: 0 })).toRaw()
  expect(createHash('sha256').update(key.data).digest('hex')).toBe(
    '8ed31840c27831b284c9f2ef729e837a800b00c9f421b2d8858e534ffaf62c04',
  )
  const dependent = await (await Image.open(input, { frame: 1 })).toRaw()
  // FFmpeg 7.1.5 -c:v libaom-av1 / libdav1d -map 0:1 -pix_fmt rgba -f framehash -
  expect(createHash('sha256').update(dependent.data).digest('hex')).toBe(
    '14dbeeab07730eff1e5d49c15f1476489f5116353ab70351d5c76a4367e2d0d3',
  )
  for (let i = 0; i < key.data.length; i += 4) {
    expect(dependent.data[i]).toBe(((key.data[i] ?? 0) + 16) & 255)
  }
})

// As above, with 5 frames and source
// 'nullsrc=size=128x96:rate=4,format=gray,geq=lum=mod(8*floor((X+N*4)/8)+8*floor(Y/8)\,256)'.
it('projects motion across prior screen-content frames and seeks to the same pixels', async () => {
  const input = readFileSync('test-fixtures/avif/motion-field.avif')
  expect(await animationHash(input)).toBe(
    '7bf104d522567e53ed4ba3998c27c79dbe7014731174dfdb6c2afb167153c321',
  )
  const first = await (await Image.open(input, { frame: 0 })).toRaw()
  const last = await (await Image.open(input, { frame: 4 })).toRaw()
  // Each successive frame shifts the source by four luma samples.
  for (let y = 0; y < 96; y++) {
    const start = y * 128 * 4
    expect(last.data.subarray(start, start + 112 * 4)).toEqual(
      first.data.subarray(start + 16 * 4, start + 128 * 4),
    )
  }
})

// FFmpeg 7.1.5 gray 64x64, 4 fps, libaom-av1 -g 20 -cpu-used 1 -lag-in-frames 0
// -crf 0 -enable-global-motion 0 -enable-dual-filter 1 -enable-obmc 0 -color_range pc -loop 1.
// Frame 0 is round(127+35*cos(x/1.6)+20*sin(y/1.1)+36*cos((x+y)/1.2)+30*sin((y-x)/3)).
// Frame 1 samples at (+0.5,-0.5) with smooth horizontal filtering on the right half,
// smooth vertical filtering on the bottom half, and regular filtering elsewhere.
it('switches horizontal and vertical interpolation filters independently', async () => {
  const path = 'test-fixtures/avif/switchable-motion.avif'
  const { sequence, key, first } = await samples(path)
  expect(sequence.enableDualFilter).toBe(true)
  expect(parseAv1AnimationFrame(sequence, [first], [key])).toMatchObject({
    header: { inter: { interpolationFilter: 4 } },
  })
  expect(await animationHash(readFileSync(path))).toBe(
    'fe90d27cbf5727a26963d66534e458e5e59bb53bcd6f1c592452de61ffbac80f',
  )
})

// Same diagonal ramp as new-motion.avif with size=128x96, 5 frames, -crf 8.
it('rejects predicted blocks requiring reference-dependent deblocking', async () => {
  const input = readFileSync('test-fixtures/avif/motion-deblock.avif')
  const dependent = await Image.open(input, { frame: 1 })
  await expect(dependent.toRaw()).rejects.toMatchObject({
    code: 'UNSUPPORTED_OPERATION',
    message: expect.stringContaining('deblocking'),
  })
})

// FFmpeg 7.1.5 with libaom-av1 and libdav1d independently produced identical
// native bytes. Use -map 0:2 (color) or 0:3 (alpha), with yuv420p / gray for
// 8-bit and yuv422p12le / gray12le for 12-bit, then -f hash -hash sha256 -.
it.each([
  {
    path: avifAnimationAlphaFixturePath,
    bits: 8,
    role: 'color',
    sha256: 'af0d1c203b59ad10832531e0e2c3239aa587cd73c5b66c534906014dcfdd60f6',
  },
  {
    path: avifAnimationAlphaFixturePath,
    bits: 8,
    role: 'alpha',
    sha256: '112fe2d66e2d889177c159b4b4a59fd4f936dccec7306a48b6eafc41c76bf463',
  },
  {
    path: avifAnimationFixturePath,
    bits: 12,
    role: 'color',
    sha256: 'd0e56c16f49124efb55197ab30708a97f9f9549cd40f81c3dd969573da2adcbf',
  },
  {
    path: avifAnimationFixturePath,
    bits: 12,
    role: 'alpha',
    sha256: '2ac42a90e80031898b5c6740e75296e42b49cfecf3cfbea2d98358930dfbdc51',
  },
] as const)(
  'matches all five $bits-bit $role samples against libaom and dav1d',
  async ({ path, role, sha256 }) => {
    const samples = await readSamples(path, role)
    expect(samples).toHaveLength(5)
    const references: (Av1AnimationReference | undefined)[] = []
    const hash = createHash('sha256')
    for (const { sequence, obus } of samples) {
      const frame = parseAv1AnimationFrame(
        sequence,
        obus,
        references.map((ref) => ref?.header),
      )
      if ('showExisting' in frame) throw new Error('Expected coded frame')
      const reference = decodeAv1AnimationFrame(sequence, frame, references)
      for (let slot = 0; slot < 8; slot++) {
        if (frame.header.refreshFrameFlags & (1 << slot)) references[slot] = reference
      }
      const { y, u, v, width, height, yStride, chromaStride, chromaWidth, chromaHeight } =
        reference.decoded
      for (let row = 0; row < height; row++)
        hash.update(y.subarray(row * yStride, row * yStride + width))
      if (role === 'color') {
        for (const data of [u, v]) {
          for (let row = 0; row < chromaHeight; row++)
            hash.update(data.subarray(row * chromaStride, row * chromaStride + chromaWidth))
        }
      }
    }
    expect(hash.digest('hex')).toBe(sha256)
  },
)

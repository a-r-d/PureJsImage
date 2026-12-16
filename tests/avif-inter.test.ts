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

// FFmpeg libaom-av1 -threads 1 -g 16 -cpu-used 1 -enable-obmc 1 -enable-global-motion 0
// -lag-in-frames 0 -crf 0 -color_range pc. Gray 32x32 at 4 fps, same signal as
// switchable-motion.avif. Shift the right half by -3 and bottom half by -5, then
// blend the first eight samples of each shifted half per AV1 sections 7.11.3.9-10.
it('blends motion from above before motion from the left', async () => {
  const input = readFileSync('test-fixtures/avif/overlap-motion.avif')
  expect(await animationHash(input)).toBe(
    '043259ae65523416e8a5e82b8ea43615c35b710747206ad1633ef052a8378f73',
  )
  // The lossless bottom-right quadrant beyond both masks is pure translation.
  const first = await (await Image.open(input, { frame: 0 })).toRaw()
  const last = await (await Image.open(input, { frame: 1 })).toRaw()
  for (let y = 24; y < 32; y++) {
    const dst = (y * 32 + 24) * 4
    const src = ((y - 5) * 32 + 21) * 4
    expect(last.data.subarray(dst, dst + 32)).toEqual(first.data.subarray(src, src + 32))
  }
})

// FFmpeg -f lavfi, nullsrc=size=16x16:rate=4,format=gray,geq=lum=EXPR. Eight
// frames with libaom-av1 -g 32 -lag-in-frames 16 -cpu-used 4 -color_range pc -loop 1.
// motion: EXPR=45+mod(13*N*N+N*7,172), -crf 40. skip: if(eq(mod(N,3),0),64,112), -crf 25.
// pan: 32x32, 32+mod(X+Y+N,127) at -crf 0. Includes paired subpixel vectors,
// average blending and a skip block inheriting the same motion on both lists.
// Wedge/distance use raw gray at 4 fps, -cpu-used 1 -crf 40 -enable-diff-wtd-comp 0
// -enable-interintra-comp 0 -enable-dist-wtd-comp 1 -enable-interinter-wedge 1.
// A=60+round(24*sin(x/2.7)+18*cos(y/3)), B=180+round(22*sin((x+y)/2.4)+26*cos(y/2.3)).
// Emit A,A,C,B,A,B,C,B where C=round((m*A+(64-m)*B)/64). Distance uses m=28.
// Wedge m is [0,0,2,7,21,43,57,62,64,64][clamp(round(x+y/2-4)-3,0,9)].
it.each([
  {
    file: 'compound-motion',
    expected: 'd5ed6cb4dab449a97be09c243c496a9b40fb1d04b2724eded2094f5fff28f46a',
  },
  {
    file: 'compound-skip',
    expected: '065ead91a8c1a4c0100c41e240723723bd7e165479e92a144be4159d0a5dc910',
  },
  {
    file: 'compound-wedge',
    expected: '639e1dbc66e4d10411a0a54f78af48753c24d77f8e4773691425197cd540cdd7',
  },
  {
    file: 'compound-distance',
    expected: '12a9c6328b856b31298901f8ca435a28e1a1b372d5c37c6c38462b5cbe1d1809',
  },
  {
    file: 'compound-pan',
    expected: 'e47facb3a389a08966c497621aed2266cf25f63575e2d6235a992799c9d9c4bc',
  },
])('matches all eight frames of $file with libaom and dav1d', async ({ file, expected }) => {
  expect(await animationHash(readFileSync(`test-fixtures/avif/${file}.avif`))).toBe(expected)
})

it('seeks through paired motion and compound skip without losing the diagonal ramp', async () => {
  const input = readFileSync('test-fixtures/avif/compound-pan.avif')
  for (const frame of [6, 2, 4]) {
    const raw = await (await Image.open(input, { frame })).toRaw()
    const expected = Uint8Array.from({ length: 32 * 32 * 4 }, (_, i) =>
      i % 4 === 3 ? 255 : 32 + ((i >> 2) % 32) + (i >> 7) + frame,
    )
    expect(raw.data).toEqual(expected)
  }
})

// Same 16x16 FFmpeg settings with 32+mod(4*X+9*Y+7*N,127), -crf 0.
it('keeps distinct motion vectors for 4x4 prediction in the same 8x8 cell', async () => {
  const input = readFileSync('test-fixtures/avif/small-motion.avif')
  expect(await animationHash(input)).toBe(
    '05ae41818487b297b8ba6ff8defba6948aa339e7467a7203dbdecb0a847d93d0',
  )
  const frame = await (await Image.open(input, { frame: 7 })).toRaw()
  const expected = Uint8Array.from({ length: 16 * 16 * 4 }, (_, i) =>
    i % 4 === 3 ? 255 : 32 + ((4 * ((i >> 2) % 16) + 9 * (i >> 6) + 7 * 7) % 127),
  )
  expect(frame.data).toEqual(expected)
})

// Same 32x32 input as overlap-motion.avif in all three yuv444p planes,
// output yuv420p10le. The second frame selects inter-intra blending.
it('keeps inter-intra blending separate from compound reference pairs', async () => {
  const input = readFileSync('test-fixtures/avif/inter-intra-motion.avif')
  const dependent = await Image.open(input, { frame: 1 })
  await expect(dependent.toRaw()).rejects.toMatchObject({
    code: 'UNSUPPORTED_OPERATION',
    message: expect.stringContaining('inter-intra'),
  })
})

// Same diagonal ramp as new-motion.avif with size=128x96, 5 frames, -crf 8.
it('deblocks translated frames before storing them as motion references', async () => {
  const input = readFileSync('test-fixtures/avif/motion-deblock.avif')
  expect(await animationHash(input)).toBe(
    'e29fc81d48f12fd829e5fded61c814491a2a054399a3b4e69b35fdb4a4aa78ea',
  )
})

const colorDeblock = 'test-fixtures/avif/motion-deblock-12.avif'

it('combines motion-mode and reference deltas before filtering an inter block', async () => {
  const [key, next] = await readSamples(colorDeblock, 'color')
  if (!key || !next) throw new Error('Missing inter samples')
  const { sequence } = key
  const anchor = decodeAv1AnimationFrame(sequence, parseAv1FrameObus(sequence, key.obus), [])
  const references = Array<Av1AnimationReference>(8).fill(anchor)
  const frame = parseAv1AnimationFrame(
    sequence,
    next.obus,
    references.map((ref) => ref.header),
  )
  if ('showExisting' in frame) throw new Error('Missing coded sample')
  const decode = (enabled: boolean, refDelta: number, modeDelta: number) => {
    const header = {
      ...frame.header,
      loopFilterDeltaEnabled: enabled,
      loopFilterRefDeltas: [0, ...Array<number>(7).fill(refDelta)],
      loopFilterModeDeltas: [modeDelta, modeDelta],
    }
    return decodeAv1AnimationFrame(sequence, { ...frame, header }, references).decoded
  }
  const fixed = decode(false, 0, 0)
  expect(decode(true, 24, -24)).toEqual(fixed)
  expect(decode(true, 24, 0).u).not.toEqual(fixed.u)
})

// FFmpeg 7.1.5 with libaom-av1 and libdav1d independently produced identical
// native bytes. Use -map 0:2 (color) or 0:3 (alpha), with yuv420p / gray for
// 8-bit and yuv422p12le / gray12le for 12-bit, then -f hash -hash sha256 -.
it.each([
  // Four frames at 4 fps, FFmpeg libaom-av1 16x16 -g 32 -lag-in-frames 0
  // -cpu-used 4 -enable-global-motion 0 -enable-interintra-comp 0 -crf 24
  // -color_range pc -loop 1. geq Y=32+mod(4*X+9*Y+7*N,127), U=120+mod(X+Y+N,8),
  // V=128+mod(2*X+2*Y+N,14) scaled by 4 for yuv420p10le or 16 for yuv422p12le.
  // Both exercise multiple 4x4 luma motion vectors in one chroma transform.
  {
    path: 'test-fixtures/avif/small-motion-420.avif',
    frames: 4,
    bits: 10,
    role: 'color',
    sha256: '362c537f17f823fe0619520451e3b38c1909e51086a9488547c016d65498d0a6',
  },
  {
    path: 'test-fixtures/avif/small-motion-422.avif',
    frames: 4,
    bits: 12,
    role: 'color',
    sha256: 'dd95c7e25f73f2f611f6554d28cdf2afca3f181573ffc3bd421fb072b8b880ff',
  },
  // Same input as overlap-motion.avif, repeated in all three planes of
  // yuv444p, encoded with -pix_fmt yuv420p. Hash -map 0:1 -pix_fmt yuv420p.
  {
    path: 'test-fixtures/avif/overlap-motion-420.avif',
    frames: 2,
    bits: 8,
    role: 'color',
    sha256: '1a77865f25b6d50f70d3056bf04fbea4ba8549719cab9d4b56ffe92c08618863',
  },
  // FFmpeg -map 0:1 -pix_fmt yuv422p12le. Generate with lavfi nullsrc=size=128x96:rate=4,
  // format=yuv422p12le,geq=lum=16*mod(2*X+2*Y+16*N\,256):cb=16*mod(3*X+3*Y+8*N\,240):cr=16*mod(2*X+2*Y+4*N\,224)
  // -frames:v 4 -c:v libaom-av1 -g 20 -lag-in-frames 0 -cpu-used 5 -enable-global-motion 0
  // -enable-obmc 0 -crf 33 -color_range pc -loop 1.
  {
    path: colorDeblock,
    frames: 4,
    bits: 12,
    role: 'color',
    sha256: '3460a1dad854e2c1e19fb3c34889bdbd15ab7d26d40445b3ddf36c94a6a344f2',
  },
  {
    path: avifAnimationAlphaFixturePath,
    frames: 5,
    bits: 8,
    role: 'color',
    sha256: 'af0d1c203b59ad10832531e0e2c3239aa587cd73c5b66c534906014dcfdd60f6',
  },
  {
    path: avifAnimationAlphaFixturePath,
    frames: 5,
    bits: 8,
    role: 'alpha',
    sha256: '112fe2d66e2d889177c159b4b4a59fd4f936dccec7306a48b6eafc41c76bf463',
  },
  {
    path: avifAnimationFixturePath,
    frames: 5,
    bits: 12,
    role: 'color',
    sha256: 'd0e56c16f49124efb55197ab30708a97f9f9549cd40f81c3dd969573da2adcbf',
  },
  {
    path: avifAnimationFixturePath,
    frames: 5,
    bits: 12,
    role: 'alpha',
    sha256: '2ac42a90e80031898b5c6740e75296e42b49cfecf3cfbea2d98358930dfbdc51',
  },
] as const)(
  'matches $bits-bit $role samples from $path against libaom and dav1d',
  async ({ path, role, frames, sha256 }) => {
    const samples = await readSamples(path, role)
    expect(samples).toHaveLength(frames)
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

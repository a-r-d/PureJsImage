import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { avifCodec } from '../src/codecs/avif.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { MemorySource } from '../src/source.ts'
import { Image } from './image-library.ts'

// FFmpeg 7.1.5 with libaom-av1. Generate 8 frames at 4 fps, 16x16, gray,
// geq=lum=45+mod(13*N*N+N*7\,172), -g 32 -lag-in-frames 16 -cpu-used 4
// -crf 0 -color_range pc -loop 1. Sample 1 starts with two hidden pictures.
// The second file uses the same expression at CRF 25 for its alpha track,
// and full-range yuv420p at CRF 0 with neutral chroma and luma 64 when
// N % 3 == 0 or 112 otherwise. Its tracks insert 3 and 2 hidden pictures.
const hidden = readFileSync('test-fixtures/avif/hidden.avif')
const alpha = readFileSync('test-fixtures/avif/hidden-alpha.avif')
const pixels = 16 * 16

const play = async (input: Uint8Array, maxAnimationPixels = 64 * pixels) => {
  const decoder = await avifCodec.createAnimationDecoder?.(new MemorySource(input), {
    ...defaultImageLimits,
    maxAnimationPixels,
  })
  if (!decoder) throw new Error('Missing AVIF animation decoder')
  expect(decoder.frameCount).toBe(8)
  const frames: Buffer[] = []
  for await (const frame of decoder.frames()) {
    expect(frame.index).toBe(frames.length)
    expect(frame.durationMs).toBe(250)
    const output = Buffer.alloc(pixels * 4)
    for await (const block of frame.decode()) output.set(block.data, block.y * block.stride)
    frames.push(output)
  }
  expect(frames).toHaveLength(8)
  return frames
}

const hash = (frames: readonly Buffer[]) =>
  createHash('sha256').update(Buffer.concat(frames)).digest('hex')

// Both -c:v libaom-av1 and -c:v libdav1d agree on -pix_fmt rgba -f hash -
// with -map 0:1 for gray or -filter_complex '[0:2][0:3]alphamerge' for RGBA.
const grayHash = 'ef11690622f1a35e991f865eb3aaf66e1ac2f7f2ea2af05f651fa4f8ce125520'
it.each([
  { name: 'gray', input: hidden, expected: grayHash },
  {
    name: 'color and alpha',
    input: alpha,
    expected: 'b78ea73cb8cade5054878468a9ea86574ab39559ec8298542bfc64f5fb4857d9',
  },
])(
  'hides reference pictures and seeks to repeated frames in $name',
  async ({ input, expected }) => {
    const frames = await play(input)
    expect(hash(frames)).toBe(expected)
    for (const frame of [5, 1, 7, 3]) {
      const raw = await (await Image.open(input, { frame })).toRaw()
      expect(Buffer.from(raw.data)).toEqual(frames[frame])
    }
  },
)

it('decodes intra blocks with optional compound and skip signaling enabled', async () => {
  const input = Buffer.from(hidden)
  // The first hidden frame only has past references, so it has no skip_mode_present bit.
  // The second has past and future references. Set both optional flags and re-encode
  // the same 16x16 tile with a false skip_mode symbol before its skip symbol.
  // The resulting RGBA hash also matches both independent decoders.
  input[1043] = 0x18
  input[1062] = 0x1c
  input.set(Buffer.from('00012081d62340', 'hex'), 1064)
  expect(hash(await play(input))).toBe(grayHash)
})

it('refreshes every slot when displaying a hidden key and forbids showing it twice', async () => {
  const input = Buffer.from(hidden)
  // Replace sample 4 with the original key tile, now hidden and showable
  // in slot 2, then show slot 2. An OBU_PADDING keeps the sample size.
  const key = Buffer.from('320b0804042000001e18b292621a01a8', 'hex')
  const offset = 1110
  input.set(key, offset)
  input.set([0x7a, 17, 0x80], offset + key.length)
  input.fill(0, offset + key.length + 3, 1145)
  const first = await (await Image.open(input, { frame: 0 })).toRaw()
  const shown = await (await Image.open(input, { frame: 4 })).toRaw()
  expect(shown.data).toEqual(first.data)
  for (const slot of [2, 3]) {
    // Before displaying the key, slot 3 contained the showable inter picture 1.
    input[1147] = 0x88 | (slot << 4)
    await expect((await Image.open(input, { frame: 5 })).toRaw()).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: expect.stringContaining('no showable frame'),
    })
  }
})

it('rejects a display of a hidden reference marked unshowable', async () => {
  const input = Buffer.from(hidden)
  input[1109] = 0x98 // slot 1, instead of showable slot 2
  await expect((await Image.open(input, { frame: 3 })).toRaw()).rejects.toMatchObject({
    code: 'INVALID_INPUT',
    message: expect.stringContaining('no showable frame'),
  })
})

it('requires a single display event at the end of each temporal unit', async () => {
  for (const twoDisplays of [true, false]) {
    const input = Buffer.from(hidden)
    // Copy the 19-byte shown frame onto the first hidden frame, or replace
    // the shown frame with a padding OBU so the whole sample is hidden.
    if (twoDisplays) input.copyWithin(1033, 1071, 1090)
    else input[1071] = 0x7a
    await expect((await Image.open(input, { frame: 1 })).toRaw()).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: expect.stringContaining('one displayed picture'),
    })
  }
})

it('charges hidden pictures to the playback and direct seek pixel budgets', async () => {
  await expect(play(hidden, 10 * pixels)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  expect(hash(await play(hidden, 11 * pixels))).toBe(grayHash)
  const image = await Image.open(hidden, {
    frame: 1,
    limits: { maxAnimationPixels: 4 * pixels - 1 },
  })
  await expect(image.toRaw()).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
})

// Repeat the gray encode with -error-resilience default. Shift all 15-bit
// current_frame_id fields by a constant so they start at 32765 and wrap
// within sample 1. Relative reference IDs and order hints are unchanged.
const resilient = readFileSync('test-fixtures/avif/hidden-resilient.avif')

it('tracks wrapped frame IDs and matches a display ID to its hidden picture', async () => {
  expect(hash(await play(resilient))).toBe(grayHash)
  const input = Buffer.from(resilient)
  // Replace the non-refreshing sample 3 with show_existing_frame for slot 2
  // (ID 32767) and padding. Both versions match the FFmpeg hash above.
  input.set([0x1a, 3, 0xaf, 0xff, 0xf0, 0x7a, 32, 0x80], 1193)
  input.fill(0, 1201, 1232)
  expect(hash(await play(input))).toBe(grayHash)
  input[1197] = 0xd0 // display_frame_id 32766
  await expect((await Image.open(input, { frame: 3 })).toRaw()).rejects.toMatchObject({
    code: 'INVALID_INPUT',
    message: expect.stringContaining('display frame ID'),
  })
})

it.each([
  { field: 'ref_order_hint[0]', bit: 55, error: 'missing slot' },
  { field: 'delta_frame_id_minus1[0]', bit: 115, error: 'frame ID does not match' },
])('rejects inconsistent $field in the first hidden inter frame', async ({ bit, error }) => {
  const input = Buffer.from(resilient)
  const offset = 1036 + (bit >> 3)
  input[offset] = input.readUInt8(offset) ^ (0x80 >> (bit & 7))
  await expect((await Image.open(input, { frame: 1 })).toRaw()).rejects.toMatchObject({
    code: 'INVALID_INPUT',
    message: expect.stringContaining(error),
  })
})

it('bounds the number of hidden pictures before decoding a burst', async () => {
  const hiddenPicture = hidden.subarray(1033, 1052)
  const tail = Buffer.concat([...Array<Buffer>(9).fill(hiddenPicture), hidden.subarray(1166)])
  const input = Buffer.concat([hidden.subarray(0, 1166), tail])
  input.writeUInt32BE(tail.length, input.indexOf('stsz') + 16 + 7 * 4)
  const mdat = input.indexOf('mdat') - 4
  input.writeUInt32BE(input.length - mdat, mdat)
  await expect((await Image.open(input, { frame: 7 })).toRaw()).rejects.toMatchObject({
    code: 'UNSUPPORTED_OPERATION',
    message: expect.stringContaining('eight hidden pictures'),
  })
})

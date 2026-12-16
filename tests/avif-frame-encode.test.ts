import { createHash, type Hash } from 'node:crypto'
import { expect, it } from 'vitest'
import { av1ObuType, parseAv1Obus, parseAv1SequenceHeader } from '../src/codecs/av1.ts'
import { inspectAv1FrameHeader, parseAv1FrameObus } from '../src/codecs/av1-frame.ts'
import { decodeRestrictedAv1Intra } from '../src/codecs/av1-intra.ts'
import { createAvifFrameEncoder } from '../src/codecs/avif-encode.ts'
import { resolveLimits } from '../src/limits.ts'
import type { AvifEncodeOptions } from '../src/pipeline.ts'

const width = 131,
  height = 69
const sample = async (options: AvifEncodeOptions, index: number, blockHeight: number) => {
  const bytes = (options.bitDepth ?? 8) > 8 ? 2 : 1
  const stride = width * 4 * bytes
  const data = Buffer.alloc(stride * height)
  for (let i = 0; i < width * height * 4; i++) {
    const v =
      i % 4 === 3 && index !== 1
        ? 65535
        : index === 0
          ? 0
          : (i * 1031 + ((i * 17) ^ (i >>> 3))) & 65535
    if (bytes === 1) data[i] = v & 255
    else data.writeUInt16BE(v, 2 * i)
  }
  const format = bytes === 1 ? 'rgba8' : 'rgba16'
  const encoder = await createAvifFrameEncoder({ width, height, pixelFormat: format, options })
  for (let y = 0; y < height; y += blockHeight) {
    const rows = Math.min(height - y, blockHeight)
    await encoder.write({
      x: 0,
      y,
      width,
      height: rows,
      format,
      stride,
      data: data.subarray(y * stride, (y + rows) * stride),
    })
  }
  return encoder.finishFrame()
}

const checkSample = (data: Uint8Array, hash: Hash, alpha: boolean, bitDepth: number) => {
  const obus = parseAv1Obus(data)
  expect(obus.map((obu) => obu.type)).toEqual([av1ObuType.sequenceHeader, av1ObuType.frame])
  const [header, frame] = obus
  if (!header || !frame) throw new Error('Missing sequence or frame')
  const sequence = parseAv1SequenceHeader(header.payload)
  expect(sequence).toMatchObject({
    stillPicture: false,
    reducedStillPictureHeader: false,
    bitDepth,
    monochrome: alpha,
    operatingPoints: [{ level: 31 }],
  })
  expect(inspectAv1FrameHeader(sequence, frame.payload)).toEqual({ kind: 'key', showFrame: true })
  const decoded = decodeRestrictedAv1Intra(sequence, parseAv1FrameObus(sequence, obus))
  const bytes = bitDepth === 8 ? 1 : 2
  const row = Buffer.alloc(width * bytes)
  for (const [pixels, stride, w, h] of [
    [decoded.y, decoded.yStride, width, height],
    [decoded.u, decoded.chromaStride, decoded.chromaWidth, decoded.chromaHeight],
    [decoded.v, decoded.chromaStride, decoded.chromaWidth, decoded.chromaHeight],
  ] as const) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) row.writeUIntLE(pixels[y * stride + x] ?? 0, x * bytes, bytes)
      hash.update(row.subarray(0, w * bytes))
    }
    if (alpha) break
  }
  return header.payload
}

// FFmpeg 7.1.5 generated identical hashes with libdav1d and libaom-av1.
// For each track, prefix each sample with 0x12 0x00 to make a raw OBU stream.
// ffmpeg -f obu -c:v libdav1d -i track.obu -f rawvideo - | sha256sum
it.each([
  [
    { bitDepth: 8 },
    'b139fe3f11a5d1785ac9ab94085ef58b7f9a538f03e9e1930bc8df9fca7477b7',
    'a0a71fa48fa9955b05614b045f221b6b81e721dcd418f28d410b692f6a711428',
  ],
  [
    { bitDepth: 8, chromaSubsampling: '444', quality: 95, alpha: 71 },
    '7e59e11395037e3e3fc9b5d6a4ab8ddb34a9c518cb3abbeb407dae4aaee9f665',
    '132bce2584ca63f8a3f90f6a55ff172a39dcb48402e0a8dca9deeea46eb9ee69',
  ],
  [
    { bitDepth: 10, lossless: 'rgb' },
    '799a3a3dd31c8f5723e11cc98b655a9b82f38ea408645608ef9ab3cb8cd65708',
    'a5a7284cf71f3dd6d1fefa0f23be55b385d813fa333edb4bd94ca44e14490676',
  ],
  [
    { bitDepth: 12, chromaSubsampling: '444', quality: 95, alpha: 71 },
    '23884cd9ea07ab536055583a8b674ab601f65bff781be69082d90f774f745adc',
    '74e0cdf3655c9312103bcd8eb2b34193c2ee48edf66ede0eaafbecaea0b4f860',
  ],
  [
    { bitDepth: 12, lossless: true },
    '332437ca75c929250d70fc32fd584fe6adc25b0e992466b9f14c559380492f0f',
    'ece3761f422d43f50612dd1013f788df047ec10e73d23c3353e62430502a842c',
  ],
] as const)(
  'writes independent AV1 samples with stable headers and opaque alpha for %j',
  async (options, colorHash, alphaHash) => {
    const color = createHash('sha256'),
      alpha = createHash('sha256')
    let firstColor: Uint8Array | undefined, firstAlpha: Uint8Array | undefined
    for (let index = 0; index < 3; index++) {
      const result = await sample(options, index, 13)
      if (!result.alpha) throw new Error('Missing alpha track sample')
      const colorHeader = checkSample(result.color.bytes, color, false, options.bitDepth)
      const alphaHeader = checkSample(result.alpha.bytes, alpha, true, options.bitDepth)
      firstColor ??= colorHeader
      firstAlpha ??= alphaHeader
      expect(colorHeader).toEqual(firstColor)
      expect(alphaHeader).toEqual(firstAlpha)
      if (index === 1) {
        const whole = await sample(options, index, height)
        expect(whole.color.bytes).toEqual(result.color.bytes)
        expect(whole.alpha?.bytes).toEqual(result.alpha.bytes)
      }
    }
    expect(color.digest('hex')).toBe(colorHash)
    expect(alpha.digest('hex')).toBe(alphaHash)
  },
)

it('reserves alpha before accepting opaque RGBA rows unless flattened', async () => {
  const request = {
    width: 8,
    height: 8,
    pixelFormat: 'rgba8',
    limits: resolveLimits({ maxDecodedBytes: 255 }),
  } as const
  await expect(createAvifFrameEncoder({ ...request, options: {} })).rejects.toThrow(
    /alpha encoder working set/,
  )
  const encoder = await createAvifFrameEncoder({ ...request, options: { background: '#244868' } })
  await encoder.write({
    x: 0,
    y: 0,
    width: 8,
    height: 8,
    stride: 32,
    format: 'rgba8',
    data: new Uint8Array(256).fill(255),
  })
  const result = await encoder.finishFrame()
  expect(result.alpha).toBeUndefined()
  await expect(encoder.finishFrame()).rejects.toThrow(/already finished/)
})

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { crc32, deflateSync } from 'node:zlib'
import { PNG } from 'pngjs'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { createPngCodec, pngCodec } from '../src/codecs/png.ts'
import { createImageLibrary } from '../src/index.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { encodePngAnimation } from '../src/node-apng.ts'
import { nodeRuntime } from '../src/node-runtime.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { HostileSource } from './hostile-source.ts'
import { Image } from './image-library.ts'

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/apng/${name}.png`, import.meta.url))

const animation = async (data: Uint8Array) => {
  const decoder = await pngCodec.createAnimationDecoder?.(
    new HostileSource(data),
    defaultImageLimits,
  )
  if (!decoder) throw new Error('Missing PNG animation decoder')
  return decoder
}

// Full RGBA hashes from FFmpeg. See fixtures/apng/README.md.
const cases = [
  [
    'valid/10frame_gradient',
    0,
    [100, 100, 100, 100, 100, 100, 100, 100, 100, 100],
    '8185b42f64eeb20f9a17bd01a37dd21fec4042540d2c6bb451e65dac0fc35a78',
  ],
  [
    'valid/2frame_simple',
    0,
    [500, 500],
    'a0c194589ac142dd0e230f70a0fc44cb23d6dcb67853818f9812fb9f4fbc3d31',
  ],
  [
    'valid/3frame_rgb',
    0,
    [333, 333, 333],
    'bad87b1ebb04421e093dff97934708b3e825c4a43c9be41e72d01cff012e7742',
  ],
  [
    'valid/blend_over',
    0,
    [500, 500, 500],
    '53606ae9949cf19acb8766c9f61add3dfadd2eee63b83ca8edcb873976efac67',
  ],
  [
    'valid/blend_source',
    0,
    [500, 500, 500],
    '237da599eebffc22c68082071d00182becbb453f9062bcea21413307b11b6dd8',
  ],
  [
    'valid/default_is_first',
    0,
    [500, 500],
    '440aaf7f76c3b6325ea3bdfe07ee6c93bf8805c8790d5392f57ee2f7309f917e',
  ],
  [
    'valid/default_separate',
    0,
    [500, 500],
    '440aaf7f76c3b6325ea3bdfe07ee6c93bf8805c8790d5392f57ee2f7309f917e',
  ],
  [
    'valid/dispose_background',
    0,
    [500, 500, 500],
    'c4f986a80caa8d9877b070770d6984d788a9eb2f78bd47eea593628fd094e80c',
  ],
  [
    'valid/dispose_none',
    0,
    [500, 500, 500],
    '851365d00c0b871e91dff9d1680c97133d97bfc1f11d58e9c68db01274d869d8',
  ],
  [
    'valid/dispose_previous',
    0,
    [500, 500, 500],
    '851365d00c0b871e91dff9d1680c97133d97bfc1f11d58e9c68db01274d869d8',
  ],
  [
    'valid/fast_animation',
    0,
    [10, 10, 10],
    'bad87b1ebb04421e093dff97934708b3e825c4a43c9be41e72d01cff012e7742',
  ],
  [
    'valid/gray_8bit',
    0,
    [500, 500],
    '12467ef99798ef2655dc328e7586e60237ef23d4deb71e8ca7af44f4fd53d437',
  ],
  [
    'valid/loop_3times',
    3,
    [500, 500],
    '440aaf7f76c3b6325ea3bdfe07ee6c93bf8805c8790d5392f57ee2f7309f917e',
  ],
  [
    'valid/loop_infinite',
    0,
    [500, 500],
    '440aaf7f76c3b6325ea3bdfe07ee6c93bf8805c8790d5392f57ee2f7309f917e',
  ],
  [
    'valid/loop_once',
    1,
    [500, 500],
    '440aaf7f76c3b6325ea3bdfe07ee6c93bf8805c8790d5392f57ee2f7309f917e',
  ],
  [
    'valid/offset_frames',
    0,
    [500, 500, 500, 500, 500],
    '3c756da70e4c0274ec1d225862e41df0d2db632e6d0032ae5aa46e2983a04cac',
  ],
  [
    'valid/palette_8bit',
    0,
    [500, 500, 500],
    'bad87b1ebb04421e093dff97934708b3e825c4a43c9be41e72d01cff012e7742',
  ],
  [
    'valid/rgb_8bit',
    0,
    [500, 500],
    '440aaf7f76c3b6325ea3bdfe07ee6c93bf8805c8790d5392f57ee2f7309f917e',
  ],
  [
    'valid/rgba_8bit',
    0,
    [500, 500],
    'd946dc475bbd9b4dbc3bb129aee6cd244dc7b93e70e05f702593fef132d2b473',
  ],
  [
    'valid/single_frame',
    0,
    [0],
    'fec0f57de0b19bc7dacb5b0fc3de7b56fc68dfdbeeebc8f9f4c506bf6e821c77',
  ],
  [
    'valid/slow_animation',
    0,
    [2000, 2000, 2000],
    'bad87b1ebb04421e093dff97934708b3e825c4a43c9be41e72d01cff012e7742',
  ],
  [
    'valid/variable_delay',
    0,
    [100, 500, 1000],
    'bad87b1ebb04421e093dff97934708b3e825c4a43c9be41e72d01cff012e7742',
  ],
  [
    'edge/1x1_animated',
    0,
    [500, 500, 500],
    '66843ae5761077ba7eed93ef8377e8c050533757c00dcb37bf6e1d3e0f74868d',
  ],
  [
    'edge/many_frames',
    0,
    Array<number>(50).fill(50),
    '03fd16b6f778265c92a61a6f3b163fe11cf1d9238a7b65bcd535889f79dea57a',
  ],
  [
    'edge/zero_delay',
    0,
    [0, 0, 0],
    'bad87b1ebb04421e093dff97934708b3e825c4a43c9be41e72d01cff012e7742',
  ],
  [
    'invalid/zero_delay_den',
    0,
    [500, 500],
    '440aaf7f76c3b6325ea3bdfe07ee6c93bf8805c8790d5392f57ee2f7309f917e',
  ],
] as const

describe('APNG', () => {
  it.each(cases)('composites %s', async (name, loop, delays, digest) => {
    const bytes = fixture(name)
    const decoder = await animation(bytes)
    expect(decoder.loop).toBe(loop)
    expect(decoder.frameCount).toBe(delays.length)
    const pixels = createHash('sha256')
    const actual: number[] = []
    for await (const frame of decoder.frames()) {
      expect(frame.index).toBe(actual.length)
      actual.push(frame.durationMs)
      for await (const block of frame.decode()) pixels.update(block.data)
    }
    expect(actual).toEqual(delays)
    expect(pixels.digest('hex')).toBe(digest)
  })

  it.each(cases)(
    're-encodes %s with the original frame pixels and timing',
    async (name, loop, delays, digest) => {
      const bytes = await (await Image.open(fixture(name), { animated: true })).png().toBuffer()
      const decoder = await animation(bytes)
      expect(decoder.loop).toBe(loop)
      const pixels = createHash('sha256')
      const times: number[] = []
      for await (const frame of decoder.frames()) {
        times.push(frame.durationMs)
        for await (const block of frame.decode()) pixels.update(block.data)
      }
      expect(times).toEqual(delays)
      expect(pixels.digest('hex')).toBe(digest)
    },
  )

  it.each(['bad_sequence', 'frame_out_of_bounds', 'missing_actl', 'no_fdat', 'truncated_fdat'])(
    'rejects %s',
    async (name) => {
      const image = await Image.open(fixture(`invalid/${name}`), { animated: true })
      await expect(image.gif().toBuffer()).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    },
  )

  it('keeps a separate static poster out of the animation', async () => {
    const bytes = fixture('valid/default_separate')
    const pixel = async (frame?: number) => {
      const image = await Image.open(bytes, frame === undefined ? {} : { frame })
      return [...PNG.sync.read(await image.png().toBuffer()).data.subarray(0, 4)]
    }
    expect(await pixel()).toEqual([128, 128, 128, 255])
    expect(await pixel(0)).toEqual([255, 0, 0, 255])
    expect(await pixel(1)).toEqual([0, 0, 255, 255])
    await expect(pixel(2)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    const animated = await Image.open(bytes, { animated: true })
    const resized = await animated.resize({ width: 8 }).png().toBuffer()
    expect((await animation(resized)).frameCount).toBe(2)
    const still = PNG.sync.read(resized)
    expect(still.width).toBe(8)
    expect([...still.data.subarray(0, 4)]).toEqual([255, 0, 0, 255])
  })

  it.each(['loop_once', 'loop_3times', 'loop_infinite', 'variable_delay', 'offset_frames'])(
    'transcodes %s to animated GIF and lossless WebP',
    async (name) => {
      const bytes = fixture(`valid/${name}`)
      const source = await animation(bytes)
      const image = await Image.open(bytes, { animated: true })
      const expected: Uint8Array[] = []
      const delays: number[] = []
      for await (const frame of source.frames()) {
        delays.push(frame.durationMs)
        for await (const block of frame.decode()) expected.push(block.data)
      }
      for (const encoded of [
        await image.gif().toBuffer(),
        await image.webp({ lossless: true }).toBuffer(),
      ]) {
        const oracle = sharp(encoded, { animated: true })
        const meta = await oracle.metadata()
        expect(meta.pages).toBe(source.frameCount)
        expect(meta.loop).toBe(source.loop)
        expect(meta.delay).toEqual(delays)
        expect(await oracle.ensureAlpha().raw().toBuffer()).toEqual(Buffer.concat(expected))
      }
    },
  )

  it('applies crop and resize to each displayed frame and honors a loop override', async () => {
    const bytes = fixture('valid/offset_frames')
    const image = await Image.open(bytes, { animated: true })
    const output = await image
      .crop({ x: 0, y: 0, width: 4, height: 4 })
      .resize({ width: 8, kernel: 'nearest' })
      .gif({ loop: 2 })
      .toBuffer()
    const metadata = await sharp(output, { animated: true }).metadata()
    expect(metadata).toMatchObject({ width: 8, pageHeight: 8, pages: 5, loop: 3 })
    const crop = await (await Image.open(bytes, { frame: 1 }))
      .crop({ x: 0, y: 0, width: 2, height: 2 })
      .png()
      .toBuffer()
    expect([...PNG.sync.read(crop).data.subarray(0, 4)]).toEqual([255, 0, 0, 255])
  })

  it('enforces frame and canvas limits and observes cancellation', async () => {
    const bytes = fixture('valid/dispose_previous')
    for (const limits of [{ maxFrames: 2 }, { maxDecodedBytes: 270 }]) {
      const image = await Image.open(bytes, { animated: true, limits })
      await expect(image.gif().toBuffer()).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    }
    // Displaying frame zero needs no backup for a later PREVIOUS frame.
    const first = await Image.open(bytes, { frame: 0, limits: { maxDecodedBytes: 270 } })
    expect(PNG.sync.read(await first.png().toBuffer()).width).toBe(8)
    const abort = new AbortController()
    const frames = (await animation(bytes)).frames(abort.signal)[Symbol.asyncIterator]()
    await frames.next()
    abort.abort(new Error('stop'))
    await expect(frames.next()).rejects.toThrow('stop')
  })
})

// An interlaced one-pixel frame has just one nonempty Adam7 pass.
const chunk = (type: string, payload: Uint8Array) => {
  const bytes = Buffer.alloc(payload.length + 12)
  bytes.writeUInt32BE(payload.length)
  bytes.write(type, 4)
  bytes.set(payload, 8)
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4)
  return bytes
}
const u32 = (n: number) => {
  const result = Buffer.alloc(4)
  result.writeUInt32BE(n)
  return result
}
const control = (sequence: number, disposal = 0, blend = 0) =>
  chunk(
    'fcTL',
    Buffer.concat([
      u32(sequence),
      u32(1),
      u32(1),
      u32(0),
      u32(0),
      Buffer.from([0, 1, 0, 3, disposal, blend]),
    ]),
  )
const fd = (sequence: number, data: Uint8Array) =>
  chunk('fdAT', Buffer.concat([u32(sequence), data]))
const start = (count: number, depth = 8) => [
  fixture('valid/default_separate').subarray(0, 8),
  chunk('IHDR', Buffer.concat([u32(1), u32(1), Buffer.from([depth, 6, 0, 0, 1])])),
  chunk('acTL', Buffer.concat([u32(count), u32(0)])),
]
const end = chunk('IEND', Buffer.alloc(0))
const rgba = (...bytes: number[]) => deflateSync(Buffer.from([0, ...bytes]))

it.each([8, 16])('blends %i-bit linear APNG frames before rendering to sRGB', async (depth) => {
  const pixel = (v: number, alpha: number) =>
    rgba(...[v, v, v, alpha].flatMap((n) => (depth === 8 ? [n] : [n, n])))
  const linear = chunk('cICP', Uint8Array.of(1, 8, 0, 1))
  const input = Buffer.concat([
    ...start(3, depth),
    linear,
    control(0),
    chunk('IDAT', pixel(0, 255)),
    control(1, 0, 1),
    fd(2, pixel(255, 128)),
    control(3, 0, 1),
    fd(4, pixel(0, 128)),
    end,
  ])
  const selected = await Image.open(input, { frame: 1 })
  const native = await selected.png().toBuffer()
  expect(native.includes(linear)).toBe(true)
  expect([...PNG.sync.read(native).data]).toEqual([128, 128, 128, 255])
  const direct = await selected.webp({ lossless: true }).toBuffer()
  expect([...(await (await Image.open(direct)).toRaw()).data]).toEqual([188, 188, 188, 255])
  const frames = await Image.open(input, { animated: true })
  const animated = await frames.webp({ lossless: true }).toBuffer()
  const converted = await (await Image.open(input, { animated: true, colorOutput: 'srgb' }))
    .png()
    .toBuffer()
  expect(converted.includes(linear)).toBe(false)
  // Rendering frame 1 must leave the linear samples in the canvas for frame 2.
  for (const [frame, value] of [0, 188, 137].entries()) {
    for (const bytes of [animated, converted]) {
      const image = await Image.open(bytes, { frame })
      expect([...(await image.toRaw({ format: 'rgba8' })).data]).toEqual([value, value, value, 255])
    }
  }
})

it('applies the inflated padding allowance separately to each APNG frame', async () => {
  const input = Buffer.concat([
    ...start(2),
    control(0),
    chunk('IDAT', rgba(255, 0, 0, 255, 11)),
    control(1),
    fd(2, rgba(0, 255, 0, 255, 22, 33)),
    end,
  ])
  for (const selection of [{ frame: 1 }, { animated: true }]) {
    const images = createImageLibrary([createPngCodec({ maxExtraInflatedBytes: 2 })])
    const output = await (await images.open(input, selection)).png().toBuffer()
    const last = await Image.open(output, { frame: 'animated' in selection ? 1 : 0 })
    expect([...(await last.toRaw({ format: 'rgba8' })).data]).toEqual([0, 255, 0, 255])
    const restricted = createImageLibrary([createPngCodec({ maxExtraInflatedBytes: 1 })])
    const image = await restricted.open(input, selection)
    await expect(image.png().toBuffer()).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  }
})

it('restores the prior pixel before blending a split fdAT over partial alpha', async () => {
  const blue = rgba(0, 0, 255, 128)
  const input = Buffer.concat([
    ...start(3),
    control(0),
    chunk('IDAT', rgba(255, 0, 0, 128)),
    control(1, 2),
    fd(2, rgba(0, 255, 0, 255)),
    control(3, 0, 1),
    fd(4, blue.subarray(0, 3)),
    fd(5, blue.subarray(3)),
    end,
  ])
  const decoder = await animation(input)
  const colors: number[][] = []
  for await (const frame of decoder.frames()) {
    expect(frame.durationMs).toBeCloseTo(1000 / 3)
    for await (const block of frame.decode()) colors.push([...block.data])
  }
  expect(colors).toEqual([
    [255, 0, 0, 128],
    [0, 255, 0, 255],
    [85, 0, 170, 192],
  ])
  const selected = await (await Image.open(input, { frame: 2 })).png().toBuffer()
  expect([...PNG.sync.read(selected).data]).toEqual(colors[2])
})

it('blends a selected 16-bit frame without rounding alpha to eight bits', async () => {
  const input = Buffer.concat([
    ...start(2, 16),
    control(0),
    chunk('IDAT', rgba(255, 255, 0, 0, 0, 0, 255, 255)),
    control(1, 0, 1),
    fd(2, rgba(0, 0, 0, 0, 255, 255, 0x12, 0x34)),
    end,
  ])
  const selected = await pngCodec.createDecoder?.(new HostileSource(input), defaultImageLimits, {
    frame: 1,
  })
  if (!selected) throw new Error('Missing frame decoder')
  const pixel: number[] = []
  for await (const block of selected.decode()) pixel.push(...block.data)
  // Blue at 0x1234 alpha over opaque red leaves 0xffff - 0x1234 red.
  expect(pixel).toEqual([0xed, 0xcb, 0, 0, 0x12, 0x34, 255, 255])
})

it('preserves 16-bit samples and uses the animation instead of a separate poster for a one-frame APNG', async () => {
  const pixel = [0x12, 0x34, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef]
  const input = Buffer.concat([
    ...start(1, 16),
    chunk('IDAT', rgba(0, 0, 0, 0, 0, 0, 0, 0)),
    control(0),
    fd(1, rgba(...pixel)),
    end,
  ])
  const decoder = await animation(input)
  expect(decoder.pixelFormat).toBe('rgba16')
  for await (const frame of decoder.frames()) {
    for await (const block of frame.decode()) expect([...block.data]).toEqual(pixel)
  }
  const output = await (await Image.open(input, { animated: true })).png().toBuffer()
  expect(output[24]).toBe(16)
  const roundtrip = await animation(output)
  for await (const frame of roundtrip.frames()) {
    expect(frame.durationMs).toBeCloseTo(1000 / 3)
    for await (const block of frame.decode()) expect([...block.data]).toEqual(pixel)
  }
  expect([...PNG.sync.read(output).data]).toEqual([18, 69, 137, 205])
})

it('checks fdAT CRCs, operations, and the default frame rectangle', async () => {
  const data = fd(1, rgba(1, 2, 3, 4))
  const damaged = Buffer.from(data)
  damaged[12] = 0
  const poster = chunk('IDAT', rgba(0, 0, 0, 0))
  const wide = start(1)
  wide[1] = chunk('IHDR', Buffer.concat([u32(2), u32(1), Buffer.from([8, 6, 0, 0, 0])]))
  for (const parts of [
    [...start(1), poster, control(0), damaged, end],
    [...start(1), poster, control(0, 3), data, end],
    [...start(1), poster, control(0, 0, 2), data, end],
    [...start(1), control(0), poster, data, end],
    [...start(1), poster, control(0), end],
    [...wide, control(0), poster, end],
  ]) {
    await expect(animation(Buffer.concat(parts))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  }
})

it('allows frame zero on a still PNG and rejects a nonexistent frame', async () => {
  const still = await (await Image.open(fixture('valid/default_separate'))).png().toBuffer()
  const image = await Image.open(still, { frame: 1 })
  await expect(image.metadata()).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  await expect(image.png().toBuffer()).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  const single = await (await Image.open(still, { frame: 0 })).png().toBuffer()
  expect(PNG.sync.read(single).data).toEqual(PNG.sync.read(still).data)
})

it('keeps the still pipeline for ordinary PNGs opened with animated enabled', async () => {
  const bytes = await (await Image.open(fixture('valid/default_separate'), { frame: 0 }))
    .png()
    .toBuffer()
  const still = await Image.open(bytes)
  const auto = await Image.open(bytes, { animated: true })
  expect(await auto.webp({ lossless: true }).toBuffer()).toEqual(
    await still.webp({ lossless: true }).toBuffer(),
  )
  expect(await auto.grayscale().gif().toBuffer()).toEqual(await still.grayscale().gif().toBuffer())
})

it('validates the separate poster and animation control checksums before displaying frames', async () => {
  for (const type of ['acTL', 'fcTL', 'IDAT', 'fdAT']) {
    const damaged = fixture('valid/default_separate')
    const offset = damaged.indexOf(type) + 4
    damaged[offset] = (damaged[offset] ?? 0) ^ 1
    await expect(animation(damaged)).rejects.toThrow(/checksum/)
  }
})

it('keeps animation decoding and selection available with an explicit PNG accelerator', async () => {
  const { createWasmPngAccelerator } = await import('../src/accelerator-entries/wasm-png-node.ts')
  const accelerated = createWasmPngAccelerator().accelerate(pngCodec)
  const bytes = fixture('valid/offset_frames')
  const decoder = await accelerated.createAnimationDecoder?.(
    new HostileSource(bytes),
    defaultImageLimits,
  )
  if (!decoder) throw new Error('Missing animation decoder')
  const pixels = createHash('sha256')
  for await (const frame of decoder.frames()) {
    for await (const block of frame.decode()) pixels.update(block.data)
  }
  expect(pixels.digest('hex')).toBe(cases.find(([name]) => name === 'valid/offset_frames')?.[3])
  const last = await accelerated.createDecoder?.(new HostileSource(bytes), defaultImageLimits, {
    frame: 4,
  })
  if (!last) throw new Error('Missing frame decoder')
  const expected = PNG.sync.read(await (await Image.open(bytes, { frame: 4 })).png().toBuffer())
  for await (const block of last.decode()) expect(expected.data.equals(block.data)).toBe(true)
})

describe('encodePngAnimation', () => {
  const options = { width: 2, height: 1, frameCount: 3, loop: 1 }
  const pixels = [255, 0, 0, 128, 0, 0, 0, 0]
  const frame = { data: Uint8Array.from(pixels), durationMs: 45 }
  const collect = async (chunks: AsyncIterable<Uint8Array>) => {
    const output: Uint8Array[] = []
    for await (const chunk of chunks) output.push(chunk)
    return Buffer.concat(output)
  }

  it('pulls one canvas at a time and preserves duplicate frames, alpha, timing and play count', async () => {
    let pulled = 0
    async function* frames() {
      const data = new Uint8ClampedArray(10).subarray(1, 9)
      data.set(pixels)
      pulled++
      yield { data, durationMs: 1000 / 3 }
      pulled++
      yield { data, durationMs: 50 }
      pulled++
      data.fill(0)
      yield { data, durationMs: 75 }
    }
    const chunks = encodePngAnimation(frames(), options)
    const first = await chunks.next()
    if (first.done) throw new Error('Missing PNG signature')
    expect(pulled).toBe(1)
    const bytes = Buffer.concat([first.value, await collect(chunks)])
    expect([...PNG.sync.read(bytes).data]).toEqual(pixels)
    const decoder = await animation(bytes)
    expect(decoder.loop).toBe(1)
    const delays: number[] = []
    for await (const item of decoder.frames()) {
      delays.push(item.durationMs)
      for await (const block of item.decode())
        expect([...block.data]).toEqual(item.index === 2 ? Array(8).fill(0) : pixels)
    }
    expect(delays).toEqual([1000 / 3, 50, 75])
  })

  it('requires the declared number of complete frames and valid timing', async () => {
    const once = { ...options, frameCount: 1 }
    for (const frames of [
      [],
      [frame, frame],
      [{ ...frame, data: new Uint8Array(7) }],
      [{ ...frame, durationMs: -1 }],
    ]) {
      await expect(collect(encodePngAnimation(frames, once))).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      })
    }
    await expect(collect(encodePngAnimation([frame], { ...once, loop: -1 }))).rejects.toMatchObject(
      { code: 'INVALID_INPUT' },
    )
  })

  it('checks limits before pulling and closes the producer on cancellation', async () => {
    let pulled = 0
    let closed = false
    function* frames() {
      try {
        for (let i = 0; i < 3; i++) {
          pulled++
          yield frame
        }
      } finally {
        closed = true
      }
    }
    for (const limits of [{ maxFrames: 2 }, { maxInputBytes: 7 }, { maxDecodedBytes: 7 }]) {
      await expect(
        collect(encodePngAnimation(frames(), { ...options, limits })),
      ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    }
    expect(pulled).toBe(0)
    const controller = new AbortController()
    const output = encodePngAnimation(frames(), { ...options, signal: controller.signal })
    await output.next()
    controller.abort()
    await expect(output.next()).rejects.toMatchObject({ name: 'AbortError' })
    expect(closed).toBe(true)
    expect(pulled).toBe(1)
  })

  it('closes the frame producer when a consumer stops reading', async () => {
    let closed = false
    async function* frames() {
      try {
        yield frame
        throw new Error('Consumer requested another frame')
      } finally {
        closed = true
      }
    }
    for await (const chunk of encodePngAnimation(frames(), options)) {
      expect(chunk.byteLength).toBeGreaterThan(0)
      break
    }
    expect(closed).toBe(true)
  })
})

it.each(['gray8', 'gray16', 'rgb8', 'rgb16', 'rgba8', 'rgba16'] as const)(
  'writes %s APNG frames with padded strides',
  async (pixelFormat) => {
    const sink = new Uint8ArraySink()
    const encoder = await pngCodec.createAnimationEncoder?.(sink, {
      width: 3,
      height: 2,
      frameCount: 2,
      options: {},
      pixelFormat,
      runtime: nodeRuntime,
    })
    if (!encoder) throw new Error('Missing PNG animation encoder')
    const channels = pixelFormat.startsWith('gray') ? 1 : pixelFormat.startsWith('rgba') ? 4 : 3
    const deep = pixelFormat.endsWith('16')
    const bpp = channels * (deep ? 2 : 1)
    const stride = bpp * 3 + 4
    const data = new Uint8Array(stride * 2)
    for (const n of [0, 1]) {
      data.fill(255, stride + 2 * bpp, stride + (2 + n) * bpp)
      const frame = await encoder.frame({ durationMs: 20 })
      await frame.write({ x: 0, y: 0, width: 3, height: 2, stride, format: pixelFormat, data })
      await frame.finish()
    }
    await encoder.finish()
    const bytes = sink.toUint8Array()
    expect(bytes[24]).toBe(deep ? 16 : 8)
    expect(bytes[25]).toBe(channels === 1 ? 0 : channels === 3 ? 2 : 6)
    const png = await (await Image.open(bytes, { frame: 1 })).png().toBuffer()
    expect([...PNG.sync.read(png).data.subarray(-8)]).toEqual([
      0,
      0,
      0,
      channels === 4 ? 0 : 255,
      255,
      255,
      255,
      255,
    ])
  },
)

it('rejects incomplete APNG output and invalid frame rows', async () => {
  const sink = new Uint8ArraySink()
  const request = {
    width: 3,
    height: 2,
    pixelFormat: 'rgba8',
    options: {},
    runtime: nodeRuntime,
  } as const
  const create = pngCodec.createAnimationEncoder
  if (!create) throw new Error('Missing PNG animation encoder')
  await expect(create(sink, request)).rejects.toThrow(/frame count/)
  expect(sink.toUint8Array()).toHaveLength(0)
  const encoder = await create(sink, { ...request, frameCount: 2 })
  const frame = await encoder.frame({ durationMs: 20 })
  await expect(
    frame.write({
      format: 'rgba8',
      x: 0,
      y: 1,
      width: 3,
      height: 1,
      stride: 12,
      data: new Uint8Array(12),
    }),
  ).rejects.toThrow(/ordered/)
  await expect(frame.finish()).rejects.toThrow(/Incomplete/)
  await expect(encoder.finish()).rejects.toThrow(/Incomplete/)
})

import sharp from 'sharp'
import { describe, expect, it, vi } from 'vitest'
import { jpegCodec } from '../src/codecs/jpeg.ts'
import { pngCodec } from '../src/codecs/png.ts'
import { explainImage } from '../src/evidence.ts'
import { createImageLibrary } from '../src/index.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { encodeWithBudget, explainVariants, variants } from '../src/variants.ts'

import { jpegWithExifOrientation } from './helpers/jpegxl-untagged-input.ts'

const images = createImageLibrary([jpegCodec, pngCodec])
const budget = { maxWorkingBytes: 64 * 1024 * 1024 }
const fixture = (progressive = false) =>
  sharp(
    Uint8Array.from({ length: 320 * 240 * 3 }, (_, i) => (i * 17) ^ (i >>> 5)),
    { raw: { width: 320, height: 240, channels: 3 } },
  )
    .jpeg({ progressive })
    .toBuffer()

describe('JPEG working memory', () => {
  it.each([false, true])(
    'plans and enforces the exact pass boundary, progressive=%s',
    async (progressive) => {
      const image = await images.open(await fixture(progressive))
      const request = image.resize({ width: 80 }).jpeg()
      const plan = await explainImage(request, budget)
      const memory = plan.workingMemory
      if (!memory) throw new Error('missing budget')
      expect(memory.fits).toBe(true)
      expect(memory.requiredBytes).toBe(memory.buffers.reduce((n, b) => n + b.bytes, 0))
      expect(memory.buffers.some((b) => b.kind === 'coefficients')).toBe(progressive)
      expect((await explainImage(request)).workingMemory).toBeUndefined()
      const exact = { maxWorkingBytes: memory.requiredBytes }
      expect(await encodeWithBudget(request, exact)).toEqual(await request.toBuffer())
      const short = { maxWorkingBytes: memory.requiredBytes - 1 }
      expect((await explainImage(request, short)).workingMemory?.fits).toBe(false)
      await expect(encodeWithBudget(request, short)).rejects.toMatchObject({
        code: 'LIMIT_EXCEEDED',
      })
      const sink = new Uint8ArraySink()
      const streamed = await explainImage(request, { ...short, destination: 'sink' })
      expect(streamed.workingMemory?.fits).toBe(true)
      expect(streamed.workingMemory?.buffers.some((b) => b.kind === 'collection')).toBe(false)
      expect(await encodeWithBudget(request, { ...short, sink })).toBeUndefined()
      expect(Buffer.from(sink.toUint8Array())).toEqual(await request.toBuffer())
    },
  )

  it('counts a shared resize and decoder once, then splits and retains earlier results', async () => {
    const image = await images.open(await fixture(true))
    const requests = {
      a: { format: 'jpeg', width: 160 },
      b: { format: 'jpeg', width: 160, options: { quality: 93 } },
    } as const
    const shared = await explainVariants(image, requests, budget)
    expect(shared).toHaveLength(1)
    const memory = shared[0]?.workingMemory
    if (!memory) throw new Error('missing budget')
    for (const kind of ['decoder', 'coefficients', 'decode-bands', 'filters', 'queued-rows']) {
      expect(memory.buffers.filter((b) => b.kind === kind)).toEqual([
        expect.objectContaining({ outputs: ['a', 'b'] }),
      ])
    }
    expect(memory.buffers.filter((b) => b.kind === 'encoder')).toHaveLength(2)
    const tight = { maxWorkingBytes: memory.requiredBytes - 1 }
    const split = await explainVariants(image, requests, tight)
    expect(split.map((p) => p.reason)).toEqual(['initial', 'working-memory'])
    expect(split.every((p) => p.workingMemory?.fits)).toBe(true)
    expect(split[1]?.workingMemory?.buffers.some((b) => b.kind === 'previous-outputs')).toBe(true)
    expect(await variants(image, requests, tight)).toEqual(await variants(image, requests))
  })

  it('rejects an impossible later pass before opening an earlier sink', async () => {
    const image = await images.open(await fixture())
    const sink = new Uint8ArraySink()
    const write = vi.spyOn(sink, 'write')
    const close = vi.spyOn(sink, 'close')
    const abort = vi.spyOn(sink, 'abort')
    const requests = {
      small: { width: 80, format: 'jpeg', sink },
      large: { width: 3000, format: 'jpeg' },
    } as const
    const plan = await explainVariants(image, requests, budget)
    expect(plan.map((pass) => pass.workingMemory?.fits)).toEqual([true, false])
    await expect(variants(image, requests, budget)).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
    expect(write).not.toHaveBeenCalled()
    expect(close).not.toHaveBeenCalled()
    expect(abort).not.toHaveBeenCalled()
  })

  it('inspects progressive headers without decoding unsupported or truncated scan data', async () => {
    const bytes = await fixture(true)
    const frame = bytes.indexOf(Buffer.from([255, 194]))
    expect(frame).toBeGreaterThan(1)
    const input = bytes.subarray(0, frame + 2 + bytes.readUInt16BE(frame + 2))
    const image = await images.open(input)
    const request = image.resize({ width: 160 }).jpeg()
    const plan = await explainImage(request, budget)
    expect(plan.io.pixelDecode).toBe(false)
    expect(plan.workingMemory?.buffers.some((b) => b.kind === 'coefficients')).toBe(true)
    await expect(
      encodeWithBudget(request, { maxWorkingBytes: 2 * 1024 * 1024 }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    await expect(encodeWithBudget(request, budget)).rejects.toMatchObject({
      code: 'TRUNCATED_INPUT',
    })
  })

  it('declines a large progressive frame at 64 MiB before reading entropy', async () => {
    const bytes = await fixture(true)
    const frame = bytes.indexOf(Buffer.from([255, 194]))
    expect(frame).toBeGreaterThan(1)
    const input = bytes.subarray(0, frame + 2 + bytes.readUInt16BE(frame + 2))
    input.writeUInt16BE(10000, frame + 5)
    input.writeUInt16BE(10000, frame + 7)
    const source = await images.open(input)
    const request = source.resize({ width: 64, kernel: 'nearest' }).jpeg()
    const plan = await explainImage(request, budget)
    expect(plan.workingMemory?.fits).toBe(false)
    expect(plan.memoryEstimate.decoderWorkingBytes).toBeGreaterThan(budget.maxWorkingBytes)
    await expect(encodeWithBudget(request, budget)).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
  })

  it('accounts for the oriented frame and optimized progressive output', async () => {
    const input = jpegWithExifOrientation(await fixture(), 6)
    const image = (await images.open(input)).autoOrient()
    const request = image
      .resize({ width: 80, height: 75, fit: 'contain' })
      .jpeg({ progressive: true, optimize: true })
    const plan = await explainImage(request, budget)
    expect(plan.orientation).toBe(6)
    expect(
      plan.workingMemory?.buffers.find((b) => b.kind === 'orientation')?.bytes,
    ).toBeGreaterThanOrEqual(320 * 240 * 3)
    expect(await encodeWithBudget(request, budget)).toEqual(await request.toBuffer())
  })

  it('reserves the enlarged orientation store before opening a JPEG sink', async () => {
    const bytes = await images.create({ width: 16, height: 16 }).jpeg().toBuffer()
    const image = (await images.open(jpegWithExifOrientation(bytes, 6))).autoOrient()
    const resize = { width: 1920, height: 1920, fit: 'fill', kernel: 'bilinear' } as const
    const request = image.resize(resize).jpeg()
    const tight = { maxWorkingBytes: 6 * 1024 * 1024 }
    const sink = new Uint8ArraySink()
    const write = vi.spyOn(sink, 'write')
    const plan = await explainImage(request, { ...tight, destination: 'sink' })
    const memory = plan.workingMemory
    expect(memory?.fits).toBe(false)
    expect(memory?.buffers.find((b) => b.kind === 'orientation')?.bytes).toBeGreaterThanOrEqual(
      resize.width * resize.height * 3,
    )
    const requests = { large: { ...resize, format: 'jpeg', sink } } as const
    const passes = await explainVariants(image, requests, tight)
    expect(passes[0]?.workingMemory?.requiredBytes).toBe(memory?.requiredBytes)
    await expect(encodeWithBudget(request, { ...tight, sink })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
    await expect(variants(image, requests, tight)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    expect(write).not.toHaveBeenCalled()
  })

  it('budgets a transposed resize before orientation using the resized axes', async () => {
    const image = (await images.open(jpegWithExifOrientation(await fixture(), 6))).autoOrient()
    const request = image.resize({ width: 40, height: 300, fit: 'fill', kernel: 'bilinear' }).jpeg()
    const plan = await explainImage(request, budget)
    expect(plan.remainingStages).toEqual(['resize', 'autoOrient'])
    const memory = plan.workingMemory
    expect(memory?.buffers.find((b) => b.kind === 'orientation')?.bytes).toBe(
      40 * 300 * 3 + 512 * 1024 + 2 * 40 * 32 * 3,
    )
    expect(await encodeWithBudget(request, budget)).toEqual(await request.toBuffer())
  })

  it('budgets paired RGB filters for each wide resize kernel', async () => {
    const image = await images.open(await fixture())
    const requests = {
      lanczos: { width: 640, format: 'jpeg' },
      cubic: { width: 640, format: 'jpeg', kernel: 'cubic' },
      mitchell: { width: 640, format: 'jpeg', kernel: 'mitchell' },
      lanczos2: { width: 640, format: 'jpeg', kernel: 'lanczos2' },
    } as const
    const [pass] = await explainVariants(image, requests, budget)
    const rows = pass?.workingMemory?.buffers.filter((b) => b.kind === 'queued-rows')
    expect(rows).toHaveLength(4)
    expect(new Set(rows?.map((b) => b.bytes)).size).toBe(1)
  })

  it('fails closed for unknown allocations and invalid limits', async () => {
    const bytes = await fixture()
    const image = await images.open(bytes)
    const custom = await createImageLibrary([{ ...jpegCodec }]).open(bytes)
    const tagged = await images.open(await sharp(bytes).withIccProfile('srgb').jpeg().toBuffer())
    const png = await images.open(await sharp(bytes).png().toBuffer())
    for (const source of [image.keepExif(), image.grayscale(), custom, tagged, png]) {
      const request = source.resize({ width: 40 }).jpeg()
      await expect(explainImage(request, budget)).rejects.toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
      })
      await expect(encodeWithBudget(request, budget)).rejects.toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
      })
    }
    await expect(
      variants(image, { file: { format: 'png', width: 80 } }, budget),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    for (const maxWorkingBytes of [0, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      await expect(
        explainVariants(image, { a: { width: 16, format: 'jpeg' } }, { maxWorkingBytes }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
  })
})

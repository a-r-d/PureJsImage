import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { jpegxlCodec } from '../src/codecs/jpegxl.ts'
import { encodeJpegXlNative, inspectJpegXl } from '../src/jpegxl.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { MemorySource } from '../src/source.ts'
import frames from './fixtures/jpegxl/m8-sequence/newtons-cradle.frames.json' with { type: 'json' }

const fixture = async (file: string) =>
  new Uint8Array(await readFile(new URL(`./fixtures/jpegxl/${file}.jxl`, import.meta.url)))

const expectDefaultOutput = async (bytes: Uint8Array, format: string) => {
  const inspection = await inspectJpegXl(bytes)
  expect(inspection.expectedPixelFormat).toBe(format)
  expect(inspection.unsupportedFeatures).toEqual(['exact JPEG reconstruction'])
  const decoder = await jpegxlCodec.createDecoder?.(new MemorySource(bytes), defaultImageLimits)
  if (!decoder) throw new Error('Missing decoder')
  expect(inspection.expectedPixelFormat).toBe(decoder.pixelFormat)
  let outputBytes = 0
  for await (const block of decoder.decode()) {
    outputBytes += block.stride * block.height
    block.release?.()
  }
  expect(inspection.resourceEstimates.nativeSampleBytes).toBe(outputBytes)
}

describe('JPEG XL inspection support reporting', () => {
  it('reports supported Level 10 integer decoding without a spurious unsupported feature', async () => {
    const encoded = await encodeJpegXlNative({
      width: 3,
      height: 1,
      color: [{ data: Uint32Array.of(0, 32768, 65535), bitDepth: 16 }],
      codestreamLevel: 10,
    })
    const inspection = await inspectJpegXl(encoded)
    expect(inspection).toMatchObject({ level: 10, imageKind: 'static', frameCount: 1 })
    expect(inspection.unsupportedFeatures).toEqual(['exact JPEG reconstruction'])
    const decoder = await jpegxlCodec.createDecoder?.(new MemorySource(encoded), defaultImageLimits)
    if (!decoder) throw new Error('Missing decoder')
    const output = await decoder.decode()[Symbol.asyncIterator]().next()
    if (output.done) throw new Error('Missing row')
    expect(output.value.data).toEqual(Uint8Array.of(0, 0, 128, 0, 255, 255))
    output.value.release?.()
  })
  it('reports actual animation frame count and supports explicit displayed-frame selection', async () => {
    const bytes = await fixture('m8-sequence/newtons-cradle')
    const inspection = await inspectJpegXl(bytes)
    expect(inspection).toMatchObject({ imageKind: 'animation', frameCount: frames.length })
    expect(inspection.animation).toEqual({
      ticksPerSecondNumerator: 100,
      ticksPerSecondDenominator: 1,
      loops: 0,
      haveTimecodes: false,
    })
    expect(inspection.unsupportedFeatures).not.toContain('animation')
    const decoder = await jpegxlCodec.createDecoder?.(new MemorySource(bytes), defaultImageLimits, {
      frame: 0,
    })
    if (!decoder) throw new Error('Missing decoder')
    const iterator = decoder.decode()[Symbol.asyncIterator]()
    expect((await iterator.next()).done).toBe(false)
    await iterator.return?.(undefined)
  })
  it('distinguishes preview dimensions from the main image', async () => {
    const inspection = await inspectJpegXl(await fixture('m6-preview/embedded-preview'))
    expect(inspection).toMatchObject({
      width: 43,
      height: 35,
      preview: true,
      previewSize: { width: 333, height: 77 },
    })
    expect(inspection.animation).toBeUndefined()
  })

  it('describes named extra channels without implying ordinary depth decoding', async () => {
    const color = { data: Uint8Array.of(0, 1), bitDepth: 8 }
    const bytes = await encodeJpegXlNative({
      width: 2,
      height: 1,
      color: [color],
      extraChannels: [
        { ...color, type: 0, name: 'coverage', associatedAlpha: true },
        { type: 1, name: 'depth µm', dimShift: 1, bitDepth: 12, data: Uint16Array.of(45) },
      ],
    })
    const inspection = await inspectJpegXl(bytes)
    expect(inspection.previewSize).toBeUndefined()
    expect(inspection.extraChannels).toBe(2)
    expect(inspection.extraChannelInfo).toMatchObject([
      { index: 0, type: 0, name: 'coverage', associatedAlpha: true },
      { index: 1, type: 1, name: 'depth µm', dimShift: 1, bitDepth: { bits: 12 } },
    ])
    expect(inspection.unsupportedFeatures).toContain(
      'non-alpha extra channels require native channel extraction',
    )
    await expect(
      jpegxlCodec.createDecoder?.(new MemorySource(bytes), defaultImageLimits),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
  })

  it.each([
    ['m10-level10/lossless-pfm', 'rgbf32'],
    ['practical-float/gray16-alpha32-associated', 'rgbaf32'],
    ['gap-alpha/vardct-alpha-32-8-associated', 'rgbaf32'],
    ['cmyk-pipeline/cmyk12-associated-alpha32', 'rgba16'],
  ])('matches the decoded format and packed output bytes for %s', async (file, format) => {
    await expectDefaultOutput(await fixture(file), format)
  })

  it.each([
    [31, 'unsigned-integer', 'gray32'],
    [32, 'binary32', 'grayf32'],
  ] as const)('reports %i-bit Modular grayscale rows', async (bitDepth, sampleFormat, format) => {
    const bytes = await encodeJpegXlNative({
      width: 1,
      height: 1,
      color: [{ data: Uint32Array.of(1), bitDepth, sampleFormat }],
    })
    await expectDefaultOutput(bytes, format)
  })

  it('distinguishes wide opaque RGB from wide samples with alpha', async () => {
    const plane = { data: Uint32Array.of(12345), bitDepth: 24 }
    const input = { width: 1, height: 1, color: [plane, plane, plane] as const }
    await expectDefaultOutput(await encodeJpegXlNative(input), 'rgb32')
    await expectDefaultOutput(
      await encodeJpegXlNative({
        ...input,
        extraChannels: [{ ...plane, type: 0 }],
      }),
      'rgbaf32',
    )
  })
})

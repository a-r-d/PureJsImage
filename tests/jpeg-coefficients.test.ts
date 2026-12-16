import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parseCoefficientJpegSource } from '../src/codecs/jpeg-baseline.ts'
import { parseJpegCoefficientImage } from '../src/codecs/jpeg-coefficients.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { MemorySource } from '../src/source.ts'

const coefficientDigest = (
  components: readonly { readonly coefficients: Int16Array }[],
): string => {
  const hash = createHash('sha256')
  for (const { coefficients } of components) {
    hash.update(
      new Uint8Array(coefficients.buffer, coefficients.byteOffset, coefficients.byteLength),
    )
  }
  return hash.digest('hex')
}

const parseFixture = async (name: string) =>
  parseJpegCoefficientImage(
    new MemorySource(
      new Uint8Array(readFileSync(`benchmark/corpus/files/jpeg-reference/${name}.jpg`)),
    ),
    defaultImageLimits,
    16 * 1_024 * 1_024,
  )

describe('format-neutral JPEG coefficient model', () => {
  it.each([-1, 1])(
    'reads amplitude %i after an eight-bit AC code in every scan type',
    async (amplitude) => {
      // A single gray block. DC zero and AC end-of-block both use the code 0.
      // AC size one uses 10000000, so the sign bit follows the entire prefix.
      const scan = (start: number, end: number, approximation: number) =>
        Uint8Array.of(0xff, 0xda, 0, 8, 1, 1, 0, start, end, approximation)
      const ac = amplitude === 1 ? Uint8Array.of(0x80, 0xff, 0) : Uint8Array.of(0x80, 0x7f)
      for (const scans of [
        [scan(0, 63, 0), Uint8Array.of(0x40, amplitude === 1 ? 0x5f : 0x1f)],
        [scan(0, 0, 0), Uint8Array.of(0x7f), scan(1, 1, 0), ac],
        [
          scan(0, 0, 0),
          Uint8Array.of(0x7f),
          scan(1, 1, 1),
          Uint8Array.of(0x7f),
          scan(1, 1, 0x10),
          ac,
        ],
      ]) {
        const frame = scans.length === 2 ? 0xc0 : 0xc2
        const input = Buffer.concat([
          Uint8Array.of(0xff, 0xd8, 0xff, 0xdb, 0, 67, 0),
          new Uint8Array(64).fill(1),
          Uint8Array.of(0xff, frame, 0, 11, 8, 0, 8, 0, 8, 1, 1, 0x11, 0),
          Uint8Array.of(0xff, 0xc4, 0, 39),
          Uint8Array.of(0, 1, ...new Uint8Array(15), 0),
          Uint8Array.of(0x10, 1, ...new Uint8Array(6), 1, ...new Uint8Array(8), 0, 1),
          ...scans,
          Uint8Array.of(0xff, 0xd9),
        ])
        const parsed = await parseJpegCoefficientImage(
          new MemorySource(input),
          defaultImageLimits,
          1024,
        )
        const expected = new Int16Array(64)
        expected[1] = amplitude
        expect(parsed?.components[0]?.coefficients).toEqual(expected)
      }
    },
  )

  it('retains sequential coefficients, sampling, quantization, and scan selectors', async () => {
    const jpeg = await parseFixture('generated-sof1-8bit')
    expect(jpeg).toMatchObject({
      width: 37,
      height: 23,
      progressive: false,
      colorTransform: 'ycbcr',
      restartInterval: 0,
      coefficientBytes: 4_608,
      components: [
        { id: 1, horizontalSampling: 2, verticalSampling: 2, quantizationTable: 0 },
        { id: 2, horizontalSampling: 1, verticalSampling: 1, quantizationTable: 1 },
        { id: 3, horizontalSampling: 1, verticalSampling: 1, quantizationTable: 1 },
      ],
      scans: [
        {
          components: [
            { component: 0, id: 1, dcTable: 0, acTable: 0 },
            { component: 1, id: 2, dcTable: 1, acTable: 1 },
            { component: 2, id: 3, dcTable: 1, acTable: 1 },
          ],
          spectralStart: 0,
          spectralEnd: 63,
          successiveHigh: 0,
          successiveLow: 0,
        },
      ],
    })
    if (!jpeg) throw new Error('Sequential JPEG coefficient fixture was rejected')
    expect(coefficientDigest(jpeg.components)).toBe(
      'dee20e887dc359a196249129bfd7e2057adc35ebaa3cd3a5849c970d260430db',
    )
  })

  it('accumulates a progressive scan script to the same final quantized coefficients', async () => {
    const jpeg = await parseFixture('generated-progressive')
    if (!jpeg) throw new Error('Progressive JPEG coefficient fixture was rejected')

    expect(jpeg.progressive).toBe(true)
    expect(
      jpeg.scans.map(({ spectralStart, spectralEnd, successiveHigh, successiveLow }) => [
        spectralStart,
        spectralEnd,
        successiveHigh,
        successiveLow,
      ]),
    ).toEqual([
      [0, 0, 0, 1],
      [0, 0, 1, 0],
      [1, 63, 0, 1],
      [1, 63, 0, 0],
      [1, 63, 0, 0],
      [1, 63, 1, 0],
    ])
    expect(coefficientDigest(jpeg.components)).toBe(
      'dee20e887dc359a196249129bfd7e2057adc35ebaa3cd3a5849c970d260430db',
    )
  })

  it('retains only the progressive coefficients needed for thumbnail reconstruction', async () => {
    const input = readFileSync('benchmark/corpus/files/jpeg-reference/generated-progressive.jpg')
    // Six padded 4:2:0 MCUs with six blocks each, including the right and bottom edges.
    for (const scale of [1, 2, 4, 8] as const) {
      const jpeg = await parseCoefficientJpegSource(
        new MemorySource(input),
        () => {},
        true,
        defaultImageLimits.maxDecodedBytes,
        false,
        () => scale,
      )
      if (!jpeg) throw new Error('Progressive JPEG coefficient fixture was rejected')
      const retained = jpeg.components.reduce(
        (bytes, component) => bytes + component.coefficients.buffer.byteLength,
        0,
      )
      expect(retained).toBe(36 * (8 / scale) ** 2 * Int16Array.BYTES_PER_ELEMENT)
    }
  })

  it('fails before coefficient allocation exceeds its explicit budget', async () => {
    await expect(
      parseJpegCoefficientImage(
        new MemorySource(
          new Uint8Array(
            readFileSync('benchmark/corpus/files/jpeg-reference/generated-progressive.jpg'),
          ),
        ),
        defaultImageLimits,
        4_607,
      ),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })
})

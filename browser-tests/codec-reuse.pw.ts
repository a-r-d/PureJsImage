import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import sharp from 'sharp'
import { MemorySource } from '../src/source.ts'
import {
  restorePreviousGif,
  syntheticAnimatedGif,
  syntheticPhotoPng,
} from '../tests/helpers/animated-fixtures.ts'
import { decode } from '../tests/helpers/codec-reuse.ts'
import { paletteRows } from '../tests/helpers/indexed-png.ts'
import { loadBundles } from './load-bundles.ts'

declare const codecs: typeof import('../tests/helpers/codec-reuse.ts')
declare const avif: typeof import('../src/codecs/avif.ts')
declare const limits: typeof import('../src/limits.ts')
declare const sources: typeof import('../tests/hostile-source.ts')
declare const gif: typeof import('../src/codec-entries/gif.ts')
declare const browser: typeof import('../src/browser.ts')

test('selects GIF pixels restored from behind an opaque frame', async ({ page }) => {
  await loadBundles(page, { gif: 'src/codec-entries/gif.ts', browser: 'src/browser.ts' })
  const pixels = await page.evaluate(
    async (bytes) => {
      const library = browser.createImageLibrary([gif.gifCodec])
      const frame = await library.open(Uint8Array.from(bytes), { frame: 2 })
      return [...(await frame.toRaw({ format: 'rgba8' })).data]
    },
    [...restorePreviousGif()],
  )
  expect(pixels).toEqual([255, 0, 0, 255, 0, 0, 255, 255, 255, 0, 0, 255])
})

test('retains AVIF ICC bytes when NCLX is associated first', async ({ page }) => {
  await loadBundles(page, {
    avif: 'src/codecs/avif.ts',
    limits: 'src/limits.ts',
    sources: 'tests/hostile-source.ts',
  })
  const bytes = await readFile('benchmark/corpus/files/avif/libavif-paris-icc-exif-xmp.avif')
  const expected = (await sharp(bytes).metadata()).icc
  if (!expected) throw new Error('Missing fixture ICC profile')
  bytes.set([5, 4], bytes.indexOf('ipma') + 18)
  const result = await page.evaluate(
    async (data) => {
      const source = new sources.HostileSource(Uint8Array.from(data))
      const metadata = await avif.avifCodec.preservedMetadata?.(source, limits.defaultImageLimits)
      const { nclx } = await avif.inspectAvifBitstreams(source)
      return { matrix: nclx?.matrixCoefficients, profile: [...(metadata?.icc ?? [])] }
    },
    [...bytes],
  )
  expect(result).toEqual({ matrix: 6, profile: [...expected] })
})

test('decodes from reusable source views and honors the GIF input limit', async ({ page }) => {
  await loadBundles(page, { codecs: 'tests/helpers/codec-reuse.ts' })
  const png = paletteRows(13, 3, 3, true)
  const jpeg = await sharp(syntheticPhotoPng(64, 32)).jpeg({ quality: 95 }).toBuffer()
  const tiff = await sharp(syntheticPhotoPng(16, 8))
    .removeAlpha()
    .tiff({ compression: 'none' })
    .toBuffer()
  for (const [format, input] of [
    ['ico', await readFile('benchmark/corpus/files/ico-dib24-mask-96.ico')],
    ['png', png],
    ['jpeg', jpeg],
    ['tiff', tiff],
  ] as const) {
    const actual = await page.evaluate(
      ({ format, bytes }) => codecs.decode(format, codecs.reusedSource(Uint8Array.from(bytes))),
      { format, bytes: [...input] },
    )
    expect(actual).toEqual(await decode(format, new MemorySource(input)))
  }
  const limit = await page.evaluate(
    (bytes) => {
      try {
        codecs.openGifAnimation(Uint8Array.from(bytes), {
          limits: { maxInputBytes: bytes.length - 1 },
        })
      } catch (error) {
        if (error instanceof Error && 'code' in error) return error.code
        throw error
      }
    },
    [...syntheticAnimatedGif()],
  )
  expect(limit).toBe('LIMIT_EXCEEDED')
})

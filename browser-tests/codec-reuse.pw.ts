import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import sharp from 'sharp'
import { syntheticAnimatedGif, syntheticPhotoPng } from '../tests/helpers/animated-fixtures.ts'
import { decode } from '../tests/helpers/codec-reuse.ts'
import { paletteRows } from '../tests/helpers/indexed-png.ts'

declare const codecs: typeof import('../tests/helpers/codec-reuse.ts')

test('decodes from reusable source views and honors the GIF input limit', async ({ page }) => {
  const bundle = await build({
    entryPoints: ['tests/helpers/codec-reuse.ts'],
    bundle: true,
    platform: 'browser',
    format: 'iife',
    globalName: 'codecs',
    write: false,
  })
  const content = bundle.outputFiles[0]?.text
  if (!content) throw new Error('Missing codec bundle')
  await page.addScriptTag({ content })
  const png = paletteRows(13, 3, 3, true)
  const jpeg = await sharp(syntheticPhotoPng(64, 32)).jpeg({ quality: 95 }).toBuffer()
  for (const [format, input] of [
    ['png', png],
    ['jpeg', jpeg],
  ] as const) {
    const actual = await page.evaluate(
      async ({ format, bytes }) => {
        // Some typed array subclasses return views from slice().
        class SharedBytes extends Uint8Array<ArrayBuffer> {
          override slice(start?: number, end?: number) {
            return this.subarray(start, end)
          }
        }
        const scratch = new SharedBytes(new ArrayBuffer(bytes.length))
        return codecs.decode(format, Uint8Array.from(bytes), scratch)
      },
      { format, bytes: [...input] },
    )
    expect(actual).toEqual(await decode(format, input))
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

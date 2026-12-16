import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { loadBundles } from './load-bundles.ts'

declare const library: typeof import('../src/browser.ts')
declare const codecs: typeof import('../src/codec-entries/all.ts')
declare const rgba: typeof import('../src/rgba.ts')

test('renders linear PNG samples, raw overlays and hex backgrounds in display space', async ({
  page,
}) => {
  await loadBundles(page, {
    library: 'src/browser.ts',
    codecs: 'src/codec-entries/all.ts',
    rgba: 'src/rgba.ts',
  })
  const result = await page.evaluate(
    async (input) => {
      const images = library.createImageLibrary(codecs.allCodecs)
      const display = async (bytes: Uint8Array) => [
        ...(await (await images.open(bytes, { colorOutput: 'srgb' })).toRaw({ format: 'rgba8' }))
          .data,
      ]
      const source = await images.open(Uint8Array.from(input))
      const canvas = images.create({ width: 4, height: 2 })
      const overlay = canvas.composite(rgba.rawOverlay(await source.toRaw()))
      const flat = source.ensureAlpha(0).flatten({ background: '#808080' })
      return {
        expected: await display(Uint8Array.from(input)),
        bmp: await display(await source.bmp().toUint8Array()),
        qoi: await display(await source.qoi().toUint8Array()),
        raw: [...(await overlay.toRaw()).data],
        background: (await display(await flat.png().toUint8Array())).slice(0, 4),
      }
    },
    [...readFileSync('tests/fixtures/color/linear8.png')],
  )
  expect(result.bmp).toEqual(result.expected)
  expect(result.qoi).toEqual(result.expected)
  expect(result.raw).toEqual(result.expected)
  expect(result.background).toEqual([128, 128, 128, 255])
})

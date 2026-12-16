import { readFile } from 'node:fs/promises'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { previewJpegBytes, sampleRanking } from '../browser-tests/docs-preview.ts'
import { sample } from '../docs-astro/src/data/docs/catalog.ts'
import { compareJpegs } from '../examples/recipes/find-duplicate-images.ts'
import { jpegCodec } from '../src/codec-entries/jpeg.ts'
import { createImageLibrary } from '../src/index.ts'

it('matches the browser preview size and dimensions with the current JPEG codec', async () => {
  const images = createImageLibrary([jpegCodec])
  const photo = await images.open(`docs-astro/public${sample}`)
  const preview = await photo.autoOrient().resize({ width: 350 }).jpeg({ quality: 80 }).toBuffer()
  expect(preview.byteLength).toBe(previewJpegBytes)
  expect(await sharp(preview).metadata()).toMatchObject({ format: 'jpeg', width: 350, height: 216 })
})

it('matches the browser similarity demo on the guide screenshots', async () => {
  const first = await readFile('docs-astro/public/assets/readme/scientific-explorer.jpg')
  const second = await readFile(`docs-astro/public${sample}`)
  expect(await compareJpegs(first, second)).toEqual(sampleRanking)
})

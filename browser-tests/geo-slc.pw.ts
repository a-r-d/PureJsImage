import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { loadBundles } from './load-bundles.ts'
import { expectedSlc, iwStem } from '../tests/helpers/stripmap.ts'

declare const slc: typeof import('../tests/helpers/stripmap.ts')
test('reads LZW complex float samples across two annotated IW bursts', async ({ page }) => {
  const base = `tests/fixtures/iw-pair/${iwStem}`
  await page.goto('/')
  await loadBundles(page, { slc: 'tests/helpers/stripmap.ts' })
  const result = await page.evaluate(
    ({ xml, bytes }) => slc.checkIwPair(xml, Uint8Array.from(bytes)),
    { xml: readFileSync(`${base}.xml`, 'utf8'), bytes: Array.from(readFileSync(`${base}.tiff`)) },
  )
  expect(result.samples).toEqual([
    -2.5, 26.25, -1.5, 23.25, -0.5, 20.25, 3.5, 8.25, 4.5, 5.25, 5.5, 2.25,
  ])
})
test('returns raw complex pairs from both stripmap polarizations', async ({ page }) => {
  await page.goto('/')
  await loadBundles(page, { slc: 'tests/helpers/stripmap.ts' })
  const read = (name: string) =>
    readFileSync(`tests/fixtures/scientific-containers/synthetic.SAFE/${name}`, 'utf8')
  for (const little of [true, false]) {
    const values = await page.evaluate(
      ({ manifest, annotation, little }) =>
        slc.checkSlc(slc.stripmap(manifest, annotation, little)),
      { manifest: read('manifest.safe'), annotation: read('annotation/s1a-iw-grd-vv.xml'), little },
    )
    expect(values).toEqual(expectedSlc)
  }
})

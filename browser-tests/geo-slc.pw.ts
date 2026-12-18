import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { loadBundles } from './load-bundles.ts'
import { expectedSlc } from '../tests/helpers/stripmap.ts'

declare const slc: typeof import('../tests/helpers/stripmap.ts')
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

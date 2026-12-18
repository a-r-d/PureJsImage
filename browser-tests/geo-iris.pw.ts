import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from '@playwright/test'
import { irisFixture } from '../tests/helpers/iris.ts'
import { irisReferences } from '../tests/helpers/iris-oracle.ts'
import { loadBundles } from './load-bundles.ts'

declare const oracle: typeof import('../tests/helpers/iris-oracle.ts')
const corpus = process.env.PUREJSIMAGE_CORPUS
for (const ref of irisReferences) {
  const control = ref === irisReferences[1]
  if (!control && !corpus) continue
  test(`reads IRIS CAPPI ${control ? 'byte codes' : 'pinned radar plane'} and bounded windows from a Blob`, async ({
    page,
  }) => {
    await page.goto('/')
    await loadBundles(page, { oracle: 'tests/helpers/iris-oracle.ts' })
    const bytes = control
      ? irisFixture()
      : readFileSync(
          resolve(corpus ?? '', '.cache/blobs/sha256', ref.source.slice(0, 2), ref.source),
        )
    await page.evaluate(
      async ({ data, ref }) => {
        await oracle.checkIris(new Blob([Uint8Array.from(data)]), ref)
      },
      { data: Array.from(bytes), ref },
    )
  })
}

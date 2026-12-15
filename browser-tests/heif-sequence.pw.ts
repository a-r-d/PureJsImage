import { expect, test } from '@playwright/test'
import { heifSequence, heifUncompressedPreview } from '../tests/fixtures/heif-sequence.ts'
import { sampledSrgbProfile } from '../tests/icc-fixtures.ts'
import { loadBundles } from './load-bundles.ts'

declare const heif: typeof import('../tests/helpers/heif-sequence-metadata.ts')

test('retains HEIF sequence and thumbnail metadata across source buffer reuse', async ({
  page,
}) => {
  await loadBundles(page, { heif: 'tests/helpers/heif-sequence-metadata.ts' })
  const icc = sampledSrgbProfile()
  const actual = await page.evaluate(
    (bytes) => heif.sequenceMetadata(Uint8Array.from(bytes)),
    [...heifSequence({ icc })],
  )
  expect(actual).toEqual({ icc: [...icc], nalTypes: [32, 33, 34] })
  const preview = await page.evaluate(
    (bytes) => heif.thumbnailPixel(Uint8Array.from(bytes)),
    [...heifUncompressedPreview()],
  )
  expect(preview).toEqual([255, 0, 0, 255])
})

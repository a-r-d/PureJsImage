import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { loadBundles } from './load-bundles.ts'
declare const sources: typeof import('../src/source.ts')
declare const weather: typeof import('../src/scientific/readers/grib2.ts')

test('reads a cropped GRIB2 forecast with second-order spatial differencing', async ({ page }) => {
  await loadBundles(page, { sources: 'src/source.ts', weather: 'src/scientific/readers/grib2.ts' })
  const bytes = readFileSync('tests/fixtures/scientific-containers/order2.grib2')
  const result = await page.evaluate(async (input) => {
    const source = new sources.BlobSource(new Blob([Uint8Array.from(input)]))
    const doc = await weather.grib2Reader.open({ primary: { id: 'forecast', source } })
    const ds = await doc.openDataset('field/0')
    const values: number[] = []
    for await (const b of ds.readPlane({
      displayAxes: ['longitude', 'latitude'],
      fixedIndices: [],
      x: 2,
      y: 1,
      width: 3,
      height: 2,
    })) {
      const v = new DataView(b.data.buffer, b.data.byteOffset, b.data.length)
      for (let j = 0; j < b.height; j++)
        for (let i = 0; i < b.width; i++) values.push(v.getFloat64(j * b.stride + i * 8))
      b.release?.()
    }
    return values
  }, Array.from(bytes))
  expect(result).toEqual([24, 25, 27, 23, 22, 27])
})

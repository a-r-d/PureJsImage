import { expect, test } from '@playwright/test'
import { terrainExamples } from '../tests/helpers/terrain-grids.ts'
import { loadBundles } from './load-bundles.ts'

declare const sources: typeof import('../src/source.ts')
declare const terrain: typeof import('../src/geo/readers/all.ts')

test('opens the terrain reader set from Blobs and reads asymmetric crops', async ({ page }) => {
  await loadBundles(page, { sources: 'src/source.ts', terrain: 'src/geo/readers/all.ts' })
  for (const { id, name, bytes, expected } of terrainExamples) {
    const result = await page.evaluate(
      async ({ id, name, input }) => {
        const source = new sources.BlobSource(new Blob([Uint8Array.from(input)]))
        const context = { primary: { id: 'browser', name, source } }
        const reader = terrain.geoReaders.find((r) => r.descriptor.id === `purejsimage/geo/${id}`)
        if (!reader || !(await reader.probe(context)).confidence)
          throw Error(`No terrain reader for ${name}`)
        const doc = await reader.open(context)
        try {
          const ds = await doc.openDataset('grid')
          const view = ds.createView({
            spatialDimensions: ['x', 'y'],
            nonSpatial: [],
            sourceBands: [0],
            levelId: ds.descriptor.primaryLevelId,
          })
          const out: number[] = []
          for await (const tile of view.readPixelRegion({
            region: { x: 1, y: 0, width: 2, height: 2 },
          })) {
            out.push(...Array.from(tile.data, Number))
            tile.release()
          }
          return out
        } finally {
          await doc.close?.()
        }
      },
      { id, name, input: Array.from(bytes) },
    )
    expect(result, name).toEqual(expected)
  }
})

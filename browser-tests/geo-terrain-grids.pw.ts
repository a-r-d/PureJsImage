import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test } from '@playwright/test'
import { bilBytes, cornerLabel } from '../tests/helpers/ehdr.ts'
import { ehdrReferences } from '../tests/helpers/ehdr-oracle.ts'
import { terrainExamples } from '../tests/helpers/terrain-grids.ts'
import { loadBundles } from './load-bundles.ts'

declare const sources: typeof import('../src/source.ts')
declare const terrain: typeof import('../src/geo/readers/all.ts')
declare const ehdr: typeof import('../src/geo/readers/ehdr.ts')
declare const verify: typeof import('../tests/helpers/ehdr-oracle.ts')

test('EHdr opens a BIL Blob and its separate corner label', async ({ page }) => {
  await loadBundles(page, { sources: 'src/source.ts', ehdr: 'src/geo/readers/ehdr.ts' })
  const result = await page.evaluate(
    async ({ data, header }) => {
      const doc = await ehdr.ehdrReader.open({
        primary: {
          id: 'pixels',
          name: 'tile.BIL',
          source: new sources.BlobSource(new Blob([Uint8Array.from(data)])),
        },
        companions: {
          async resolve(request) {
            if (request.kind !== 'relative-name' || request.name !== 'tile.HDR') return undefined
            return { id: 'label', source: new sources.BlobSource(new Blob([header])) }
          },
        },
      })
      const ds = await doc.openDataset('grid')
      const view = ds.createView({
        spatialDimensions: ['x', 'y'],
        nonSpatial: [],
        sourceBands: [0],
        levelId: ds.descriptor.primaryLevelId,
      })
      const values: number[] = []
      for await (const t of view.readPixelRegion({ region: { x: 0, y: 1, width: 2, height: 2 } })) {
        try {
          values.push(...Array.from(t.data, Number))
        } finally {
          t.release()
        }
      }
      return {
        values,
        affine: ds.descriptor.grid.pixelToWorld,
        noData: ds.descriptor.bands[0]?.noData,
      }
    },
    { data: Array.from(bilBytes(false)), header: cornerLabel },
  )
  expect(result).toEqual({
    values: [-9999, 6.5, 10, 11],
    affine: [2.5, 0, 10, 0, -2.5, -12.5],
    noData: -9999,
  })
})

const corpus = process.env.PUREJSIMAGE_CORPUS
if (corpus)
  test('EHdr checks real BIL samples, masks, centers and source ranges', async ({ page }) => {
    await page.goto('/')
    await loadBundles(page, { verify: 'tests/helpers/ehdr-oracle.ts' })
    for (const ref of ehdrReferences) {
      const inputs = Object.entries(ref.inputs).map(([name, hash]) => ({
        name,
        data: Array.from(
          readFileSync(resolve(corpus, '.cache/blobs/sha256', hash.slice(0, 2), hash)),
        ),
      }))
      const count = await page.evaluate(
        async ({ ref, inputs }) => {
          const files = new Map(
            inputs.map(({ name, data }) => [name, new Blob([Uint8Array.from(data)])]),
          )
          return verify.verifyEhdr(ref, files)
        },
        { ref, inputs },
      )
      expect(count).toBe(ref.width * ref.height)
    }
  })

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

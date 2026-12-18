import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test } from '@playwright/test'
import { rmfBytes } from '../tests/helpers/rmf.ts'
import { tiledReferences } from '../tests/helpers/tiled-references.ts'
import { loadBundles } from './load-bundles.ts'

declare const verify: typeof import('../tests/helpers/tiled-oracle.ts')
declare const hfa: typeof import('../src/geo/readers/hfa.ts')
declare const bag: typeof import('../src/geo/readers/bag.ts')
declare const rmf: typeof import('../src/geo/readers/rmf.ts')
declare const sources: typeof import('../src/source.ts')

test('RMF pixel arrays support packed LZW and JPEG tiles in Blobs', async ({ page }) => {
  await loadBundles(page, { rmf: 'src/geo/readers/rmf.ts', sources: 'src/source.ts' })
  const jpeg = readFileSync('tests/fixtures/geo/synthetic-rmf-tile.jpg')
  const tiles = [
    rmfBytes(4, 12, 1, [Uint8Array.of(0x12, 0xf1, 0x11, 0x88, 0x40)], 1),
    rmfBytes(24, 84, 69, [jpeg], 2),
  ]
  for (const [i, tile] of tiles.entries()) {
    const result = await page.evaluate(async (bytes) => {
      const source = new sources.BlobSource(new Blob([Uint8Array.from(bytes)]))
      const doc = await rmf.rmfReader.open({ primary: { id: 'rmf', source } })
      const id = doc.pixelSpace?.datasets[0]?.id
      const ds = id ? await doc.pixelSpace?.openDataset(id) : undefined
      if (!ds) throw Error('No pixel array')
      const values = []
      for await (const block of ds.readPlane({
        displayAxes: ['x', 'y'],
        fixedIndices: [],
        x: 2,
        y: 0,
        width: 4,
        height: 1,
      }))
        values.push(...block.data)
      return values
    }, Array.from(tile))
    expect(result).toEqual(i === 0 ? [15, 15, 15, 15] : [138, 206, 126, 119])
  }
})

test('HFA reads a padded float block from a Blob', async ({ page }) => {
  await loadBundles(page, { hfa: 'src/geo/readers/hfa.ts', sources: 'src/source.ts' })
  const file = readFileSync('tests/fixtures/geo/synthetic-hfa-float32.img')
  const result = await page.evaluate(async (bytes) => {
    const source = new sources.BlobSource(new Blob([Uint8Array.from(bytes)]))
    const doc = await hfa.hfaReader.open({ primary: { id: 'test.img', source } })
    const ds = await doc.openDataset('grid')
    const view = ds.createView({
      levelId: ds.descriptor.primaryLevelId,
      spatialDimensions: ['x', 'y'],
      nonSpatial: [],
      sourceBands: [0],
    })
    const values: number[] = []
    for await (const tile of view.readPixelRegion({
      region: { x: 71, y: 32, width: 4, height: 1 },
    })) {
      values.push(...Array.from(tile.data, Number))
      tile.release()
    }
    return { values, affine: ds.descriptor.grid.pixelToWorld }
  }, Array.from(file))
  expect(result).toEqual({
    values: [-0.75, -0.5, -0.5, -0.5],
    affine: [2, 0, 500000, 0, -3, 4900000],
  })
})

test('BAG reads north-first uncertainty from a chunked Blob', async ({ page }) => {
  await loadBundles(page, { bag: 'src/geo/readers/bag.ts', sources: 'src/source.ts' })
  const file = readFileSync('tests/fixtures/geo/synthetic-grid.bag')
  const values = await page.evaluate(async (bytes) => {
    const source = new sources.BlobSource(new Blob([Uint8Array.from(bytes)]))
    const doc = await bag.bagReader.open({ primary: { id: 'test.bag', source } })
    try {
      const ds = await doc.openDataset('grid')
      const view = ds.createView({
        levelId: ds.descriptor.primaryLevelId,
        spatialDimensions: ['x', 'y'],
        nonSpatial: [],
        sourceBands: [1],
      })
      const result: number[] = []
      for await (const tile of view.readPixelRegion({
        region: { x: 1, y: 1, width: 3, height: 2 },
      })) {
        result.push(...Array.from(tile.data, Number))
        tile.release()
      }
      return result
    } finally {
      await doc.close?.()
    }
  }, Array.from(file))
  expect(values).toEqual([1.375, 1.5, 1.625, 0.75, 0.875, 1e6])
})

const corpus = process.env.PUREJSIMAGE_CORPUS
if (corpus)
  test('checks all pinned tiled raster samples, masks and coordinates', async ({ page }) => {
    await page.goto('/')
    await page.setContent('<input type="file">')
    await loadBundles(page, { verify: 'tests/helpers/tiled-oracle.ts' })
    for (const ref of tiledReferences) {
      await page
        .locator('input')
        .setInputFiles(resolve(corpus, '.cache/blobs/sha256', ref.input.slice(0, 2), ref.input))
      const count = await page.evaluate(async (ref) => {
        const file = document.querySelector('input')?.files?.[0]
        if (!file) throw Error('Missing pinned input')
        return verify.verifyRaster(file, ref)
      }, ref)
      expect(count).toBe(ref.width * ref.height * ref.expected.length)
    }
  })

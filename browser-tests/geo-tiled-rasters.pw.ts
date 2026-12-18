import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test } from '@playwright/test'
import { chartBytes } from '../tests/helpers/bsb.ts'
import { lanBytes } from '../tests/helpers/lan.ts'
import { lcpBytes } from '../tests/helpers/lcp.ts'
import { nitfC1 } from '../tests/helpers/nitf-c1.ts'
import { nitfReferences } from '../tests/helpers/nitf-references.ts'
import { grcBytes, grdBytes } from '../tests/helpers/northwood.ts'
import { pciBytes } from '../tests/helpers/pcidsk.ts'
import { pcrasterBytes } from '../tests/helpers/pcraster.ts'
import { rmfBytes } from '../tests/helpers/rmf.ts'
import { tiledReferences } from '../tests/helpers/tiled-references.ts'
import { loadBundles } from './load-bundles.ts'

declare const verify: typeof import('../tests/helpers/tiled-oracle.ts')
declare const bsb: typeof import('../src/geo/readers/bsb.ts')
declare const lan: typeof import('../src/geo/readers/lan.ts')
declare const lcp: typeof import('../src/geo/readers/lcp.ts')
declare const nitf: typeof import('../src/geo/readers/nitf.ts')
declare const pcidsk: typeof import('../src/geo/readers/pcidsk.ts')
declare const hfa: typeof import('../src/geo/readers/hfa.ts')
declare const bag: typeof import('../src/geo/readers/bag.ts')
declare const rmf: typeof import('../src/geo/readers/rmf.ts')
declare const sources: typeof import('../src/source.ts')
declare const pcraster: typeof import('../src/geo/readers/pcraster.ts')
declare const grc: typeof import('../src/geo/readers/nwt-grc.ts')
declare const grd: typeof import('../src/geo/readers/nwt-grd.ts')
declare const northwood: typeof import('../tests/helpers/northwood.ts')

test('Northwood numeric Blobs expose separate measurement, code and display windows', async ({
  page,
}) => {
  await loadBundles(page, {
    grd: 'src/geo/readers/nwt-grd.ts',
    sources: 'src/source.ts',
    northwood: 'tests/helpers/northwood.ts',
  })
  const result = await page.evaluate(async (data) => {
    const doc = await grd.nwtGrdReader.open({
      primary: { id: 'numeric', source: new sources.BlobSource(new Blob([Uint8Array.from(data)])) },
    })
    const region = { x: 1, y: 1, width: 2, height: 2 }
    const read = async (id: string, bands: number[]) =>
      northwood.northwoodWindow(await doc.openDataset(id), bands, region)
    return {
      values: await read('grid', [0]),
      raw: await read('codes', [0]),
      br: await read('display', [2, 0]),
    }
  }, Array.from(grdBytes()))
  expect(result).toEqual({
    values: [-50, -49.99237060546875, Math.fround(-1e37), -50],
    raw: [32768, 32769, 0, 32768],
    br: [155, 100, 155, 100, 255, 255, 155, 100],
  })
})

test('Northwood GRC returns palette codes and transparent missing cells from a Blob', async ({
  page,
}) => {
  await loadBundles(page, { grc: 'src/geo/readers/nwt-grc.ts', sources: 'src/source.ts' })
  const result = await page.evaluate(async (data) => {
    const doc = await grc.nwtGrcReader.open({
      primary: { id: 'map', source: new sources.BlobSource(new Blob([Uint8Array.from(data)])) },
    })
    const ds = await doc.openDataset('grid')
    const view = ds.createView({
      levelId: ds.descriptor.primaryLevelId,
      spatialDimensions: ['x', 'y'],
      nonSpatial: [],
      sourceBands: [0],
    })
    const values: number[] = []
    for await (const t of view.readPixelRegion({ region: { x: 2, y: 1, width: 3, height: 2 } })) {
      try {
        values.push(...Array.from(t.data, Number))
      } finally {
        t.release()
      }
    }
    return { values, colors: ds.descriptor.bands[0]?.categories?.map((c) => c.color) }
  }, Array.from(grcBytes()))
  expect(result).toEqual({
    values: [1, 2, 0, 2, 0, 3],
    colors: ['#ffffff00', '#1020f0ff', '#11d229ff', '#c7000dff'],
  })
})

test('FARSITE reads ground themes without crown themes and retains signed elevations', async ({
  page,
}) => {
  await loadBundles(page, { lcp: 'src/geo/readers/lcp.ts', sources: 'src/source.ts' })
  const result = await page.evaluate(
    async (data) => {
      const doc = await lcp.lcpReader.open({
        primary: {
          id: 'landscape',
          name: 'test.lcp',
          source: new sources.BlobSource(new Blob([Uint8Array.from(data)])),
        },
      })
      const ds = await doc.openDataset('grid')
      const view = ds.createView({
        levelId: ds.descriptor.primaryLevelId,
        spatialDimensions: ['x', 'y'],
        sourceBands: [6, 0],
        nonSpatial: [],
      })
      const values: number[] = []
      for await (const t of view.readPixelRegion({ region: { x: 1, y: 0, width: 2, height: 2 } })) {
        try {
          if (!(t.data instanceof Int16Array)) throw Error('Expected signed samples')
          values.push(...t.data)
        } finally {
          t.release()
        }
      }
      return { values, name: ds.descriptor.bands[6]?.name, noData: ds.descriptor.grid.noData.kind }
    },
    Array.from(lcpBytes(7)),
  )
  expect(result).toEqual({
    values: [601, -9999, 602, -1, 606, 6, 607, 7],
    name: 'Coarse woody debris',
    noData: 'none',
  })
})

test('PCRaster reads native pit and missing codes from a big-endian map Blob', async ({ page }) => {
  await loadBundles(page, { pcraster: 'src/geo/readers/pcraster.ts', sources: 'src/source.ts' })
  const result = await page.evaluate(
    async (data) => {
      const doc = await pcraster.pcrasterReader.open({
        primary: { id: 'ldd', source: new sources.BlobSource(new Blob([Uint8Array.from(data)])) },
      })
      const ds = await doc.openDataset('grid')
      const view = ds.createView({
        levelId: ds.descriptor.primaryLevelId,
        spatialDimensions: ['x', 'y'],
        sourceBands: [0],
        nonSpatial: [],
      })
      const values: number[] = []
      for await (const t of view.readPixelRegion({ region: { x: 3, y: 0, width: 2, height: 3 } })) {
        try {
          values.push(...Array.from(t.data, Number))
        } finally {
          t.release()
        }
      }
      return {
        values,
        marker: ds.descriptor.bands[0]?.noData,
        pit: ds.descriptor.bands[0]?.categories?.[4],
      }
    },
    Array.from(pcrasterBytes(false)),
  )
  expect(result).toEqual({
    values: [4, 5, 9, 255, 6, 5],
    marker: 255,
    pit: { value: 5, label: 'Pit' },
  })
})

test('ERDAS LAN reorders packed bands at a low nibble and keeps unregistered bytes in pixel space', async ({
  page,
}) => {
  await loadBundles(page, { lan: 'src/geo/readers/lan.ts', sources: 'src/source.ts' })
  const actual = await page.evaluate(
    async ({ packed, raw }) => {
      const open = (data: number[]) =>
        lan.lanReader.open({
          primary: { id: 'lan', source: new sources.BlobSource(new Blob([Uint8Array.from(data)])) },
        })
      const ds = await (await open(packed)).openDataset('grid')
      const view = ds.createView({
        sourceBands: [2, 0],
        levelId: ds.descriptor.primaryLevelId,
        nonSpatial: [],
        spatialDimensions: ['x', 'y'],
      })
      const crop: number[] = [],
        pixel: number[] = []
      for await (const t of view.readPixelRegion({ region: { x: 1, y: 1, width: 3, height: 2 } })) {
        try {
          crop.push(...Array.from(t.data, Number))
        } finally {
          t.release()
        }
      }
      const unregistered = await open(raw)
      const band = await unregistered.pixelSpace?.openDataset('band-3')
      if (!band || unregistered.datasets.length || band.descriptor.spatialReference)
        throw Error('Expected pixel space')
      for await (const t of band.readPlane({
        x: 1,
        y: 1,
        width: 3,
        height: 2,
        displayAxes: ['x', 'y'],
        fixedIndices: [],
      })) {
        try {
          pixel.push(...t.data)
        } finally {
          t.release?.()
        }
      }
      return { crop, pixel }
    },
    {
      packed: Array.from(lanBytes(true, false, 3)),
      raw: Array.from(lanBytes(false, true, 3, false)),
    },
  )
  expect(actual).toEqual({
    crop: [6, 12, 11, 1, 0, 6, 13, 3, 2, 8, 7, 13],
    pixel: [102, 107, 112, 125, 130, 135],
  })
})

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

test('NITF C1 reads a bit window across the 2DH restart from a Blob', async ({ page }) => {
  await loadBundles(page, { nitf: 'src/geo/readers/nitf.ts', sources: 'src/source.ts' })
  const values = await page.evaluate(async (bytes) => {
    const source = new sources.BlobSource(new Blob([Uint8Array.from(bytes)]))
    const doc = await nitf.nitfReader.open({ primary: { id: 'c1', source } })
    try {
      const ds = await doc.pixelSpace?.openDataset('image-1')
      if (!ds || doc.datasets.length || ds.descriptor.noDataValue !== undefined)
        throw Error('Expected all-valid pixels')
      const out: number[] = []
      for await (const block of ds.readPlane({
        displayAxes: ['x', 'y'],
        fixedIndices: [],
        x: 6,
        y: 3,
        width: 5,
        height: 3,
      }))
        out.push(...block.data)
      return out
    } finally {
      await doc.close?.()
    }
  }, Array.from(nitfC1()))
  expect(values).toEqual([1, 1, 1, 1, 1, 0, 0, 0, 1, 1, 0, 0, 0, 1, 1])
})

test('NITF reads both compressed images in a multi-image Blob', async ({ page }) => {
  await loadBundles(page, { nitf: 'src/geo/readers/nitf.ts', sources: 'src/source.ts' })
  const result = await page.evaluate(
    async (bytes) => {
      const source = new sources.BlobSource(new Blob([Uint8Array.from(bytes)]))
      const doc = await nitf.nitfReader.open({ primary: { id: 'images', source } })
      const result: number[] = []
      for (const id of ['image-2', 'image-3']) {
        const ds = await doc.pixelSpace?.openDataset(id)
        if (!ds) throw Error('Missing NITF image')
        for await (const t of ds.readPlane({
          displayAxes: ['x', 'y'],
          fixedIndices: [],
          x: 14,
          y: 2,
          width: 4,
          height: 2,
        }))
          result.push(...t.data)
      }
      return result
    },
    Array.from(readFileSync('tests/fixtures/geo/synthetic-images.ntf')),
  )
  expect(result).toEqual([89, 93, 99, 103, 97, 101, 107, 111, 88, 93, 98, 103, 97, 102, 107, 112])
})

test('PCIDSK reads reordered planes and partial edge tiles from Blobs', async ({ page }) => {
  await loadBundles(page, { pcidsk: 'src/geo/readers/pcidsk.ts', sources: 'src/source.ts' })
  for (const layout of ['BAND', 'TILEV1', 'TILEV2', 'TILEV2-WIDE'] as const) {
    const multi = layout === 'BAND'
    const result = await page.evaluate(
      async ({ bytes, bands }) => {
        const source = new sources.BlobSource(new Blob([Uint8Array.from(bytes)]))
        const doc = await pcidsk.pcidskReader.open({ primary: { id: 'test.pix', source } })
        const ds = await doc.openDataset('grid')
        const view = ds.createView({
          levelId: ds.descriptor.primaryLevelId,
          spatialDimensions: ['x', 'y'],
          nonSpatial: [],
          sourceBands: bands,
        })
        const values: number[] = []
        for await (const t of view.readPixelRegion({
          region: { x: 64, y: 64, width: 1, height: 1 },
        })) {
          values.push(...Array.from(t.data, Number))
          t.release()
        }
        return values
      },
      { bytes: Array.from(pciBytes(layout, multi ? 3 : 1)), bands: multi ? [2, 0] : [0] },
    )
    expect(result).toEqual(multi ? [187, 149] : [149])
  }
})

test('BSB preserves a cropped palette in pixel space and reports the fitted grid separately', async ({
  page,
}) => {
  await loadBundles(page, { bsb: 'src/geo/readers/bsb.ts', sources: 'src/source.ts' })
  for (const layout of ['pixel', 'transverse', 'conic'] as const) {
    const result = await page.evaluate(
      async (bytes) => {
        const source = new sources.BlobSource(new Blob([Uint8Array.from(bytes)]))
        const doc = await bsb.bsbReader.open({ primary: { id: 'chart.kap', source } })
        const ds = doc.pixelSpace
          ? await doc.pixelSpace.openDataset('palette')
          : (await doc.openDataset('grid')).scientificDataset
        const samples = new Uint8Array(5)
        for await (const t of ds.readPlane({
          displayAxes: ['x', 'y'],
          fixedIndices: [],
          x: 295,
          y: 127,
          width: 5,
          height: 1,
        })) {
          samples.set(t.data)
          t.release?.()
        }
        return { colors: Array.from(bsb.renderBsbRgba(doc, samples)), grid: doc.datasets.length }
      },
      Array.from(chartBytes(layout, layout !== 'transverse')),
    )
    expect(result).toEqual({
      grid: layout === 'pixel' ? 0 : 1,
      colors: [
        11, 101, 201, 255, 17, 42, 99, 255, 17, 42, 99, 255, 11, 101, 201, 255, 10, 20, 30, 255,
      ],
    })
  }
})

const corpus = process.env.PUREJSIMAGE_CORPUS
if (corpus)
  test('checks all pinned tiled raster samples, masks and coordinates', async ({ page }) => {
    await page.goto('/')
    await page.setContent('<input type="file">')
    await loadBundles(page, { verify: 'tests/helpers/tiled-oracle.ts' })
    for (const ref of [...tiledReferences, ...nitfReferences]) {
      await page
        .locator('input')
        .setInputFiles(resolve(corpus, '.cache/blobs/sha256', ref.input.slice(0, 2), ref.input))
      const count = await page.evaluate(async (ref) => {
        const file = document.querySelector('input')?.files?.[0]
        if (!file) throw Error('Missing pinned input')
        return 'images' in ref ? verify.verifyNitf(file, ref) : verify.verifyRaster(file, ref)
      }, ref)
      expect(count).toBe(
        'images' in ref
          ? ref.images.reduce(
              (total, img) =>
                total + img.width * img.height * (img.dtype === 'complex64' ? 2 : img.count),
              0,
            )
          : ref.width * ref.height * ref.expected.length,
      )
    }
  })

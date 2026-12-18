import { readFileSync, readdirSync, statSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { loadBundles } from './load-bundles.ts'
declare const optical: typeof import('../tests/helpers/optical.ts')
declare const scientific: typeof import('../src/scientific/browser.ts')

test('keeps Landsat point coordinates and raw QA words', async ({ page }) => {
  const root = 'tests/fixtures/landsat-point/'
  const files = readdirSync(root).map((name) => ({
    name,
    bytes: Array.from(readFileSync(root + name)),
  }))
  await page.goto('/')
  await loadBundles(page, {
    optical: 'tests/helpers/optical.ts',
    scientific: 'src/scientific/browser.ts',
  })
  const flags = await page.evaluate(async (entries) => {
    const files = entries.map((f) => new File([Uint8Array.from(f.bytes)], f.name))
    const primary = files.find((f) => f.name.endsWith('MTL.txt'))
    if (!primary) throw Error('Missing MTL')
    return optical.checkPointProduct(
      scientific.createScientificFileContext(primary, { companions: files }),
    )
  }, files)
  expect(flags[2]).toMatchObject({ clear: true, water: true })
  expect(flags[3]).toMatchObject({ cloud: true, cirrus: true })
})

test('resolves nested SAFE files and Landsat TIFFs and checks every DN', async ({ page }) => {
  const dir = 'tests/fixtures/optical/'
  const files = readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((name) => statSync(dir + name).isFile())
    .map((name) => ({ name, bytes: Array.from(readFileSync(dir + name)) }))
  await page.goto('/')
  await loadBundles(page, {
    optical: 'tests/helpers/optical.ts',
    scientific: 'src/scientific/browser.ts',
  })
  const result = await page.evaluate(async (files) => {
    const split = files.find((f) => f.name === 'split.jp2')
    const precinct = files.find((f) => f.name === 'precinct.jp2')
    if (!precinct) throw Error('Missing precinct control')
    if (!split) throw Error('Missing split tile control')
    const inputs = files.map(({ name, bytes }) => {
      if (name.endsWith('_B08_10m.jp2')) bytes = split.bytes
      if (name.endsWith('_B02_10m.jp2')) bytes = precinct.bytes
      const file = new File([Uint8Array.from(bytes)], name.split('/').pop() ?? name)
      Object.defineProperty(file, 'webkitRelativePath', { value: `scene/${name}` })
      return file
    })
    const result = []
    for (const mission of optical.missions) {
      const primary = inputs.find((f) => f.name === mission.primary)
      if (!primary) throw Error('Missing product')
      result.push(
        await optical.checkOptical(
          mission,
          scientific.createScientificFileContext(primary, { companions: inputs }),
        ),
      )
    }
    return result
  }, files)
  expect(result).toEqual([5760, 110880])
})

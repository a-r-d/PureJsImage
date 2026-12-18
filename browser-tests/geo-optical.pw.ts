import { readFileSync, readdirSync, statSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { loadBundles } from './load-bundles.ts'
declare const optical: typeof import('../tests/helpers/optical.ts')
declare const scientific: typeof import('../src/scientific/browser.ts')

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
    if (!split) throw Error('Missing split tile control')
    const inputs = files.map(({ name, bytes }) => {
      if (name.endsWith('_B08_10m.jp2')) bytes = split.bytes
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
  expect(result).toEqual([5760, 59040])
})

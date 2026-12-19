import { expect, test } from '@playwright/test'

test('filter the measurement corpus, share a case and recover from an empty result', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/scientific/corpus/')
  const search = page.getByRole('search', { name: 'Filter measurement cases' })
  const query = search.getByRole('searchbox')
  const cases = page.getByRole('table', { name: 'Measurement cases and independent checks' })
  const count = page.locator('#case-count')
  await expect(count).toHaveText('29 of 29 cases')
  await search.getByLabel('Family').selectOption({ label: 'WDF' })
  await expect(count).toHaveText('4 of 29 cases')
  await search.getByLabel('Operation').selectOption({ label: 'Peak ratio' })
  await search.getByLabel('Verification').selectOption({ label: 'Digest' })
  await expect(count).toHaveText('2 of 29 cases')
  await query.fill('wood')
  await expect(count).toHaveText('1 of 29 cases')
  const wood = cases.getByRole('row', { name: /wood Raman map/ })
  await expect(wood.getByRole('link', { name: 'CC-BY-4.0' })).toHaveAttribute(
    'href',
    'https://zenodo.org/records/20675391',
  )
  await wood.getByRole('link', { name: /Link to/ }).click()
  await expect(page).toHaveURL(/#scientific-wdf-wood-delignified-se-acetylated$/)
  await query.fill('unknown selection')
  await expect(count).toContainText('No matches')
  await search.getByRole('button', { name: 'Reset' }).click()
  await expect(count).toHaveText('29 of 29 cases')
  await search.getByLabel('Acquisition').selectOption({ label: 'Generated' })
  await expect(count).toHaveText('8 of 29 cases')
  await search.getByLabel('Change').selectOption({ label: 'Control' })
  await expect(count).toHaveText('1 of 29 cases')
  await page.locator('#counts').getByRole('link', { name: 'partial Bruker map' }).click()
  await expect(page.locator('#scientific-bcf-bruker-test-tem-bcf')).toBeVisible()
  await expect(count).toHaveText('29 of 29 cases')
  expect(errors).toEqual([])
})

test('read the measurement tables and inspect the benchmark command on a narrow screen', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/scientific/benchmarks/')
  await expect(page.locator('#measurement-costs')).toContainText('274,765,153')
  await expect(page.locator('#wdf')).toContainText('3,407,872')
  await page.locator('#hdf5 summary').click()
  await expect(page.locator('#hdf5 pre')).toBeVisible()
  await expect(page.locator('#hdf5 pre')).toContainText('run-hdf5-windows.ts')
  await expect(page.locator('#workloads tbody tr')).toHaveCount(43)
  for (const path of ['benchmarks', 'corpus']) {
    if (path === 'corpus') await page.goto('/scientific/corpus/')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    const markdown = await page.request.get(`/scientific/${path}/index.md`)
    expect(markdown.ok()).toBe(true)
    expect(await markdown.text()).toContain('## Quick Answer')
    const snapshot = await page.request.get(`/scientific/${path}.json`)
    expect(snapshot.ok()).toBe(true)
    expect(await snapshot.text()).toContain('2026-12-19')
  }
})

import { expect, test } from '@playwright/test'

test('contributors can copy the first test and rerun checks without reinstalling', async ({
  page,
}) => {
  await page.clock.install()
  await page.goto('/contributing/')
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text: string) => {
          document.body.dataset.copied = text
        },
      },
    })
  })

  const body = page.locator('body')
  const firstTest = page.getByRole('button', { name: 'Copy First test' })
  await firstTest.click()
  await expect(body).toHaveAttribute(
    'data-copied',
    'npm ci\nnpm test -- tests/orientation-recipe.test.ts',
  )
  await expect(firstTest).toHaveText('Copied')
  await page.clock.runFor(400)
  await firstTest.click()
  await page.clock.runFor(1100)
  await expect(firstTest).toHaveText('Copied')
  await page.clock.runFor(400)
  await expect(firstTest).toHaveText('Copy')

  await page.getByRole('button', { name: 'Copy Project checks' }).click()
  await expect(body).toHaveAttribute('data-copied', 'npm run check')
})

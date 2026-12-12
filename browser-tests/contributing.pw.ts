import { expect, test } from '@playwright/test'

test('contributors can copy the first test and rerun checks without reinstalling', async ({
  page,
}) => {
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
  await page.getByRole('button', { name: 'Copy First test' }).click()
  await expect(body).toHaveAttribute(
    'data-copied',
    'npm ci\nnpm test -- tests/orientation-recipe.test.ts',
  )
  await page.getByRole('button', { name: 'Copy Project checks' }).click()
  await expect(body).toHaveAttribute('data-copied', 'npm run check')
})

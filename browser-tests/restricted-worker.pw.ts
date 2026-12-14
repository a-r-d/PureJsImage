import { expect, test } from '@playwright/test'
import { build } from 'esbuild'

test('restricted worker reads scientific samples with optional APIs missing independently', async ({
  page,
}) => {
  const bundle = await build({
    entryPoints: ['tests/helpers/restricted-worker.ts'],
    tsconfigRaw: {},
    platform: 'browser',
    format: 'esm',
    bundle: true,
    write: false,
  })
  const body = bundle.outputFiles[0]?.text
  if (!body) throw new Error('Missing worker bundle')
  const headers = {
    'Content-Security-Policy':
      "default-src 'none'; script-src 'self'; worker-src 'self'; connect-src 'none'",
  }
  await page.route('/restricted.html', (route) =>
    route.fulfill({ headers, contentType: 'text/html', body: '<!doctype html>' }),
  )
  await page.route('**/restricted.js?*', (route) =>
    route.fulfill({ headers, contentType: 'text/javascript', body }),
  )
  await page.goto('/restricted.html')
  for (let mask = 0; mask < 8; mask++) {
    const result = await page.evaluate(async (mask) => {
      const worker = new Worker(`/restricted.js?mask=${mask}`, { type: 'module' })
      try {
        return await new Promise<unknown>((resolve, reject) => {
          worker.onmessage = (event: MessageEvent<unknown>) => resolve(event.data)
          worker.onerror = (event) => reject(new Error(event.message))
        })
      } finally {
        worker.terminate()
      }
    }, mask)
    expect(result, `missing API mask ${mask}`).toEqual({
      blocked: true,
      samples: [1, -2, 1, 2, 3, 4],
      isolated: false,
    })
  }
})

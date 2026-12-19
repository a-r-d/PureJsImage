import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { build } from 'esbuild'

type Consumer = typeof import('purejsimage/analysis/measurements') &
  Pick<typeof import('purejsimage/browser'), 'BlobSource'>

test('a local preview survives cancellation and array transfer before a fresh full run', async ({
  page,
}) => {
  const buildResult = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
        export * from 'purejsimage/analysis/measurements'
        export { BlobSource } from 'purejsimage/browser'
      `,
    },
    tsconfigRaw: {},
    bundle: true,
    platform: 'browser',
    format: 'esm',
    write: false,
  })
  const body = buildResult.outputFiles[0]?.text
  if (!body) throw new Error('Missing measurement browser bundle')
  const data = await readFile('tests/fixtures/scientific-containers/raman.wdf')
  const json = await readFile('examples/verified-measurements/raman.json', 'utf8')
  await page.route('/costs.js', (route) => route.fulfill({ contentType: 'text/javascript', body }))
  await page.route('/costs.html', (route) => route.fulfill({ contentType: 'text/html', body: '' }))
  await page.goto('/costs.html')
  const result = await page.evaluate(
    async ({ url, bytes, json }) => {
      const api: Consumer = await import(url)
      const file = new File([Uint8Array.from(bytes)], 'input.wdf')
      const input = () => ({ kind: 'wdf' as const, source: new api.BlobSource(file) })
      const recipe = api.parseMeasurementRequest(JSON.parse(json))
      const reader = await api.openMeasurementPreview(input(), { limits: { maxIdentityBytes: 1 } })
      const controller = new AbortController()
      let cancelled = false
      let preview = null
      try {
        const pending = reader.preview(recipe, { signal: controller.signal })
        controller.abort()
        try {
          await pending
        } catch (error) {
          if (error !== controller.signal.reason) throw error
          cancelled = true
        }
        const point = await reader.readSpectrum(1, 0)
        const first = await reader.preview(recipe)
        const received = structuredClone(first, {
          transfer: [first.values.buffer, first.mask.buffer],
        })
        const next = await reader.preview(recipe)
        preview = {
          status: received.status,
          point: Array.from(point.values),
          detached: first.values.byteLength === 0 && first.mask.byteLength === 0,
          transferred: Array.from(received.values),
          repeated: Array.from(next.values),
          mask: Array.from(next.mask),
          execution: next.observed.execution,
        }
      } finally {
        await reader.close()
      }
      const full = await api.openMeasurement(input())
      try {
        const run = await full.run(await full.plan(recipe))
        const { files } = await api.createMeasurementBundle(run)
        const costs = api.measurementCosts(run, files)
        const replay = await api.verifyMeasurement(files, { mode: 'original', source: full })
        return {
          preview,
          cancelled,
          costs,
          verified: replay.verified,
          values: Array.from(run.values),
          mask: Array.from(run.mask),
        }
      } finally {
        await full.close()
      }
    },
    { url: '/costs.js', bytes: Array.from(data), json },
  )
  expect(result.cancelled).toBe(true)
  expect(result.preview).toMatchObject({
    status: 'unverified',
    point: [2, 12, 22, 32],
    detached: true,
    transferred: result.values,
    repeated: result.values,
    mask: result.mask,
    execution: { reads: 2, bytes: 64 },
  })
  expect(result.values.slice(-4)).toEqual([3, 3, 3, 3])
  expect(result.costs.logical.total).toEqual({ bytes: 3592, reads: 38, largestRead: 920 })
  expect(result.costs.output.arrayBytes).toBe(252)
  expect(result.costs.memory.peakManagedKernelBytes).toBe(272)
  expect(result.verified).toBe(true)
})

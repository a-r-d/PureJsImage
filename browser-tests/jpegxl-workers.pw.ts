import { expect, test } from '@playwright/test'

test('importing the JPEG XL worker in a page leaves window messages alone', async ({ page }) => {
  await page.goto('/compatibility.html')
  const reads = await page.evaluate(async () => {
    const path = '/browser-jpegxl-worker.js'
    await import(path)
    let count = 0
    class Probe extends MessageEvent<unknown> {
      override get data() {
        count++
        return undefined
      }
    }
    for (const origin of ['', location.origin, 'https://example.invalid']) {
      window.dispatchEvent(new Probe('message', { origin }))
    }
    return count
  })
  expect(reads).toBe(0)
})

test('JPEG XL gain maps preserve SDR pixels and render linear highlights', async ({ page }) => {
  await page.goto('/compatibility.html')
  const result = await page.evaluate(async () => {
    const path = '/jpegxl-workers.js'
    const harness: typeof import('./jpegxl-workers-harness.ts') = await import(path)
    return harness.verifyGainMap()
  })
  expect(result).toMatchObject({ sdr: true, map: true, gain: [2, 2, 2], format: 'rgbf32' })
  expect(result).toMatchObject({ stripped: true, flipped: true })
  expect(result.shadow).toBeCloseTo(0.352, 2)
  expect(result.highlight).toBeGreaterThan(1)
})

test('JPEG XL workers preserve lossy group bytes and permuted Modular rows', async ({ page }) => {
  await page.goto('/compatibility.html')
  const result = await page.evaluate(async () => {
    const path = '/jpegxl-workers.js'
    const harness: typeof import('./jpegxl-workers-harness.ts') = await import(path)
    return [await harness.verifyLossyWorker(), await harness.verifyModularRow()]
  })
  expect(result).toEqual([true, true])
})

for (const blocked of [false, true]) {
  test(`JPEG XL module worker with script ${blocked ? 'blocked' : 'available'}`, async ({
    page,
  }) => {
    await page.goto('/compatibility.html')
    if (blocked) await page.route('**/browser-jpegxl-worker.js', (route) => route.abort())
    const result = await page.evaluate(async () => {
      const path = '/jpegxl-workers.js'
      const harness: typeof import('./jpegxl-workers-harness.ts') = await import(path)
      return harness.verifyWorker()
    })
    expect(result).toBe(blocked ? 'unavailable' : 'matched')
  })
}

test('JPEG XL browser bands agree with serial RGBA at partial group edges', async ({ page }) => {
  await page.goto('/compatibility.html')
  const exact = await page.evaluate(async () => {
    const path = '/jpegxl-workers.js'
    const harness: typeof import('./jpegxl-workers-harness.ts') = await import(path)
    return harness.verifyBands()
  })
  expect(exact).toBe(true)
})

import { defineConfig, devices } from '@playwright/test'
import { browserFiles } from './scripts/browser-files.ts'

const port = Number(process.env.PUREJSIMAGE_BROWSER_PORT ?? '4173')
const suite = process.env.PUREJSIMAGE_BROWSER_SUITE
const fullBrowserRun = Boolean(process.env.CI) || process.env.PUREJSIMAGE_BROWSER_FULL === '1'
const nonChromium = browserFiles(suite ?? (fullBrowserRun ? undefined : 'compatibility'))
nonChromium.testIgnore.push('**/benchmark.pw.ts', '**/scientific-competitors.pw.ts')

export default defineConfig({
  testDir: './browser-tests',
  ...browserFiles(suite),
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: suite === 'photos' ? 1 : process.env.CI ? 4 : '50%',
  reporter: 'line',
  timeout: 120_000,
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    headless: true,
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        channel: 'chrome',
        launchOptions: { chromiumSandbox: true },
      },
    },
    {
      name: 'firefox',
      ...nonChromium,
      use: { ...devices['Desktop Firefox'] },
    },
    {
      name: 'webkit',
      ...nonChromium,
      use: { ...devices['Desktop Safari'] },
    },
  ],
  webServer: {
    command:
      suite === 'photos'
        ? 'node scripts/serve-browser-photos.ts'
        : 'node scripts/serve-browser-tests.ts',
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
})

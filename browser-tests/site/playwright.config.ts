import { defineConfig, devices } from '@playwright/test'

const port = Number(process.env.PUREJSIMAGE_SITE_PORT ?? 4196)
const baseURL = `http://127.0.0.1:${port}`
export default defineConfig({
  testDir: '.',
  testMatch: '**/*.spec.ts',
  workers: 2,
  forbidOnly: true,
  reporter: 'line',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  outputDir: '../../benchmark/.tmp/measurement-site-tests',
  use: { baseURL, trace: 'retain-on-failure' },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        ...(process.env.CI ? {} : { channel: 'chrome', launchOptions: { chromiumSandbox: true } }),
      },
    },
    { name: 'firefox', use: devices['Desktop Firefox'] },
    { name: 'webkit', use: devices['Desktop Safari'] },
  ],
  webServer: {
    cwd: process.cwd(),
    command: `node node_modules/vite/bin/vite.js preview --outDir benchmark/.tmp/docs-site --host 127.0.0.1 --port ${port} --strictPort`,
    url: baseURL,
    reuseExistingServer: false,
  },
})

import { execFileSync } from 'node:child_process'
import { chromium } from '@playwright/test'

async function checkChrome(): Promise<void> {
  const browser = await chromium.launch({
    channel: 'chrome',
    chromiumSandbox: true,
    timeout: 10_000,
  })
  try {
    await browser.newPage()
    console.log(`Sandboxed Google Chrome ${browser.version()} is ready`)
  } finally {
    await browser.close()
  }
}

export async function ensureChrome(check: () => Promise<void>, install: () => void): Promise<void> {
  try {
    await check()
  } catch (error) {
    console.warn('Runner Chrome failed its launch check. Installing Chrome with Playwright.', error)
    install()
    await check()
  }
}

if (import.meta.main) {
  await ensureChrome(checkChrome, () => {
    execFileSync('npx', ['--no-install', 'playwright', 'install', '--with-deps', 'chrome'], {
      stdio: 'inherit',
    })
  })
}

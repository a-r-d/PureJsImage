import type { Page } from '@playwright/test'
import { build } from 'esbuild'

// Load independent bundles so these tests also exercise cross-bundle contracts.
export async function loadBundles(page: Page, entries: Readonly<Record<string, string>>) {
  for (const [globalName, entry] of Object.entries(entries)) {
    const bundle = await build({
      entryPoints: [entry],
      globalName,
      platform: 'browser',
      format: 'iife',
      bundle: true,
      write: false,
    })
    const content = bundle.outputFiles[0]?.text
    if (!content) throw new Error(`Missing browser bundle for ${entry}`)
    await page.addScriptTag({ content })
  }
}

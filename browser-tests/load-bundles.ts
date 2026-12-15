import type { Page } from '@playwright/test'
import { build } from 'esbuild'

// Share only source text within this Playwright worker. Each page still evaluates
// separate bundles and gets its own globals, registries and module state.
const sources = new Map<string, string>()
const maxChars = 4 * 1024 * 1024
let chars = 0

export async function loadBundles(page: Page, entries: Readonly<Record<string, string>>) {
  for (const [globalName, entry] of Object.entries(entries)) {
    const key = JSON.stringify([globalName, entry])
    let content = sources.get(key)
    if (!content) {
      const bundle = await build({
        entryPoints: [entry],
        globalName,
        platform: 'browser',
        format: 'iife',
        bundle: true,
        write: false,
      })
      content = bundle.outputFiles[0]?.text
      if (!content) throw new Error(`Missing browser bundle for ${entry}`)
      if (chars + content.length <= maxChars) {
        sources.set(key, content)
        chars += content.length
      }
    }
    await page.addScriptTag({ content })
  }
}

import { errors, type Locator } from '@playwright/test'

/** Select a fixture directory through a fresh webkitdirectory input. */
export const selectDirectory = async (input: Locator, path: string): Promise<void> => {
  try {
    await input.setInputFiles(path, { timeout: 5_000 })
  } catch (error) {
    if (!(error instanceof errors.TimeoutError)) throw error
    // Playwright can miss WebKit's input event even after the browser has
    // populated FileList. Require real files under the requested directory.
    const selected = await input.evaluate(
      (node, prefix) =>
        node instanceof HTMLInputElement && node.files?.[0]?.webkitRelativePath.startsWith(prefix),
      `${path.slice(path.lastIndexOf('/') + 1)}/`,
    )
    if (!selected) throw error
  }
}

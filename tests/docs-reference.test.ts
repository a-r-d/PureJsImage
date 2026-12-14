import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { docsVersion, linksFor, methods, pages } from '../docs-astro/src/data/docs/catalog.ts'
import { pageMarkdown, reference } from '../docs-astro/src/data/docs/markdown.ts'

describe('documentation index', () => {
  it('offers a dedicated page for every method in the single-page API', () => {
    const api = readFileSync('docs-astro/src/pages/api.astro', 'utf8')
    const ids = Array.from(api.matchAll(/<ApiMethod\s+id="([^"]+)">/gu), (match) => match[1])
    expect(ids.sort()).toEqual(
      [...methods.map((m) => m.id), 'crop-options', 'rotate-options', 'resize-options'].sort(),
    )
  })

  it('preserves examples, related methods and stable destinations in Markdown', () => {
    expect(new Set(pages.map((p) => p.markdown)).size).toBe(pages.length)
    expect(new Set(pages.map((p) => p.path)).size).toBe(pages.length)
    for (const page of pages) {
      const { data, path, title } = page
      const text = pageMarkdown(page)
      expect(text).toContain(`# ${title}\n`)
      expect(text).toContain(`https://purejsimage.com${path}`)
      for (const { href } of linksFor(data)) expect(text).toContain(href)
      if ('sections' in data) {
        for (const section of data.sections) {
          if (section.code) expect(text).toContain(section.code.trim())
        }
      } else {
        expect(text).toContain(data.example.trim())
        expect(text).toContain(data.signature)
        expect(text).toContain(data.expected)
        expect(existsSync(data.source), data.source).toBe(true)
        expect(new Set(data.parameters.map((p) => p.name)).size).toBe(data.parameters.length)
      }
    }
  })

  it('keeps new options on existing methods out of versioned examples and signatures', () => {
    const open = pages.find((page) => page.data.id === 'open')
    if (!open) throw new Error('Missing open method')
    expect(pageMarkdown(open)).toContain('frameRange')
    expect(pageMarkdown(open, true)).not.toContain('frameRange')
    expect(reference()).toHaveProperty('unreleasedOptions.resize')
    expect(reference(true)).not.toHaveProperty('unreleasedOptions')
  })

  it('separates source-only methods from the published reference', () => {
    const index = reference()
    const published = reference(true)
    expect(index.methods).toHaveLength(methods.length)
    expect(published.methods).toEqual(
      index.methods.filter((entry) => entry.version === docsVersion),
    )
    expect(published.methods.length).toBeGreaterThan(0)
    for (const entry of published.methods) expect(entry.source).toContain(`/blob/v${docsVersion}/`)
    for (const page of pages) {
      if ('unreleased' in page.data && page.data.unreleased) {
        expect(pageMarkdown(page)).toContain('Unreleased')
        expect(published.methods.some((entry) => entry.href === page.path)).toBe(false)
      }
    }
  })
})

import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { docsVersion, linksFor, methods, pages } from '../docs-astro/src/data/docs/catalog.ts'
import { pageMarkdown, reference } from '../docs-astro/src/data/docs/markdown.ts'
import { measurementGuideForReader } from '../docs-astro/src/data/measurement-guides.ts'
import { GET as searchIndex } from '../docs-astro/src/pages/search.json.ts'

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

  it('includes the editing and encoding options in the versioned reference', () => {
    const published = reference(true)
    expect(published.optionNotes.resize).toContain('clamp')
    expect(published).not.toHaveProperty('unreleasedOptions')
    expect(published.methods.map((entry) => entry.name)).toContain('create')
    for (const [id, feature] of [
      ['open', 'frameRange'],
      ['rasterize-svg', 'fontStack'],
      ['avif', "lossless: 'rgb'"],
    ] as const) {
      const page = pages.find((item) => item.data.id === id)
      if (!page) throw new Error(`Missing ${id} method`)
      expect(pageMarkdown(page)).toContain(feature)
      expect(pageMarkdown(page, true)).toContain(feature)
      expect(published.optionNotes[id]).toContain(feature)
    }
  })

  it('links unreleased measurement guides from search and the current reference only', async () => {
    const { measurementGuides } = reference()
    if (!measurementGuides) throw new Error('Missing measurement guides')
    expect(reference(true)).not.toHaveProperty('measurementGuides')
    expect(new Set(measurementGuides.map(({ href }) => href)).size).toBe(10)
    const search: unknown = await searchIndex().json()
    const llms = readFileSync('docs-astro/public/llms.txt', 'utf8')
    for (const { title, description, href, markdown, version } of measurementGuides) {
      expect(version).toBe('unreleased')
      expect(description.length).toBeGreaterThan(0)
      expect(description.length).toBeLessThan(160)
      expect(markdown).toBe(`${href}index.md`)
      expect(llms).toContain(`https://purejsimage.com${markdown}`)
      expect(search).toContainEqual(
        expect.objectContaining({ title: `${title} (unreleased)`, href, markdown }),
      )
    }
  })

  it('connects each scientific format card to a compatible example', () => {
    for (const [reader, slug] of Object.entries({
      wdf: 'raman',
      bcf: 'eds',
      envi: 'spectral-windows',
      hdf5: 'hdf5',
      hspy: 'hdf5',
      delmic: 'hdf5',
      eiger: 'hdf5',
      lif: 'ome-zarr-writing',
      'ome-zarr': 'ome-zarr-writing',
    })) {
      expect(measurementGuideForReader(`purejsimage/${reader}`)?.href).toBe(`/scientific/${slug}/`)
    }
    expect(measurementGuideForReader('purejsimage/ome-tiff')).toBeUndefined()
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

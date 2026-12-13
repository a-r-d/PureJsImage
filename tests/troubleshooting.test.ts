import { describe, expect, it } from 'vitest'
import { docsUrl } from '../docs-astro/src/data/docs/catalog.ts'
import {
  indexMarkdown,
  markdownUrl,
  problemIndex,
  problemMarkdown,
  problems,
  problemUrl,
} from '../docs-astro/src/data/troubleshooting/index.ts'

describe('Troubleshooting resources', () => {
  it('gives each problem one distinct web and Markdown address', () => {
    expect(new Set(problems.map((p) => p.id)).size).toBe(problems.length)
    expect(new Set(problems.map((p) => p.title)).size).toBe(problems.length)
    const contents = indexMarkdown()
    for (const p of problems) {
      expect(p.id).toMatch(/^[a-z0-9-]+$/u)
      expect(p.id).not.toBe('index')
      expect(contents).toContain(docsUrl(markdownUrl(p.id)))
      expect(problemIndex).toContainEqual(
        expect.objectContaining({
          title: p.title,
          href: problemUrl(p.id),
          markdown: markdownUrl(p.id),
          answer: p.answer,
        }),
      )
    }
  })

  it('preserves the tested code, instructions, outcome and source links in plain text', () => {
    for (const p of problems) {
      const text = problemMarkdown(p)
      for (const part of [p.title, p.answer, p.cause, ...p.steps, p.code.trim(), p.check, p.setup])
        expect(text).toContain(part)
      expect(text).toContain(docsUrl(problemUrl(p.id)))
      for (const link of p.links) expect(text).toContain(docsUrl(link.href))
    }
  })
})

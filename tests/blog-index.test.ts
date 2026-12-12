import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { blogPosts, blogUrl } from '../docs-astro/src/data/blog.ts'
import { GET } from '../docs-astro/src/pages/blog/rss.xml.ts'

describe('PureJsImage blog', () => {
  it('lists every article once with the published heading and canonical URL', () => {
    const directory = 'docs-astro/src/pages/blog'
    const articles = readdirSync(directory)
      .filter((file) => file.endsWith('.astro') && file !== 'index.astro')
      .map((file) => readFileSync(`${directory}/${file}`, 'utf8'))

    expect(blogPosts).toHaveLength(articles.length)
    expect(new Set(blogPosts.map((post) => post.href)).size).toBe(articles.length)
    for (const { href, title } of blogPosts) {
      const canonical = new URL(href, blogUrl).href
      const article = articles.find((page) => page.includes(`canonical="${canonical}"`))
      expect(article).toContain(`<h1>${title}</h1>`)
    }
  })

  it('uses each absolute article URL as the RSS link and stable identifier', async () => {
    const response = GET()
    expect(response.headers.get('content-type')).toContain('application/rss+xml')
    const feed = await response.text()
    expect(feed).toContain('<atom:link href="https://purejsimage.com/blog/rss.xml" rel="self"')
    const items = feed.match(/<item>.*?<\/item>/gs)
    expect(items).toHaveLength(blogPosts.length)
    for (const [index, post] of blogPosts.entries()) {
      const url = new URL(post.href, blogUrl).href
      expect(items?.[index]).toContain(`<link>${url}</link>`)
      expect(items?.[index]).toContain(`<guid isPermaLink="true">${url}</guid>`)
    }
  })
})

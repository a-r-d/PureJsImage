import { blogDescription, blogPosts, blogTitle, blogUrl } from '../../data/blog.ts'

export const prerender = true

function xmlText(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

export function GET(): Response {
  const items = blogPosts.map(({ href, title, description, topic }) => {
    const url = xmlText(new URL(href, blogUrl).href)
    return `    <item>
      <title>${xmlText(title)}</title>
      <link>${url}</link>
      <guid isPermaLink="true">${url}</guid>
      <description>${xmlText(description)}</description>
      <category>${xmlText(topic)}</category>
    </item>`
  })
  const feed = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${xmlText(blogTitle)}</title>
    <link>${blogUrl}</link>
    <description>${xmlText(blogDescription)}</description>
    <language>en</language>
    <atom:link href="${blogUrl}rss.xml" rel="self" type="application/rss+xml" />
${items.join('\n')}
  </channel>
</rss>`
  return new Response(feed, { headers: { 'content-type': 'application/rss+xml; charset=utf-8' } })
}

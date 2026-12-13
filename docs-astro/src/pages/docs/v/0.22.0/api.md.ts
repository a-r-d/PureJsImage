import { methods, pageFor } from '../../../../data/docs/catalog.ts'
import { markdownResponse, pageMarkdown } from '../../../../data/docs/markdown.ts'

export const prerender = true
export function GET(): Response {
  const entries = methods.filter((method) => !method.unreleased)
  return markdownResponse(
    entries.map((method) => pageMarkdown(pageFor(method), true)).join('\n---\n\n'),
  )
}

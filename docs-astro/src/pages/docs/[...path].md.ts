import { type DocPage, pages } from '../../data/docs/catalog.ts'
import { markdownResponse, pageMarkdown } from '../../data/docs/markdown.ts'

export const prerender = true
export function getStaticPaths() {
  return pages.map((page) => ({ params: { path: page.slug }, props: { page } }))
}
export function GET({ props }: { props: { page: DocPage } }): Response {
  return markdownResponse(pageMarkdown(props.page))
}

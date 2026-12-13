import { markdownResponse } from '../../data/docs/markdown.ts'
import { indexMarkdown, problemMarkdown, problems } from '../../data/troubleshooting/index.ts'

export const prerender = true
export function getStaticPaths() {
  return [
    { params: { id: 'index' }, props: { text: indexMarkdown() } },
    ...problems.map((problem) => ({
      params: { id: problem.id },
      props: { text: problemMarkdown(problem) },
    })),
  ]
}
export function GET({ props }: { props: { text: string } }): Response {
  return markdownResponse(props.text)
}

import { measurementMarkdown, measurementPages } from '../../../data/measurement-pages.ts'

export function getStaticPaths() {
  return measurementPages
    .filter(({ href }) => href.startsWith('/scientific/'))
    .map(({ href }) => ({ params: { guide: href.split('/')[2] } }))
}

export function GET({ params }: { params: { guide: string } }): Response {
  return measurementMarkdown(`/scientific/${params.guide}/`)
}

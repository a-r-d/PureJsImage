/// <reference types="vite/client" />
import { integrations } from '../../data/integrations.ts'

export function getStaticPaths() {
  return integrations.map(({ slug }) => ({ params: { slug } }))
}

export function GET({ params }: { params: { slug: string } }): Response {
  const readmes = import.meta.glob<string>('../../../../packages/*/README.md', {
    query: '?raw',
    import: 'default',
    eager: true,
  })
  const source = readmes[`../../../../packages/${params.slug}/README.md`]
  if (!source) throw new Error(`Missing README for @purejsimage/${params.slug}`)
  return new Response(source, { headers: { 'Content-Type': 'text/markdown; charset=utf-8' } })
}

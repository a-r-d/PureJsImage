/// <reference types="vite/client" />
import { measurementGuides } from './measurement-guides.ts'

const pages: Record<string, string> = {
  '/cli/': 'cli',
  '/scientific/measurements/': 'workflow',
  '/scientific/raman/': 'raman',
  '/scientific/eds/': 'eds',
  '/scientific/spectral-windows/': 'spectral',
  '/scientific/hdf5/': 'hdf5',
  '/scientific/ome-zarr-writing/': 'conversion',
  '/scientific/reproducibility/': 'replay',
}

export const measurementPages = measurementGuides.filter(({ href }) => pages[href])
export function measurementDocument(href: string) {
  const key = pages[href]
  if (!key) throw new Error(`Unmapped scientific guide ${href}`)
  return `../../../docs/measurement-${key}.md`
}

export function measurementMarkdown(href: string) {
  const sources = import.meta.glob<string>('../../../docs/measurement-*.md', {
    query: '?raw',
    import: 'default',
    eager: true,
  })
  const raw = sources[measurementDocument(href)]
  if (!raw) throw new Error(`Missing guide for ${href}`)
  return new Response(raw, { headers: { 'Content-Type': 'text/markdown; charset=utf-8' } })
}

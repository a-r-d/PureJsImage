/// <reference types="vite/client" />
import { blogPosts } from '../data/blog.ts'
import { pages } from '../data/docs/catalog.ts'
import documentation from '../data/documentation-data.json' with { type: 'json' }
import { integrations } from '../data/integrations.ts'
import { measurementGuides } from '../data/measurement-guides.ts'
import { recipePath } from '../data/recipes.ts'
import { imageTasks } from '../data/tasks.ts'
import { tools } from '../data/tools.ts'
import { problemIndex } from '../data/troubleshooting/index.ts'
import apiSource from './api.astro?raw'

export const prerender = true

// Use the same method names and fragment IDs that the API page renders.
export function GET(): Response {
  const entries: { title: string; href: string; keywords: string; markdown?: string }[] = [
    {
      title: 'Brand assets',
      href: '/brand/',
      keywords: 'PureJsImage logo logos icon wordmark PNG SVG download',
    },
    {
      title: 'Make your first thumbnail',
      href: '/guides/#install',
      keywords: 'getting started install npm Node.js',
    },
    {
      title: 'Full API on one page',
      href: '/api/',
      keywords: 'createImageLibrary methods options',
    },
    {
      title: 'Set input byte and pixel limits',
      href: '/api/#limits',
      keywords:
        'maxInputBytes maxPixels maxDecodedBytes maxWidth maxHeight maxFrames maxAnimationPixels maxWebpHuffmanBytes ImageLimits untrusted files',
    },
    {
      title: 'Handle an image error',
      href: '/api/#errors',
      keywords:
        'ImageError LIMIT_EXCEEDED UNSUPPORTED_OPERATION UNSUPPORTED_FORMAT INVALID_INPUT TRUNCATED_INPUT unsupported format invalid input',
    },
    {
      title: 'Compare resize modes',
      href: '/resize-image-nodejs/#crop',
      keywords: 'fit fill cover contain inside outside padding',
    },
    {
      title: 'Peak memory, speed and image quality',
      href: '/performance/',
      keywords: 'compare benchmark memory RSS speed quality Jimp Sharp WASM',
    },
    {
      title: 'Use a browser worker',
      href: '/api/#entry-worker',
      keywords: 'createImageWorker serveImageWorker queue',
    },
    { title: 'JPEG XL tools', href: '/jpeg-xl/', keywords: 'jxl recompression lossless' },
    {
      title: 'Explore Hubble images in your browser',
      href: '/astronomy/',
      keywords: 'FITS ASDF XISF viewer stretch nebula galaxy astronomy bands',
    },
    {
      title: 'Plot a TESS light curve',
      href: '/astronomy/tess/',
      keywords: 'pi mensae transit photometry binary FITS table TIME SAP_FLUX',
    },
    {
      title: 'Astronomy images, cubes and spectra',
      href: '/scientific/astronomy/',
      keywords: 'JavaScript ASDF XISF astronomy Zarr sky radio frequency axes XRADIO',
    },
    {
      title: 'Read and write FITS files',
      href: '/scientific/fits/',
      keywords: 'fz gzip rice WCS TAN sky coordinates table HDU encodeFits writeFits',
    },

    {
      title: 'Contribute to PureJsImage',
      href: '/contributing/',
      keywords: 'contributors issues pull request test',
    },
    ...imageTasks(documentation.support.stableCodecNames),
    {
      title: 'Image processing integrations',
      href: '/integrations/',
      keywords: 'npm packages plugins middleware',
    },
    ...integrations.map(({ slug, title, description, keywords }) => ({
      title,
      href: `/integrations/${slug}/`,
      keywords: `@purejsimage/${slug} ${keywords} ${description}`,
      markdown: `/integrations/${slug}.md`,
    })),
    ...measurementGuides.map(({ title, href, keywords, markdown, version }) => ({
      title: `${title} (${version})`,
      href,
      keywords,
      markdown,
    })),
    {
      title: 'Read scientific files',
      href: '/scientific-formats/',
      keywords: documentation.support.scientificReaderFamilies
        .flatMap((family) => family.readerIds)
        .join(' '),
    },
  ]
  for (const { data, path, title } of pages) {
    if ('sections' in data)
      entries.push({
        title,
        href: path,
        keywords: `docs ${data.sections.map((section) => section.title).join(' ')}`,
      })
  }
  for (const [, id, title] of apiSource.matchAll(
    /<ApiMethod\s+id="([^"]+)">([^<]+)<\/ApiMethod>/gu,
  )) {
    if (!id || !title) continue
    const page = pages.find(({ data }) => 'signature' in data && data.id === id)
    const parameters =
      page && 'parameters' in page.data
        ? page.data.parameters.map((param) => param.name).join(' ')
        : ''
    entries.push({ title, href: page?.path ?? `/api/#${id}`, keywords: `api ${id} ${parameters}` })
  }
  for (const post of blogPosts) {
    const existing = entries.find(({ href }) => href === post.href)
    if (existing) existing.keywords += ` ${post.title}`
    else entries.push({ title: post.title, href: post.href, keywords: post.topic })
  }
  entries.push(
    { title: 'Free image tools', href: '/tools/', keywords: 'inspect compare test calculator' },
    ...tools.map(({ slug, title, keywords }) => ({ title, href: `/tools/${slug}/`, keywords })),
    {
      title: 'Analyze a scanned TIFF page with image-js',
      href: '/guides/image-js/',
      keywords: 'image-js imagejs grayscale pixels PackBits CCITT Group 4 ink regions',
    },
    {
      title: 'Image playground',
      href: '/playground/',
      keywords: 'try resize crop focal point quality change image code browser interactive example',
    },
    {
      title: 'Troubleshooting',
      href: '/troubleshooting/',
      keywords: 'fix error message symptom debugging problems',
      markdown: '/troubleshooting/index.md',
    },
    ...problemIndex.map(({ title, href, keywords, markdown }) => ({
      title,
      href,
      keywords,
      markdown,
    })),
  )
  return Response.json(
    entries.map((entry) => ({
      ...entry,
      markdown:
        entry.markdown ??
        pages.find((page) => page.path === entry.href)?.markdown ??
        recipePath(entry.href),
    })),
  )
}

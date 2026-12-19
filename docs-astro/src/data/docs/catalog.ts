import { basics } from './basics.ts'
import { editing } from './editing.ts'
import { encoders } from './encoders.ts'
import { formats } from './formats.ts'
import { geometry } from './geometry.ts'
import { helpers } from './helpers.ts'
import { integrations } from './integrations.ts'
import { io } from './io.ts'
import { introduction, science } from './overview.ts'
import { pixels } from './pixels.ts'
import { production } from './production.ts'
import type { Chapter, Method } from './types.ts'
import { workflows } from './workflows.ts'

// The examples target a published package, even when main has newer exports.
export const docsVersion = '0.27.0'
export const nodeSetup = 'Use Node.js 26 LTS for new projects. Node.js 22 and 24 also work.'
export const versionPath = `/docs/v/${docsVersion}/`
export const sample = '/assets/readme/whole-slide-viewer.jpg'
export const lake = '/fixtures/exif/orientation-1.jpg'
export const site = 'https://purejsimage.com'
export const docsUrl = (path: string) => new URL(path, site).href
export const methodUrl = (id: string) => `/docs/api/${id}/`

export const methodGroups = [
  { label: 'Input and metadata', items: io.filter((item) => !item.id.startsWith('to-')) },
  { label: 'Resize and transform', items: geometry },
  { label: 'Pixels and effects', items: pixels },
  { label: 'Encoding', items: [...encoders, ...formats] },
  { label: 'Output', items: io.filter((item) => item.id.startsWith('to-')) },
  { label: 'Image helpers', items: helpers },
  { label: 'Editing and output', items: editing },
]
export const methods = methodGroups.flatMap((group) => group.items)
export function methodById(id: string): Method {
  const method = methods.find((item) => item.id === id)
  if (!method) throw new Error(`Missing method ${id}`)
  return method
}
export const sourceUrl = (method: Method) =>
  `https://github.com/PureJsImage/PureJsImage/blob/${method.unreleased ? 'main' : `v${docsVersion}`}/${method.source}`

const api: Chapter = {
  id: 'api',
  title: 'API reference',
  summary:
    'Open a file or a byte array, choose your changes, then write the result. Select a method for its options, defaults, return value and a complete example.',
  sections: [
    ...methodGroups.map(({ label, items }) => ({
      id: label.toLowerCase().replaceAll(' ', '-'),
      title: label,
      text: '',
      links: items.map(({ id, name, summary }) => ({
        href: methodUrl(id),
        label: `${name}()`,
        summary,
      })),
    })),
    {
      id: 'measurements',
      title: 'Scientific measurements (unreleased)',
      text: 'These opt-in APIs require the development build. They are outside the npm 0.27.0 reference.',
      links: [
        { href: '/api/#entry-measurements', label: 'Measurement and stack writer imports' },
        { href: '/scientific/measurements/', label: 'Inspect a file, plan a job and verify it' },
      ],
    },
  ],
  related: [],
}

const agents: Chapter = {
  id: 'agents',
  title: 'Documentation for AI agents',
  summary:
    'Start with the version installed in your project. Run `npm ls purejsimage`, then retrieve the smallest example that answers your question.',
  sections: [
    {
      id: 'find',
      title: 'Find a page',
      text: 'Every page under /docs/ has a Markdown link. For example, use `/docs/api/resize.md` for the resize method. Resolve paths against `https://purejsimage.com/`. The index includes links to tutorials, methods and their Markdown files.',
      links: [
        { href: '/troubleshooting/index.json', label: 'Troubleshooting by symptom (JSON)' },
        { href: '/docs/index.md', label: 'Start here in Markdown' },
        { href: '/docs/index.json', label: 'Documentation index (JSON)' },
        {
          href: '/scientific/measurements/index.md',
          label: 'Unreleased measurement examples and the local CLI (Markdown)',
        },
        { href: '/llms.txt', label: 'Implementation guide and format notes' },
      ],
    },
    {
      id: 'versions',
      title: 'Check the package version',
      text: 'The versioned reference includes published methods only. Read the signature and parameter defaults, then check the format table for your input and output. Some formats can only be read.',
      links: [
        {
          href: `${versionPath}index.json`,
          label: `PureJsImage ${docsVersion} signatures and defaults (JSON)`,
        },
        {
          href: `${versionPath}api.md`,
          label: `PureJsImage ${docsVersion} method reference (Markdown)`,
        },
        {
          href: '/docs/v/0.26.0/index.json',
          label: 'Previous reference for PureJsImage 0.26.0 (JSON)',
        },
        { href: '/capabilities.json', label: 'Format support (JSON)' },
      ],
    },
    {
      id: 'projects',
      title: 'Choose a PureJsImage repository',
      text: 'Use the library for application code, LabViewer for browser workflows and the corpus to check image readers. The corpus also includes formats that the library cannot read yet.',
      links: [
        { href: 'https://github.com/PureJsImage', label: 'PureJsImage organization' },
        {
          href: 'https://github.com/PureJsImage/PureJsImage',
          label: 'TypeScript library and examples',
        },
        {
          href: 'https://github.com/PureJsImage/PureJsImage-LabViewer',
          label: 'LabViewer microscopy and geospatial apps',
        },
        {
          href: 'https://github.com/PureJsImage/PureJsImage-corpus',
          label: 'Image test corpus and independent measurements',
        },
      ],
    },
    {
      id: 'run',
      title: 'Run one example',
      text: 'Use Node.js paths or buffers on the server. In the browser, import the browser entry and pass files, blobs or bytes. Check the output dimensions and file size against the expected result. Set input limits before accepting uploads.',
      links: [
        { href: '/recipes/thumbnail.md', label: 'Node.js thumbnail' },
        { href: '/recipes/upload.md', label: 'Browser upload under 500 KB' },
        { href: '/recipes/lambda.md', label: 'Local Lambda handler' },
        { href: '/recipes/jimp.md', label: 'Jimp avatar' },
        { href: '/recipes/sharp.md', label: 'Sharp preview' },
      ],
    },
  ],
  related: ['open', 'resize', 'encode-to-size'],
}

export const chapterGroups = [
  { label: 'Getting started', items: [introduction, ...basics] },
  { label: 'Working with images', items: workflows },
  { label: 'Production', items: production },
  { label: 'Integrations and migration', items: integrations },
  { label: 'Scientific imaging', items: [science] },
]
export const chapters: readonly Chapter[] = [
  ...chapterGroups.flatMap((group) => group.items),
  agents,
  api,
]
export const chapterUrl = (id: string) => (id === 'index' ? '/docs/' : `/docs/${id}/`)

export function pageFor(data: Chapter | Method) {
  const method = 'signature' in data
  const path = method ? methodUrl(data.id) : chapterUrl(data.id)
  return {
    data,
    path,
    slug: path.slice('/docs/'.length, -1) || 'index',
    markdown: method ? `/docs/api/${data.id}.md` : `/docs/${data.id}.md`,
    title: method ? `${data.name}()` : data.title,
  }
}
export const pages = [...chapters, ...methods].map(pageFor)
export type DocPage = ReturnType<typeof pageFor>

export function exampleSetup(method: Method) {
  if (method.unreleased)
    return 'Use a source checkout containing this method. Run `npm ci` and `npm run build`, then save this module in the repository root as `example.mjs` and run `node example.mjs`.'
  const install = `npm install purejsimage@${docsVersion}`
  return method.runtime === 'Browser'
    ? `Run \`${install}\` in a browser project with an ES module bundler.`
    : `Use Node.js 22 or newer. In an empty folder, run \`${install}\`, save this as \`example.mjs\` and run \`node example.mjs\`.`
}

export function sampleFor(method: Method) {
  if (!method.example.includes('photo.jpg')) return
  return method.runtime === 'Browser'
    ? 'Serve the sample at /photo.jpg.'
    : 'Save the sample as photo.jpg beside the script.'
}

export function linksFor(data: Method | Chapter) {
  const links = data.related.map((id) => {
    const method = methodById(id)
    return {
      href: methodUrl(id),
      label: `${method.name}()${method.unreleased ? ' (unreleased)' : ''}`,
    }
  })
  if ('signature' in data) {
    if (['resize', 'crop', 'jpeg', 'png', 'auto-orient', 'to-blob'].includes(data.id)) {
      links.push({
        href: data.id === 'png' ? '/playground/#format=png' : '/playground/',
        label: 'Try the image playground',
      })
    }
    if (data.guide) links.push(data.guide)
    links.push({ href: `/api/#${data.id}`, label: 'Full API reference' })
  }
  return links
}

export const isWorkflow = (chapter: Chapter) => workflows.some((item) => item.id === chapter.id)
export const workflowSetup = `Use Node.js 22 or newer with \`npm install purejsimage@${docsVersion}\`. Save this as \`example.mjs\` and run \`node example.mjs\`.`

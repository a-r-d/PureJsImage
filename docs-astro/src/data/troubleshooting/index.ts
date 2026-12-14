import { docsUrl, sample } from '../docs/catalog.ts'
import { browser } from './browser.ts'
import { deployment } from './deployment.ts'
import { server } from './server.ts'
import type { Problem } from './types.ts'
import { uploads } from './uploads.ts'

export const groups = [
  { id: 'uploads', title: 'File size and uploads', items: uploads },
  { id: 'browser', title: 'Browser and Canvas', items: browser },
  { id: 'server', title: 'Node.js and deployment', items: [...deployment, ...server] },
]

export const problems = groups.flatMap((group) => group.items)
export const home = '/troubleshooting/'
export const problemUrl = (id: string) => `${home}${id}/`
export const markdownUrl = (id: string) => `${home}${id}.md`
export const problemIndex = groups.flatMap((group) =>
  group.items.map((problem) => ({
    title: problem.title,
    category: group.title,
    href: problemUrl(problem.id),
    markdown: markdownUrl(problem.id),
    keywords: problem.keywords,
    answer: problem.answer,
    runtime: problem.runtime,
  })),
)

export function samplesFor(problem: Problem) {
  const links = problem.links.filter(
    (link) => link.href.startsWith('/fixtures/') || link.href.endsWith('.heic'),
  )
  if (problem.code.includes('photo.jpg') && !problem.links.some((link) => link.href === sample)) {
    links.unshift({ href: sample, label: 'Sample JPEG (photo.jpg)' })
  }
  return links
}

const link = ({ href, label }: { href: string; label: string }) => `- [${label}](${docsUrl(href)})`

export function problemMarkdown(p: Problem) {
  const assets = samplesFor(p)
  return `${[
    `# ${p.title}`,
    p.answer,
    '## Why this happens',
    p.cause,
    '## How to fix it',
    p.steps.map((step, i) => `${i + 1}. ${step}`).join('\n'),
    `## Try it in ${p.runtime === 'Browser' ? 'the browser' : p.runtime === 'Terminal' ? 'a terminal' : 'Node.js'}`,
    p.setup,
    assets.map(link).join('\n'),
    [p.runtime === 'Terminal' ? '```bash' : '```js', p.code.trim(), '```'].join('\n'),
    '## Check the result',
    p.check,
    '## Related guides',
    p.links
      .filter((item) => !assets.includes(item))
      .map(link)
      .join('\n'),
    `[Read on the website](${docsUrl(problemUrl(p.id))}) · [All fixes](${docsUrl(markdownUrl('index'))})`,
  ]
    .filter(Boolean)
    .join('\n\n')}\n`
}

export function indexMarkdown() {
  return `${[
    '# Troubleshoot image processing in JavaScript',
    'Pick the symptom that matches your input. Each example lists the tools and versions you need.',
    ...groups.flatMap((group) => [
      `## ${group.title}`,
      group.items.map((p) => link({ href: markdownUrl(p.id), label: p.title })).join('\n'),
    ]),
    `[Troubleshooting index in JSON](${docsUrl(`${home}index.json`)})`,
  ].join('\n\n')}\n`
}

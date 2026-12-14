import {
  chapters,
  chapterUrl,
  type DocPage,
  docsUrl,
  docsVersion,
  exampleSetup,
  isWorkflow,
  lake,
  linksFor,
  methods,
  methodUrl,
  nodeSetup,
  pageFor,
  sample,
  sampleFor,
  sourceUrl,
  versionPath,
  workflowSetup,
} from './catalog.ts'
import { developmentNotes } from './editing.ts'
import type { Method } from './types.ts'

const fence = (code: string, language = 'js') =>
  [`\`\`\`${language}`, code.trim(), '```'].join('\n')
const link = (url: string, label: string) => `[${label}](${docsUrl(url)})`
const list = (links: readonly { label: string; href: string; summary?: string }[]) =>
  links
    .map(({ href, label, summary }) => `- ${link(href, label)}${summary ? ` ${summary}` : ''}`)
    .join('\n')

function methodBody(method: Method, pinned: boolean) {
  const sampleText = sampleFor(method)
  const lines = [
    fence(method.signature, 'ts'),
    !pinned &&
      developmentNotes[method.id] &&
      `## Unreleased options\n\nThese options require a build from source. The example below works with the published package.\n\n${developmentNotes[method.id]}`,
    '## Example',
    exampleSetup(method),
    sampleText && `${link(sample, 'Download the sample JPEG')}. ${sampleText}`,
    method.example.includes('caption.ttf') && 'Supply a TrueType font named caption.ttf.',
    fence(method.example),
    `**Expected result**  \n${method.expected}`,
    '## Parameters',
    ...method.parameters.map(
      (p) =>
        `- \`${p.name}\` (\`${p.type}\`). ${p.description}${p.default === undefined ? '' : ` Default \`${p.default}\`.`}`,
    ),
    !method.parameters.length && 'No parameters.',
    '## Returns',
    method.returns,
    '## Memory',
    method.memory,
    '## Common mistake',
    method.pitfall,
    link(sourceUrl(method), 'Source code'),
  ]
  if (!pinned) lines.push('## See also', list(linksFor(method)))
  return lines
}

export function pageMarkdown(page: DocPage, pinned = false): string {
  const { data, title, path } = page
  const isMethod = 'signature' in data
  const version =
    isMethod && data.unreleased
      ? 'Unreleased. Requires a build from source.'
      : `PureJsImage ${docsVersion}`
  const lines: Array<string | false | undefined> = [`# ${title}`, version, data.summary]
  if (isMethod) lines.push(...methodBody(data, pinned))
  else {
    for (const section of data.sections) {
      lines.push(`## ${section.title}`, section.text)
      if (data.id === 'index' && section.code) {
        lines.push(
          `${nodeSetup} Run \`npm install purejsimage@${docsVersion}\`. Save the ${link(lake, 'sample JPEG')} as lake.jpg. Save the code as avatar.mjs and run \`node avatar.mjs\`.`,
        )
      }
      if (section.code && isWorkflow(data)) {
        lines.push(workflowSetup)
        if (section.code.includes('photo.jpg'))
          lines.push(`Save the ${link(sample, 'sample JPEG')} as photo.jpg.`)
      }
      if (section.code) lines.push(fence(section.code))
      if (section.expected) lines.push(section.expected)
      if (section.links) lines.push(list(section.links))
    }
    if (data.related.length) lines.push('## See also', list(linksFor(data)))
    if (data.id === 'index') {
      lines.push(
        '## All topics',
        list(
          chapters
            .filter((item) => item !== data)
            .map((item) => ({ href: pageFor(item).markdown, label: item.title })),
        ),
        link('/docs/index.json', 'Documentation index (JSON)'),
        link(`${versionPath}index.json`, `API ${docsVersion} (JSON)`),
      )
    }
  }
  if (!pinned)
    lines.push(
      `${link(path, 'Read on the website')} · ${link('/docs/index.md', 'Documentation home')}`,
    )
  return `${lines.filter(Boolean).join('\n\n')}\n`
}

export function reference(pinned = false) {
  return {
    version: docsVersion,
    scope: pinned ? 'published' : 'published and unreleased',
    ...(!pinned && {
      unreleasedOptions: developmentNotes,
      versions: [
        {
          version: docsVersion,
          index: `${versionPath}index.json`,
          markdown: `${versionPath}api.md`,
        },
      ],
      topics: chapters.map((data) => ({
        title: data.title,
        summary: data.summary,
        href: chapterUrl(data.id),
        markdown: pageFor(data).markdown,
      })),
      troubleshooting: '/troubleshooting/index.json',
      capabilities: '/capabilities.json',
    }),
    methods: methods
      .filter((data) => !pinned || !data.unreleased)
      .map((data) => ({
        name: data.name,
        signature: data.signature,
        summary: data.summary,
        version: data.unreleased ? 'unreleased' : docsVersion,
        parameters: data.parameters,
        returns: data.returns,
        exampleRuntime: data.runtime,
        source: sourceUrl(data),
        href: methodUrl(data.id),
        markdown: pageFor(data).markdown,
      })),
  }
}

export const markdownResponse = (body: string) =>
  new Response(body, { headers: { 'Content-Type': 'text/markdown; charset=utf-8' } })

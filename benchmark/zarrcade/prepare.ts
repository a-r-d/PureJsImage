import { copyFile, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// Only touch fresh Zarrcade galleries. Keep the hosted example outside the site build.
const hosted = process.argv.includes('--hosted')
const directory = hosted ? 'benchmark/.tmp/zarrcade/gallery' : 'benchmark/.tmp/docs-site/gallery'
const file = join(directory, 'config.json')
const config: unknown = JSON.parse(await readFile(file, 'utf8'))
if (
  !config ||
  typeof config !== 'object' ||
  !('viewers' in config) ||
  !Array.isArray(config.viewers) ||
  !('dataUrl' in config) ||
  config.dataUrl !== ''
)
  throw new Error('Start with a fresh Zarrcade gallery')

const viewer = {
  name: 'PureJsImage',
  icon: 'purejsimage.svg',
  urlTemplate: hosted
    ? 'https://purejsimage.com/ome-zarr/#url={ENCODED_URL}'
    : 'http://127.0.0.1:4541/ome-zarr/#url={ENCODED_URL}',
  enabled: true,
}
await copyFile('docs-astro/public/favicon.svg', join(directory, 'icons', viewer.icon))
await copyFile('benchmark/zarrcade/slides.csv', join(directory, 'slides.csv'))
await writeFile(
  file,
  JSON.stringify(
    {
      ...config,
      title: 'Public slides from The Jackson Laboratory (CC BY 4.0)',
      dataUrl: 'slides.csv',
      data: { pathColumn: 'path', thumbnailColumn: 'thumbnail' },
      display: { titleColumn: 'name' },
      viewers: [...config.viewers, viewer],
    },
    null,
    2,
  ),
)

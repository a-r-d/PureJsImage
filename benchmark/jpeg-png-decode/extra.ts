// Prepare the independent inputs and synthetic color stress cases outside the checkout.
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'

const root = process.argv[2]
if (!root) throw new Error('Expected the inputs directory')
mkdirSync(root, { recursive: true })
for (const name of ['portrait-2400x3000', 'tundra-4000x3000', 'old-faithful-6000x4000']) {
  copyFileSync(`benchmark/corpus/files/${name}.jpg`, join(root, `${name}.jpg`))
}
const screenshots =
  'https://raw.githubusercontent.com/microsoft/playwright/dcbcc870499b8c4f05da35d9a52cc9c930cc5b7a/docs/src/images'
for (const file of ['release-notes-1.59-dashboard', 'speedboard', 'timeline']) {
  const response = await fetch(`${screenshots}/${file}.png`)
  if (!response.ok) throw new Error(`HTTP ${response.status} fetching ${file}`)
  writeFileSync(join(root, `${file}.png`), new Uint8Array(await response.arrayBuffer()))
}
for (const name of ['1f680', '1f986', '1f30d', '1f4f8', '1f642', '1f4ca', '1f9ea', '1f4bb']) {
  const url = `https://raw.githubusercontent.com/twitter/twemoji/v14.0.2/assets/72x72/${name}.png`
  const response = await fetch(url)
  if (!response.ok) throw new Error(`HTTP ${response.status} fetching ${url}`)
  writeFileSync(join(root, `${name}.png`), new Uint8Array(await response.arrayBuffer()))
}
for (const [name, width, height, range, profile] of [
  ['dark', 1024, 768, 16, 'srgb'],
  ['tiny', 32, 31, 256, 'srgb'],
  ['p3', 1024, 768, 256, 'p3'],
] as const) {
  const raw = { width, height, channels: 3 } as const
  const data = Buffer.from(
    Uint8Array.from({ length: width * height * 3 }, (_, i) => (31 * i + (i >> 8)) % range),
  )
  const image = sharp(data, { raw }).withIccProfile(profile)
  await image
    .clone()
    .png()
    .toFile(join(root, `${name}.png`))
  await image.jpeg().toFile(join(root, `${name}.jpg`))
}

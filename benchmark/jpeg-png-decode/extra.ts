// Prepare the independent inputs and synthetic color stress cases outside the checkout.
import { copyFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'

const root = process.argv[2]
if (!root) throw new Error('Expected the inputs directory')
mkdirSync(root, { recursive: true })
for (const name of ['portrait-2400x3000', 'tundra-4000x3000', 'old-faithful-6000x4000']) {
  copyFileSync(`benchmark/corpus/files/${name}.jpg`, join(root, `${name}.jpg`))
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

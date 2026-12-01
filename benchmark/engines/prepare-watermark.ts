import { readFile } from 'node:fs/promises'
import { PNG } from 'pngjs'
import { allFixtures, fixturePath, readManifest, sha256 } from '../lib/corpus.ts'

const fixture = allFixtures(await readManifest()).find((f) => f.id === 'transparent-logo-1200x480')
if (!fixture) throw new Error('Missing transparent-logo watermark fixture')
const input = await readFile(fixturePath(fixture))
if (sha256(input) !== fixture.expected.sha256)
  throw new Error('Incorrect watermark fixture SHA-256')
const logo = PNG.sync.read(input)
const small = new PNG({ width: 200, height: 80 })
for (let y = 0; y < small.height; y++) {
  for (let x = 0; x < small.width; x++) {
    const i = ((y * 6 + 3) * logo.width + x * 6 + 3) * 4
    logo.data.copy(small.data, (y * small.width + x) * 4, i, i + 4)
  }
}
process.stdout.write(PNG.sync.write(small))

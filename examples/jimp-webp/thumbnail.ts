import { readFile, writeFile } from 'node:fs/promises'
import { JimpWithWebp } from './format.ts'

const [source, destination] = process.argv.slice(2)
if (!source || !destination) throw new Error('Usage: node dist/thumbnail.js input.jpg preview.webp')

const image = await JimpWithWebp.read(await readFile(source))
if (image.width > 320) image.resize({ w: 320 })
const bytes = await image.getBuffer('image/webp', { quality: 80 })
const preview = await JimpWithWebp.read(bytes)
await writeFile(destination, bytes, { flag: 'wx' })
console.log(`${preview.width} × ${preview.height}, ${bytes.length} bytes`)

// Run manually with Node 24 and Info-ZIP. The site serves the resulting static files.
import { execFileSync } from 'node:child_process'
import { copyFile, mkdir, utimes, writeFile } from 'node:fs/promises'
import { jpegCodec } from '../src/codec-entries/jpeg.ts'
import { createImageLibrary } from '../src/index.ts'
import { rasterizeSvg } from '../src/svg/index.ts'

const scene = rasterizeSvg(`<svg width="384" height="256" xmlns="http://www.w3.org/2000/svg">
  <rect width="384" height="256" fill="#8595ff"/>
  <circle cx="56" cy="52" r="27" fill="#ffca58"/>
  <g fill="#fff7e9">
    <circle cx="319" cy="44" r="19"/><circle cx="342" cy="50" r="13"/>
    <rect x="281" y="51" width="80" height="12"/><circle cx="298" cy="51" r="12"/>
    <rect x="99" y="74" width="45" height="5"/><rect x="119" y="68" width="14" height="8"/>
  </g>
  <path d="M0 147L55 97L116 134L215 30L290 109L325 84L384 133V181H0Z" fill="#4d43bf"/>
  <path d="M215 30L290 109L267 132L229 76L195 119Z" fill="#372e88"/>
  <path d="M158 90L215 30L265 83L229 70L213 87L202 70Z" fill="#fff7e9"/>
  <path d="M0 118L91 146L153 159L226 147L294 108L384 119V197H0Z" fill="#252359"/>
  <rect y="165" width="384" height="91" fill="#48d5cf"/>
  <path d="M384 165L234 165L191 181L288 181L202 198L384 184Z" fill="#249ca4"/>
  <path d="M0 135L81 156L114 181L194 205L0 241Z" fill="#447e52"/>
  <path d="M0 175L86 185L163 214L213 256H0Z" fill="#193e35"/>
  <g fill="#173136">
    <path d="M10 193L39 103L68 193ZM65 198L85 129L105 198ZM103 207L120 153L137 207Z"/>
  </g>
  <path d="M251 216H308L296 226H259Z" fill="#252359"/>
  <path d="M277 180V212H254Z" fill="#ff694e"/>
  <path d="M281 194V212H298Z" fill="#fff7e9"/>
  <path d="M191 230H246V233H191ZM283 235H309V238H283ZM335 216H375V219H335Z" fill="#fff7e9"/>
</svg>`)
const upright = createImageLibrary([jpegCodec]).fromRaw(scene.data, scene)
// Store the inverse transform. 5 and 7 reflect across the two diagonals.
const stored = [
  upright,
  upright.flop(),
  upright.rotate(180),
  upright.flip(),
  upright.rotate(90).flop(),
  upright.rotate(270),
  upright.rotate(90).flip(),
  upright.rotate(90),
]

const root = new URL('../docs-astro/public/fixtures/exif/', import.meta.url)
await mkdir(root, { recursive: true })
const files: string[] = []
for (const [index, image] of stored.entries()) {
  const tag = index + 1
  const jpeg = await image.jpeg({ quality: 94, chromaSubsampling: '444' }).toBuffer()
  // APP1 with a little-endian TIFF header, one SHORT (Orientation 0x0112), no next IFD.
  const exif = Buffer.from(
    'ffe1002245786966000049492a0008000000010012010300010000000000000000000000',
    'hex',
  )
  exif.writeUInt16LE(tag, 28)
  const name = `orientation-${tag}.jpg`
  await writeFile(new URL(name, root), Buffer.concat([jpeg.subarray(0, 2), exif, jpeg.subarray(2)]))
  files.push(name)
}
await copyFile(new URL('../LICENSE', import.meta.url), new URL('LICENSE', root))
files.push('LICENSE')
for (const file of files) await utimes(new URL(file, root), 946684800, 946684800)
const zip = execFileSync('zip', ['-X', '-q', '-', ...files], {
  cwd: root,
  env: { ...process.env, TZ: 'UTC' },
})
await writeFile(new URL('exif-orientation.zip', root), zip)

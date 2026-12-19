// Rebuild only from the exact upstream member named in docs/measurement-raman.md.
// No original WDF blocks are copied. Only the grid spacing and binned data remain.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { open, writeFile } from 'node:fs/promises'
import { wdfMap } from '../benchmark/scientific/wdf-map.ts'

const input = process.argv[2]
if (!input) throw new Error('Pass the original Delignified_SE-acetylated_map.wdf')
const file = await open(input, 'r')
const source = Buffer.alloc(92_799_313)
try {
  assert.equal((await file.stat()).size, source.length)
  let filled = 0
  while (filled < source.length) {
    const { bytesRead } = await file.read(source, filled, source.length - filled, filled)
    assert(bytesRead > 0)
    filled += bytesRead
  }
} finally {
  await file.close()
}
assert.equal(
  createHash('sha256').update(source).digest('hex'),
  '6650527b089053c73911ea16687deb312499263f6b3ab4776bc28873f7f2b0be',
)
assert.equal(source.readUInt32LE(60), 1015)
const offset = (tag: string) => {
  let pos = 0
  while (pos < source.length) {
    if (source.toString('ascii', pos, pos + 4) === tag) return pos + 16
    pos += Number(source.readBigUInt64LE(pos + 8))
  }
  throw new Error('Missing ' + tag)
}
const values = offset('DATA')
const shifts = offset('XLST') + 8
const map = offset('WMAP')
assert.equal(source.readUInt32LE(shifts - 4), 1)
assert.equal(source.readUInt32LE(map), 0)
for (const field of [32, 36]) assert.equal(source.readUInt32LE(map + field), 150)
for (const field of [20, 24]) assert.equal(source.readFloatLE(map + field), Math.fround(0.3))

const width = 75,
  height = 56,
  bands = 128
const { bytes, dataOffset, shiftOffset } = wdfMap(width, height, bands, 'x')
const out = new DataView(bytes.buffer)
const wmap = 512 + 16
const firstOrigin = 512 + 64 + 20 + 24
const record = 24 + width * height * 8
for (const field of [20, 24]) out.setFloat32(wmap + field, 0.6, true)
for (let k = 0; k < bands; k++) {
  const center = 522 + 3 * k
  out.setFloat32(shiftOffset + 4 * k, source.readFloatLE(shifts + 4 * center), true)
}
for (let y = 0; y < height; y++) {
  for (let x = 0; x < width; x++) {
    const p = y * width + x
    out.setFloat64(firstOrigin + 8 * p, x * 0.6, true)
    out.setFloat64(firstOrigin + record + 8 * p, y * 0.6, true)
    for (let k = 0; k < bands; k++) {
      let sum = 0
      for (let row = 0; row < 2; row++) {
        for (let col = 0; col < 2; col++) {
          const cell = (19 + 2 * y + row) * 150 + 2 * x + col
          const start = values + 4 * (cell * 1015 + 521 + k * 3)
          for (let j = 0; j < 3; j++) sum += source.readFloatLE(start + 4 * j)
        }
      }
      out.setFloat32(dataOffset + 4 * (p * bands + k), sum / 12, true)
    }
  }
}
await writeFile('docs-astro/public/measurements/v1/wood.wdf', bytes)
console.log(bytes.length, createHash('sha256').update(bytes).digest('hex'))

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const [inputs, base, candidate] = process.argv.slice(2)
if (!inputs || !base || !candidate)
  throw new Error('Expected inputs, base and candidate directories')
const source = (root: string) => pathToFileURL(resolve(root, 'src')).href
const before: typeof import('../../src/codecs/icc.ts') = await import(
  `${source(base)}/codecs/icc.ts`
)
const after: typeof import('../../src/codecs/icc.ts') = await import(
  `${source(candidate)}/codecs/icc.ts`
)
for (const file of ['lino.icc', 'lcms.icc']) {
  const profile = readFileSync(join(inputs, file))
  const scalar = before.parseRgbIccTransform(profile)
  const owned = after.ownRgbIccTransform(after.parseRgbIccTransform(profile))
  assert.equal(owned.method, 'matrix')
  const pixels = new Uint8Array(65536 * 3)
  let changed = 0
  for (let red = 0; red < 256; red++) {
    for (let gb = 0; gb < 65536; gb++) {
      pixels[gb * 3] = red
      pixels[gb * 3 + 1] = gb >>> 8
      pixels[gb * 3 + 2] = gb & 255
    }
    const expected = pixels.slice()
    const actual = pixels.slice()
    before.applyRgbIcc(expected, scalar)
    after.applyRgbIcc(actual, owned)
    assert.equal(Buffer.compare(expected, actual), 0, `${file} red=${red}`)
    for (let i = 0; i < pixels.length; i += 3) {
      if (
        pixels[i] !== actual[i] ||
        pixels[i + 1] !== actual[i + 1] ||
        pixels[i + 2] !== actual[i + 2]
      )
        changed++
    }
  }
  console.log(file, createHash('sha256').update(profile).digest('hex'), 256 ** 3, changed)
}
const png = async (root: string) => {
  const api: typeof import('../../src/index.ts') = await import(`${source(root)}/index.ts`)
  const codec: typeof import('../../src/codecs/png.ts') = await import(
    `${source(root)}/codecs/png.ts`
  )
  return api.createImageLibrary([codec.pngCodec])
}
// Node can batch short writes differently at level 6. Keep every other
// chunk (including CRCs) and compare the complete compressed stream.
const parts = (png: Buffer) => {
  const ancillary = [png.subarray(0, 8)]
  const compressed: Buffer[] = []
  for (let i = 8; i < png.length; ) {
    const end = i + 12 + png.readUInt32BE(i)
    assert(end <= png.length)
    if (png.toString('ascii', i + 4, i + 8) === 'IDAT')
      compressed.push(png.subarray(i + 8, end - 4))
    else ancillary.push(png.subarray(i, end))
    i = end
  }
  return { headers: Buffer.concat(ancillary), stream: Buffer.concat(compressed) }
}
const [original, updated] = await Promise.all([png(base), png(candidate)])
for (const name of [
  'logo',
  'workbench-alpha',
  'hdr-gray',
  'viewer-indexed',
  'zarr-trns',
  '1009-lino',
  'art-short',
  'decode',
]) {
  const bytes: Buffer = readFileSync(join(inputs, `${name}.png`))
  for (const palette of [true, false]) {
    for (const compressionLevel of [5, 6]) {
      const encode = async (library: typeof original): Promise<Buffer> =>
        Buffer.from(await (await library.open(bytes)).png({ palette, compressionLevel }).toBuffer())
      const expected: Buffer = await encode(original)
      const actual = await encode(updated)
      if (compressionLevel === 5) assert.equal(Buffer.compare(expected, actual), 0, name)
      const reference = parts(expected)
      const output = parts(actual)
      assert.equal(Buffer.compare(reference.headers, output.headers), 0, name)
      assert.equal(Buffer.compare(reference.stream, output.stream), 0, name)
      console.log(
        name,
        palette,
        compressionLevel,
        actual.equals(expected) ? 'identical' : 'IDAT splitting',
        createHash('sha256').update(actual).digest('hex'),
        createHash('sha256').update(output.stream).digest('hex'),
      )
    }
  }
}

// Node 24, from the repository root. Omit directory to download the originals.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { type FitsHeaderValue, openFits } from '../../../src/scientific/formats/fits.ts'
import { encodeFits } from '../../../src/scientific/formats/fits-writer.ts'

const root = 'docs-astro/public/fixtures/astronomy'
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const directory = process.argv[2]
const region = { x: 852, y: 1032, width: 384, height: 320 }
const bands = [
  {
    band: 'i',
    filter: 'F814W',
    archive: '5ca52a6064aedcd66dc3600831035367fdc30cbb2313cfc7512849cd566d7a84',
    hash: '517e5bf2fada9436cefb65693c36ab8fa6d6fe00f55f211d00685921b60cdb0f',
  },
  {
    band: 'v',
    filter: 'F555W',
    archive: '2bf62924eadb07df2666b8fd414fa88c11ec056b4c717f103281c1e4e2cc0087',
    hash: '82ea3c2f8d2f75f28b1a6a8f89c817ec2627be04f496f457a97c7e95c6247b40',
  },
  {
    band: 'b',
    filter: 'F435W',
    archive: '85e664c2de637a1d87b81405481bd287539ef9e217108d2333ec62739fd90b7f',
    hash: '3b031a6d346353057d8ec9bcddadde0ce5fa5d68c9f6ec661de5ac9a2ec0490b',
  },
]
async function download(file: string) {
  const response = await fetch(`https://archive.stsci.edu/pub/hlsp/m51/version1/${file}`)
  if (!response.ok) throw new Error(`Archive download failed with ${response.status}`)
  return new Uint8Array(await response.arrayBuffer())
}
for (const { band, filter, archive, hash } of bands) {
  const output = join(root, `m51-${filter.toLowerCase()}.fits`)
  if (directory === '--check') {
    const sample = await readFile(output)
    assert.equal(sha(sample), hash)
    const file = await openFits(sample)
    assert.deepEqual(file.hdus[0]?.dimensions, [region.width, region.height])
    assert.equal(file.hdus[0]?.bitpix, -32)
    console.log(output, sha(sample))
    continue
  }
  const file = `h_m51_${band}_s20_drz_sci.fits`
  const input = directory ? await readFile(join(directory, file)) : await download(file)
  assert.equal(sha(input), archive)
  const image = await (await openFits(input)).openImage(0)
  assert.equal(image.bitpix, -32)
  assert.deepEqual(image.hdu.dimensions, [2150, 3050])
  const header: Record<string, FitsHeaderValue> = { FILTER: filter }
  for (const key of [
    'OBJECT',
    'TELESCOP',
    'INSTRUME',
    'BUNIT',
    'EQUINOX',
    'DATE-OBS',
    'EXPTIME',
    'PHOTFLAM',
    'PHOTPLAM',
    'CTYPE1',
    'CTYPE2',
    'CRVAL1',
    'CRVAL2',
    'CRPIX1',
    'CRPIX2',
    'CD1_1',
    'CD1_2',
    'CD2_1',
    'CD2_2',
  ]) {
    const value = image.hdu.cards.find((c) => c.keyword === key)?.value
    assert(value !== undefined, key)
    header[key] = value
  }
  assert.equal(header.CTYPE1, 'RA---TAN')
  assert.equal(header.CTYPE2, 'DEC--TAN')
  header.CRPIX1 = Number(header.CRPIX1) - region.x
  header.CRPIX2 = Number(header.CRPIX2) - region.y
  const sample = await encodeFits({
    dimensions: [region.width, region.height],
    sampleType: 'float32',
    blocks: image.readPlane({ ...region, t: 0, z: 0 }),
    header,
    checksum: true,
    comments: [
      'NASA, ESA, S. Beckwith (STScI), and the Hubble Heritage Team',
      '(STScI/AURA) via MAST. https://archive.stsci.edu/prepds/m51/',
      'CC BY 4.0 https://creativecommons.org/licenses/by/4.0/',
    ],
    history: [
      `Source ${file}, zero-based crop (852,1032).`,
      'TAN grid only. Omitted SIP terms without a -SIP axis label.',
    ],
  })
  const hdu = (await openFits(sample)).hdus[0]
  assert(hdu)
  for (let i = 0; i < region.height; i++) {
    const row: number = hdu.dataByteOffset + i * region.width * 4
    const origin = image.hdu.dataByteOffset + ((i + region.y) * 2150 + region.x) * 4
    assert.deepEqual(
      sample.subarray(row, row + region.width * 4),
      new Uint8Array(input.buffer, input.byteOffset + origin, region.width * 4),
    )
  }
  console.log(output, sha(sample), sample.length)
  assert.equal(sha(sample), hash)
  await writeFile(output, sample)
}

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { openZipArchive } from '../../../src/archive/zip.ts'
import { type FitsHdu, openFits } from '../../../src/scientific/formats/fits.ts'
import { MemorySource } from '../../../src/source.ts'

const output = 'docs-astro/public/fixtures/astronomy'
const directory = process.argv[2]
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const license = 'https://creativecommons.org/licenses/by/4.0/'
const galaxyUrl = 'https://archive.stsci.edu/pub/hlsp/m51/version1/'
const nebulaUrl = 'https://esahubble.org/static/projects/fits_liberator/datasets/eagle/'
const samples = [
  {
    name: 'galaxy.fits',
    hash: '4231fcbd83b9f0b1c5d3aeac21e778f87fabb943ffdd650fe6254e5de1c767e1',
    object: 'Whirlpool Galaxy (M51)',
    instrument: 'ACS',
    x: 120,
    y: 96,
    bin: 4,
    width: 696,
    height: 472,
    gain: 512,
    credit: [
      'NASA, ESA, S. Beckwith (STScI), and the Hubble Heritage Team',
      '(STScI/AURA) via MAST. https://archive.stsci.edu/prepds/m51/',
    ],
    bands: [
      {
        filter: 'F814W',
        file: 'h_m51_i_s20_drz_sci.fits',
        hash: '5ca52a6064aedcd66dc3600831035367fdc30cbb2313cfc7512849cd566d7a84',
      },
      {
        filter: 'F555W',
        file: 'h_m51_v_s20_drz_sci.fits',
        hash: '2bf62924eadb07df2666b8fd414fa88c11ec056b4c717f103281c1e4e2cc0087',
      },
      {
        filter: 'F435W',
        file: 'h_m51_b_s20_drz_sci.fits',
        hash: '85e664c2de637a1d87b81405481bd287539ef9e217108d2333ec62739fd90b7f',
      },
    ],
  },
  {
    name: 'nebula.fits',
    hash: 'f90f3ce259129606c43730d081dfbf9c3e1cf122aedd124a5e912057651eb9ff',
    object: 'Eagle Nebula (M16)',
    instrument: 'WFPC2',
    x: 80,
    y: 32,
    bin: 1,
    width: 720,
    height: 480,
    gain: 16,
    credit: [
      'Jeff Hester and Paul Scowen (Arizona State University), and NASA/ESA',
      'https://esahubble.org/projects/fits_liberator/eagledata/',
    ],
    bands: [
      {
        filter: 'F656N',
        file: '656nmos.zip',
        hash: '55a6f5f751220980e2307fae9f98d680c9e884898a48a4d0c40b687eaa91ba83',
      },
    ],
  },
] as const

type Sample = (typeof samples)[number]

async function original(file: string, hash: string) {
  const zip = file === '656nmos.zip'
  let bytes: Uint8Array
  if (directory) {
    bytes = await readFile(join(directory, file))
  } else {
    const response = await fetch((zip ? nebulaUrl : galaxyUrl) + file)
    if (!response.ok) throw new Error(`${file} returned HTTP ${response.status}`)
    bytes = new Uint8Array(await response.arrayBuffer())
  }
  assert.equal(sha256(bytes), hash, file)
  if (zip) bytes = await (await openZipArchive(new MemorySource(bytes))).read('656nmos.fits')
  const image = await (await openFits(bytes)).openImage(0)
  assert.equal(image.sampleType, 'float32')
  return image
}

// One fixed-size primary header for these two demo cutouts.
function header(sample: Sample, hdu: FitsHdu) {
  const { x, y, width, height, bin, gain, bands } = sample
  function number(key: string) {
    const value = hdu.cards.find((entry) => entry.keyword === key)?.value
    assert(typeof value === 'number', key)
    return value
  }
  function card(key: string, value: number | string) {
    const field =
      typeof value === 'string' ? `'${value.padEnd(8)}'` : String(value).toUpperCase().padStart(20)
    return `${key.padEnd(8)}= ${field}`
  }

  // Rotate 90 degrees clockwise about pixel centers. FITS pixel centers start at 1.
  const cube = bands.length > 1
  const cards = [
    'SIMPLE  =                    T',
    card('BITPIX', 16),
    card('NAXIS', cube ? 3 : 2),
    card('NAXIS1', width),
    card('NAXIS2', height),
    ...(cube ? [card('NAXIS3', bands.length)] : []),
    card('BZERO', 32768),
    card('OBJECT', sample.object),
    card('TELESCOP', 'HST'),
    card('INSTRUME', sample.instrument),
    ...bands.map((band, i) => card(cube ? `FILTER${i + 1}` : 'FILTER', band.filter)),
    card('CTYPE1', 'RA---TAN'),
    card('CTYPE2', 'DEC--TAN'),
    card('CRVAL1', number('CRVAL1')),
    card('CRVAL2', number('CRVAL2')),
    card('CRPIX1', (number('CRPIX2') - y - 0.5) / bin + 0.5),
    card('CRPIX2', height + 0.5 - (number('CRPIX1') - x - 0.5) / bin),
    card('CD1_1', number('CD1_2') * bin),
    card('CD1_2', -number('CD1_1') * bin),
    card('CD2_1', number('CD2_2') * bin),
    card('CD2_2', -number('CD2_1') * bin),
    ...(cube ? [card('CTYPE3', 'FILTER'), card('CD3_3', 1)] : []),
    ...sample.credit.map((line) => `COMMENT ${line}`),
    `COMMENT CC BY 4.0 ${license}`,
    'HISTORY PureJsImage demo. Approximate sky coordinates from first filter.',
    `HISTORY Crop zero-based (${x}, ${y}), average ${bin}x${bin} blocks, rotate 90 degrees CW.`,
    `HISTORY Multiply by ${gain}, round to unsigned 16-bit. Display use only.`,
    'END',
  ]
  assert(cards.length <= 36 && cards.every((line) => line.length <= 80))
  return cards
    .map((line) => line.padEnd(80))
    .join('')
    .padEnd(2880)
}

async function prepare(sample: Sample) {
  const { x, y, width, height, bin, gain, bands } = sample
  const size = width * height
  const bytes = Buffer.alloc(2880 * (1 + Math.ceil((size * bands.length * 2) / 2880)))
  const sums = new Float64Array(size)
  for (const [plane, band] of bands.entries()) {
    const image = await original(band.file, band.hash)
    if (plane === 0) bytes.write(header(sample, image.hdu), 'ascii')
    sums.fill(0)
    for await (const block of image.readPlane({
      z: 0,
      t: 0,
      x,
      y,
      width: height * bin,
      height: width * bin,
    })) {
      const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
      for (let row = 0; row < block.height; row++) {
        const column = Math.floor((block.y + row - y) / bin)
        for (let i = 0; i < block.width; i++) {
          const index = (height - 1 - Math.floor(i / bin)) * width + column
          sums[index] = (sums[index] ?? 0) + view.getFloat32(row * block.stride + i * 4)
        }
      }
    }
    for (let index = 0; index < size; index++) {
      const value = Math.round(((sums[index] ?? 0) * gain) / (bin * bin))
      assert(value > 0 && value <= 65535, 'Missing coverage or sample outside uint16')
      bytes.writeInt16BE(value - 32768, 2880 + 2 * (plane * size + index))
    }
  }
  return bytes
}

const checkOnly = directory === '--check'
if (!checkOnly) await mkdir(output, { recursive: true })
for (const sample of samples) {
  const path = join(output, sample.name)
  const bytes = checkOnly ? await readFile(path) : await prepare(sample)
  assert.equal(sha256(bytes), sample.hash, path)
  const result = await (await openFits(bytes)).openImage(0)
  assert.equal(result.sampleType, 'uint16')
  assert.deepEqual(
    [result.sizeX, result.sizeY, result.sizeZ],
    [sample.width, sample.height, sample.bands.length],
  )
  if (!checkOnly) await writeFile(path, bytes)
  console.log(sample.name, bytes.length, sample.hash)
}

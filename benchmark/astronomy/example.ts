// From the repository root with Node.js 24, run npm run build, then
// node benchmark/astronomy/example.ts
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { createImageLibrary } from 'purejsimage'
import { pngCodec } from 'purejsimage/codecs/png'
import { createScientificLibrary, renderScientificPlane } from 'purejsimage/scientific'
import {
  astroPlane,
  celestialFitsHeader,
  createCelestialWcs,
} from 'purejsimage/scientific/astronomy'
import { createScientificPathContext } from 'purejsimage/scientific/node'
import { fitsReader, openFits } from 'purejsimage/scientific/readers/fits'
import { encodeFits } from 'purejsimage/scientific/writers/fits'

const science = createScientificLibrary({ readers: [fitsReader] })
const output = '.tmp/astronomy-example/m51-f555w'
await mkdir('.tmp/astronomy-example', { recursive: true })

// F555W is the second filter in this particular cube. Cut out the main spiral.
const region = { x: 48, y: 48, width: 448, height: 384 }
const { width, height } = region
const expected = createHash('sha256')
const context = await createScientificPathContext(
  'docs-astro/public/fixtures/astronomy/galaxy.fits',
)
const file = await openFits(context.primary.source)
console.table(file.hdus.map(({ index, dimensions }) => ({ index, dimensions })))
const green = await file.openImageSlice(0, [1])
const wcs = createCelestialWcs(green.hdu)
const input = await science.open(context)
try {
  const point = { x: 272, y: 240, width: 1, height: 1 }
  const pixel = await astroPlane(green).read(point)
  assert.equal(pixel.mask?.[0], 1)
  assert.equal(pixel.data[0], 6223)
  console.log('F555W sample', pixel.data[0], wcs.pixelToSky(point.x, point.y))
  const primary = input.datasets[0]
  assert(primary)
  const cube = await input.openDataset(primary.id)
  assert.equal(cube.descriptor.sampleType, 'uint16')
  const strips = cube.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: [{ axisId: 'axis-3', index: 1 }],
    ...region,
  })

  // Keep the numeric samples in FITS row order. The reader returns packed
  // big-endian uint16 strips. The writer supplies the FITS unsigned offset.
  async function* checkedStrips() {
    for await (const strip of strips) {
      assert.equal(strip.stride, width * 2)
      expected.update(strip.data)
      yield strip
    }
  }
  const fits = await encodeFits({
    dimensions: [width, height],
    sampleType: 'uint16',
    blocks: checkedStrips(),
    // Move the reference pixel with the crop and omit the filter axis.
    header: {
      ...celestialFitsHeader(green.hdu, region),
      OBJECT: 'Whirlpool Galaxy (M51)',
      FILTER: 'F555W',
    },
    checksum: true,
    comments: [
      'NASA, ESA, S. Beckwith (STScI), and the Hubble Heritage Team',
      '(STScI/AURA) via MAST. https://archive.stsci.edu/prepds/m51/',
      'CC BY 4.0 https://creativecommons.org/licenses/by/4.0/',
    ],
    history: ['Cutout of the quantized PureJsImage galaxy.fits demo at (48, 48).'],
  })
  await writeFile(`${output}.fits`, fits)
} finally {
  await input.close?.()
}

// Reopen the file and compare every decoded sample before applying a palette.
const savedContext = await createScientificPathContext(`${output}.fits`)
const saved = await science.open(savedContext)
try {
  const cutout = await (await openFits(savedContext.primary.source)).openImage(0)
  assert.deepEqual(
    createCelestialWcs(cutout.hdu).pixelToSky(0, 0),
    wcs.pixelToSky(region.x, region.y),
  )
  const primary = saved.datasets[0]
  assert(primary)
  const image = await saved.openDataset(primary.id)
  assert.equal(image.descriptor.sampleType, 'uint16')
  assert.deepEqual(
    image.descriptor.axes.map((axis) => axis.length),
    [width, height],
  )
  const plane = { displayAxes: ['x', 'y'], fixedIndices: [] } as const
  const actual = createHash('sha256')
  for await (const strip of image.readPlane(plane)) actual.update(strip.data)
  assert.equal(actual.digest('hex'), expected.digest('hex'))
  console.log(`${output}.fits preserves all ${width * height} uint16 samples`)

  const display = await renderScientificPlane(image, {
    plane,
    range: { mode: 'percentile', low: 1, high: 99.5 },
    scale: 'asinh',
    palette: 'magma',
  })
  // Only the PNG needs a display buffer. FITS row zero goes at the bottom.
  const rgb = new Uint8Array(width * height * 3)
  for await (const row of display.pixels) {
    rgb.set(row.data, (height - 1 - row.y) * width * 3)
  }
  await createImageLibrary([pngCodec])
    .fromRaw(rgb, { width, height, format: 'rgb8' })
    .png()
    .toFile(`${output}.png`)
  console.log(`${output}.png shows the cutout in false color`)
} finally {
  await saved.close?.()
}

import { createImageLibrary } from 'purejsimage'
import { pngCodec } from 'purejsimage/codecs/png'
import { createScientificLibrary, renderScientificPlane } from 'purejsimage/scientific'
import { createScientificPathContext } from 'purejsimage/scientific/node'
import { fitsReader } from 'purejsimage/scientific/readers/fits'

const science = createScientificLibrary({ readers: [fitsReader] })
const file = await science.open(await createScientificPathContext('observation.fits'))
try {
  const first = file.datasets[0]
  if (!first) throw new Error('No supported image found')
  const image = await file.openDataset(first.id)
  const [x, y, ...extra] = image.descriptor.axes
  if (!x || !y) throw new Error('Expected an image with X and Y axes')
  if (x.length * y.length > 16_000_000) throw new Error('Select a smaller region for this preview')
  const fixedIndices = extra.map((axis) => ({ axisId: axis.id, index: 0 }))
  const display = await renderScientificPlane(image, {
    plane: { displayAxes: ['x', 'y'], fixedIndices },
    range: { mode: 'percentile', low: 1, high: 99 },
    palette: 'magma',
  })
  const { width, height } = display
  const rgb = new Uint8Array(width * height * 3)
  for await (const row of display.pixels) {
    // FITS row zero appears at the bottom of this preview.
    rgb.set(row.data, (height - 1 - row.y) * width * 3)
  }
  await createImageLibrary([pngCodec])
    .fromRaw(rgb, { width, height, format: 'rgb8' })
    .png()
    .toFile('preview.png')
} finally {
  await file.close?.()
}

import { writeFile } from 'node:fs/promises'
import { openFits } from 'purejsimage/scientific/readers/fits'
import { fold, plot } from './curve.ts'

const response = await fetch('https://purejsimage.com/fixtures/tess/pi-mensae.fits.gz')
if (!response.ok) throw new Error(`Could not load TESS data (HTTP ${response.status})`)
const file = await openFits(new Uint8Array(await response.arrayBuffer()))
const table = await file.openTable(1)
if (table.rowCount !== 20076) throw new Error('Expected the Pi Mensae Sector 1 observation')
const rows = await table.readRows({
  count: table.rowCount,
  columns: ['TIME', 'PDCSAP_FLUX', 'QUALITY'],
})

const curve = fold(rows)
await writeFile('transit.svg', plot(curve))
console.log(`${curve.usable} of ${rows.length} rows usable, ${curve.points.length} in view`)
console.log(`Median within one hour of transit: ${curve.center} ppm`)

import { readFile } from 'node:fs/promises'
import { measureSpectralFile } from './index.ts'

// Exercise the same portable function against the small checked-in map.
const path = process.argv[2] ?? 'tests/fixtures/scientific-containers/raman.wdf'
const file = new File([Uint8Array.from(await readFile(path))], 'input.wdf')
const request: unknown = JSON.parse(
  await readFile(new URL('./raman.json', import.meta.url), 'utf8'),
)
const { summary } = await measureSpectralFile('wdf', file, request)
const ratio = summary.products.at(-1)
if (ratio?.valid !== 4 || ratio.minimum !== 3 || ratio.maximum !== 3)
  throw new Error('Unexpected Raman ratio')
console.log(JSON.stringify(summary))

const map = process.argv[3] ?? 'tests/fixtures/scientific-containers/bcf-map.bcf'
const bcf = new File([Uint8Array.from(await readFile(map))], 'map.bcf')
const eds: unknown = JSON.parse(await readFile(new URL('./eds.json', import.meta.url), 'utf8'))
const measurement = await measureSpectralFile('bcf', bcf, eds)
const spatial = measurement.summary.products.at(-1)
if (spatial?.valid !== 6 || spatial.minimum !== -3 / 40 || spatial.maximum !== 6 / 10)
  throw new Error('Unexpected EDS ratio')
console.log(JSON.stringify(measurement.summary))

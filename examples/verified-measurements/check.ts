import { readFile, readdir } from 'node:fs/promises'
import { measureSentinelScene, measureSpectralFile } from './index.ts'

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

const directory = process.argv[4] ?? 'tests/fixtures/optical'
const scene: File[] = []
for (const name of await readdir(directory, { recursive: true })) {
  if (!/MTD_(MSIL2A|TL)\.xml$|_(B04_10m|B08_10m|SCL_20m)\.jp2$/u.test(name)) continue
  const bytes = Uint8Array.from(await readFile(`${directory}/${name}`))
  scene.push(new File([bytes], `scene.SAFE/${name.replaceAll('\\', '/')}`))
}
const requestNdvi: unknown = JSON.parse(
  await readFile(new URL('./ndvi.json', import.meta.url), 'utf8'),
)
const ndvi = await measureSentinelScene(scene, requestNdvi)
if (ndvi.summary.products[0]?.valid !== 4 || ndvi.summary.embeddedSampleBytes !== 66)
  throw new Error('Unexpected Sentinel-2 NDVI')
console.log(JSON.stringify(ndvi.summary))

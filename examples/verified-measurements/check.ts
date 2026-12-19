import { readFile } from 'node:fs/promises'
import { measureRamanFile } from './index.ts'

// Exercise the same portable function against the small checked-in map.
const path = process.argv[2] ?? 'tests/fixtures/scientific-containers/raman.wdf'
const file = new File([Uint8Array.from(await readFile(path))], 'input.wdf')
const request: unknown = JSON.parse(
  await readFile(new URL('./raman.json', import.meta.url), 'utf8'),
)
const { summary } = await measureRamanFile(file, request)
const ratio = summary.products.at(-1)
if (ratio?.valid !== 4 || ratio.minimum !== 3 || ratio.maximum !== 3)
  throw new Error('Unexpected Raman ratio')
console.log(JSON.stringify(summary))

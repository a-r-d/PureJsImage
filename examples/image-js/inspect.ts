import { openAsBlob } from 'node:fs'
import { inkRegions, readPage } from './scan.ts'

const [path, page] = process.argv.slice(2)
if (!path || !page) throw new Error('Usage: node inspect.ts scan.tif 2')

const image = await readPage(await openAsBlob(path), Number(page))
for (const { origin, surface } of inkRegions(image)) {
  console.log(`(${origin.column}, ${origin.row}) ${surface} pixels`)
}

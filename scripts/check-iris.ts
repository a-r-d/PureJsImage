import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { irisFixture } from '../tests/helpers/iris.ts'
import { checkIris, irisReferences } from '../tests/helpers/iris-oracle.ts'

const root = resolve(process.argv[2] ?? '../PureJsImage-corpus', '.cache/blobs/sha256')
const [radar, control] = irisReferences
const file = await readFile(resolve(root, radar.source.slice(0, 2), radar.source))
await checkIris(new Blob([file]), radar)
await checkIris(new Blob([irisFixture()]), control)
console.log(
  'Verified IRIS CAPPI coordinates, 68,120 samples and masks, bounded windows and all 256 codes.',
)

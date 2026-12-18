import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { checkLegacyRecords, legacyHash } from '../tests/helpers/netcdf4-legacy.ts'

const root = resolve(process.argv[2] ?? '../PureJsImage-corpus', '.cache/blobs/sha256')
const data = await readFile(resolve(root, legacyHash.slice(0, 2), legacyHash))
await checkLegacyRecords(new Blob([data]))
console.log(
  'Verified 83 legacy NetCDF-4 arrays, 1,154 samples, masks, dimension references and bounded reads.',
)

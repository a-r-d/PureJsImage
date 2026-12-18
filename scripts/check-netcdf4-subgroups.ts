import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { checkSubgroupFile, subgroupFiles } from '../tests/helpers/netcdf4-subgroups.ts'

const root = resolve(process.argv[2] ?? '../PureJsImage-corpus', '.cache/blobs/sha256')
for (const ref of subgroupFiles) {
  const file = await readFile(resolve(root, ref.input.slice(0, 2), ref.input))
  await checkSubgroupFile(ref, new Blob([file]))
  console.log(
    `Verified ${ref.name} native samples, masks, windows and dimension links against netCDF4 and h5py.`,
  )
}

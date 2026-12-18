import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { checkComplexFile, complexFiles } from '../tests/helpers/complex-geotiff-oracle.ts'

const root = resolve(process.argv[2] ?? '../PureJsImage-corpus', '.cache/blobs/sha256')
for (const ref of complexFiles) {
  const file = await readFile(resolve(root, ref.input.slice(0, 2), ref.input))
  await checkComplexFile(ref, new Blob([file]))
  console.log(
    `Verified ${ref.name} native ${ref.type} components, mask and registration against Rasterio.`,
  )
}

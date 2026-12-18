import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { verifyRaster } from '../tests/helpers/tiled-oracle.ts'
import { tiledReferences } from '../tests/helpers/tiled-references.ts'

const root = resolve(process.argv[2] ?? '../PureJsImage-corpus', '.cache/blobs/sha256')
let samples = 0
for (const ref of tiledReferences) {
  const file = await readFile(resolve(root, ref.input.slice(0, 2), ref.input))
  samples += await verifyRaster(new Blob([file]), ref)
}
console.log(
  'Verified',
  tiledReferences.length,
  'tiled rasters and',
  samples,
  'samples and masks against Rasterio.',
)

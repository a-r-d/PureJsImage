import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { nitfReferences } from '../tests/helpers/nitf-references.ts'
import { verifyNitf, verifyRaster } from '../tests/helpers/tiled-oracle.ts'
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
  'rasters and',
  samples,
  'samples and masks against Rasterio.',
)
let native = 0
for (const ref of nitfReferences) {
  const file = await readFile(resolve(root, ref.input.slice(0, 2), ref.input))
  native += await verifyNitf(new Blob([file]), ref)
}
console.log(
  'Verified',
  nitfReferences.length,
  'NITF files and',
  native,
  'sample components against Rasterio.',
)

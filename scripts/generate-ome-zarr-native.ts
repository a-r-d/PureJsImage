// Generate the two cases checked by PureJsImage-corpus oracles/verify_ome_export.py --native.
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { writeOmeZarrStack } from '../src/scientific/ome-zarr/index.ts'
import { createOmeZarrDirectorySink } from '../src/scientific/ome-zarr/node.ts'
import { nativeStack } from '../tests/helpers/ome-zarr-native.ts'

const root = process.argv[2]
if (!root || process.argv.length !== 3) throw new Error('Pass one new directory path')
await mkdir(root, { mode: 0o700 })
for (const type of ['uint16', 'float32'] as const) {
  const { dataset } = nativeStack(type)
  const sink = createOmeZarrDirectorySink(join(root, type))
  const { verifiedChunks, chunkTableSha256 } = await writeOmeZarrStack(dataset, sink, {
    conversion: { fidelity: 'report', tileWidth: 3, tileHeight: 2 },
  })
  console.log(JSON.stringify({ type, verifiedChunks, chunkTableSha256 }))
}

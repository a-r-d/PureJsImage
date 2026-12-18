import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { checkRpcFile, rpcInput } from '../tests/helpers/rpc-geotiff.ts'

const root = resolve(process.argv[2] ?? '../PureJsImage-corpus', '.cache/blobs/sha256')
const bytes = await readFile(resolve(root, rpcInput.slice(0, 2), rpcInput))
await checkRpcFile(new Blob([bytes]))
console.log(
  'Verified 92 RPC doubles, 400 byte samples, all-valid pixels and the lower right window.',
)

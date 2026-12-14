# HEIC grid crop on an iPhone 12 Pro photo

This measures the experimental decoder on the checked-in 4032 × 3024 greyhound
photo. The 256 × 256 crop at (1024, 1024) fits in one of its 48 HEVC tiles.
Tile selection preserved the original pixels. A later deblocking fix changed
some samples by up to three levels. After that fix every decoded YUV sample
in all 48 tiles matched FFmpeg 7.1.5. The updated crop still reads one tile.

| Revision | Bytes requested | Reads | Warm median | Output MP/s | Peak RSS |
| --- | ---: | ---: | ---: | ---: | ---: |
| `6190f175` | 1,594,214 | 258 | 808 ms | 0.081 | 137.2 MiB |
| With tile selection and HEVC changes | 46,355 | 164 | 409 ms | 0.160 | 101.1 MiB |
| After per-block deblocking correction | 46,355 | 164 | 396 ms | 0.166 | 95.2 MiB |

The byte counts include container and configuration reads from an in-memory
source. A buffered file or HTTP source can fetch more. These timings include
decoder creation, ICC conversion and hashing. They exclude loading the file,
orientation, resizing and encoding. This shared Linux x64 host ran Node.js
24.22.3 on a Xeon Platinum 8573C. Wall times varied under load. The savings
in requested bytes are specific to this crop. Full-image decoding still reads
all 48 tiles.

## Reproduce

Save the following as `measure.ts` at the repository root. Run
`node --expose-gc measure.ts` for the current revision and
`node --expose-gc measure.ts before` for the earlier revisions. Repeat in
reverse order. The final row uses two new runs on the same host.
Collect the median of the 16 warm times across
the two runs per revision and the highest absolute process RSS. Divide
65.536 by the median milliseconds to get output megapixels per second.

```ts
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { experimentalHeicCodec } from './src/codec-entries/experimental/heic.ts'
import { defaultImageLimits } from './src/limits.ts'

const input = readFileSync('benchmark/corpus/files/iphone12-greyhounds-4032x3024.heic')
let reads = 0
let bytes = 0
const source = {
  size: input.length,
  async read(offset: number, length: number) {
    reads++
    bytes += length
    return input.subarray(offset, offset + length)
  },
}
const crop = { x: 1024, y: 1024, width: 256, height: 256 }
for (let run = 0; run < 9; run++) {
  global.gc?.()
  const start = performance.now()
  reads = bytes = 0
  const hash = createHash('sha256')
  const decoder = await experimentalHeicCodec.createDecoder?.(source, defaultImageLimits)
  if (!decoder) throw new Error('HEIC decoder unavailable')
  for await (const block of decoder.decode(crop)) hash.update(block.data)
  const ms = performance.now() - start
  const expected = process.argv[2] === 'before'
    ? '634b843eb7ca77b9d82f0f59a9fccb621f462f5743d637fc743b824a7a48c2ee'
    : 'afb97db9df2fccf328818ae6e94640b021a2bea46d66331d2337daaf9caafd9c'
  if (hash.digest('hex') !== expected) {
    throw new Error('Unexpected crop pixels')
  }
  console.log(run === 0 ? 'cold' : 'warm', ms, bytes, reads, process.resourceUsage().maxRSS / 1024)
}
```

// Run one case per process, e.g. node --expose-gc benchmark/avif/decode-workflows.ts grid warm
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { setImmediate } from 'node:timers/promises'
import { avifCodec } from '../../src/codecs/avif.ts'
import { createNodeImageLibrary } from '../../src/node-image.ts'

// Golden RGBA hashes from ed3c0d90. Keep input reads and hashing outside the timed section.
const cases = [
  // Large filtered images from the pinned corpus, with RGBA from a00b606d.
  {
    name: 'filtered4k',
    file: 'libavif-bounded-filtered-yuv420-3840x2160.avif',
    sha256: 'fa0ee4c2f74aef92f77ce700eb60f001b6502db9c5d540b43bdddb59fdcc3880',
  },
  {
    name: 'alpha4k',
    file: 'ms-bbb-alpha-inverted.avif',
    sha256: 'b341b84d50447573b3ae0e70a8b259beb408c489d95b89b9f7c8afaa170cf0b4',
  },
  {
    name: 'alpha10',
    file: 'linku-plum-10bpc-alpha-full.avif',
    sha256: 'e9ea241d0f0b623f4813a15ada72323dd2483ee19f8246fba66b842f596ab940',
  },
  // Same 10-bit input with native RGBA16 output. Hash from f34ae5f7.
  {
    name: 'alpha10-rgba16',
    file: 'linku-plum-10bpc-alpha-full.avif',
    sha256: 'dfa71a59c4870518d472f85af37475306717427953d9999e0edaf89156758c3e',
  },
  {
    name: 'grid',
    file: 'sofa_grid1x5_420.avif',
    sha256: '3b16d4f8373d59b796883602e24b9a38debc0772631967b886daf6e3bd2282ca',
  },
  {
    name: 'fox',
    file: 'fox.profile0.8bpc.yuv420.avif',
    sha256: 'cd94cd9d459af6338f77cf401749656b647f88b9e357c737a0a88c34584a46ec',
  },
  {
    name: 'kodak',
    file: 'kodim03_yuv420_8bpc.avif',
    sha256: '47e9bd0a4f371bc44abd8afeb3d1e271c94b423bd60f3edff7761cfbdcbe2375',
  },
]
const [name, mode] = process.argv.slice(2)
const fixture = cases.find((item) => item.name === name)
if (!fixture || (mode !== 'cold' && mode !== 'warm') || !globalThis.gc)
  throw new Error(
    'Run node --expose-gc benchmark/avif/decode-workflows.ts <grid|fox|kodak|filtered4k|alpha4k|alpha10|alpha10-rgba16> <cold|warm>',
  )
const images = createNodeImageLibrary([avifCodec])
const input = await readFile(new URL(`../corpus/files/avif/${fixture.file}`, import.meta.url))
const expected = fixture.sha256

async function measure() {
  const start = performance.now()
  const image = await images.open(
    input,
    name === 'alpha10-rgba16' ? { colorOutput: 'preserve' } : undefined,
  )
  const { data, width, height } = await (name === 'grid'
    ? image.crop({ x: 81, y: 655, width: 192, height: 96 })
    : image
  ).toRaw()
  const elapsed = performance.now() - start
  if (createHash('sha256').update(data).digest('hex') !== expected)
    throw new Error('Decoded pixels differ from baseline')
  return { elapsed, pixels: width * height }
}

if (mode === 'warm') for (let i = 0; i < 4; i++) await measure()
for (let i = 0; i < 4; i++) {
  await setImmediate()
  globalThis.gc()
}
const baseline = process.memoryUsage()
const samples = []
for (let i = 0; i < (mode === 'cold' ? 1 : 7); i++) samples.push(await measure())
samples.sort((a, b) => a.elapsed - b.elapsed)
const median = samples[samples.length >> 1]
if (!median) throw new Error('Missing measurement')
console.log(
  JSON.stringify({
    name,
    mode,
    ms: median.elapsed,
    megapixelsPerSecond: median.pixels / median.elapsed / 1000,
    peakRssMiB: process.resourceUsage().maxRSS / 1024,
    baseline,
    final: process.memoryUsage(),
    sha256: expected,
  }),
)

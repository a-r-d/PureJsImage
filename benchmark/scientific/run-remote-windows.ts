// node benchmark/scientific/run-remote-windows.ts streamline|wood <path> [trials] [delay ms]
// The parent pins the input and checks successful transfers at the server.
// Each client holds one document open. There is no cache flush between crops.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpus } from 'node:os'
import { promisify } from 'node:util'
import { ScientificReaderRegistry } from '../../src/scientific/reader.ts'
import { wdfReader } from '../../src/scientific/readers/wdf.ts'
import type { ImageSource } from '../../src/source.ts'
import { imageSourceIdentity } from '../../src/source-identity.ts'
import { HttpRangeSource, type HttpRangeSourceStats } from '../../src/sources/http-range.ts'
import { CountingImageSource } from '../scientific-readers/sources.ts'
import { serveFixture } from './loopback.ts'
import { fused, separate } from './window-comparison.ts'

// PureJsImage-corpus 3b67512, oracles/remote_windows.py. The peaks span
// five and seven channels on both maps, the backgrounds three and four.
const fixtures = {
  streamline: {
    input: '857acee66c0c4fa7b009cb68f1eb6ac2493769271de0e0ef81902e64a0890f80',
    bounds: [
      [1022.390625, 1030.3359375],
      [1118.990234375, 1122.8994140625],
      [1309.2734375, 1320.5966796875],
      [1491.345703125, 1496.82421875],
    ],
    jump: [29, 30, 16, 19],
    hashes: {
      start: '40042b37ed4939ccb4fb58582c094596fcdfa1e98568c379915c34bb474891ae',
      pan: '0d20e9d2a3b5ea7ac107c5319d0e5bc330942c31205b9ba06f5670ea83da7c62',
      jump: 'b39ce28f1f3b1521fb219d506c0c1cbd7ba5cc9dec79ddc985d37dbcd54cf61d',
      point: 'a6ee74d82e467011df4b10470440075427b7a4a198807e0eeb98983d55ea1a37',
    },
  },
  wood: {
    input: '6650527b089053c73911ea16687deb312499263f6b3ab4776bc28873f7f2b0be',
    bounds: [
      [2087.47265625, 2093],
      [1911.65625, 1914.517578125],
      [1528.6337890625, 1537.869140625],
      [1127.162109375, 1132.1435546875],
    ],
    jump: [134, 131, 16, 19],
    hashes: {
      start: 'cd069495591f8657e58d4a8359c4f5ef0e5f0dfa4091762d105bf380ccbf864d',
      pan: '2211e3615f23f6f3debcdb0b6b7c6b0747b8221dca89bf4262cfaaafdc34b62d',
      jump: '13d5e6f0662b308c22ac08f1f998f08acad670638f97f28ab9f439299b2e32b7',
      point: '1ff8efb22c5a36ced4e7e4bf8b8a3d5e7be29a476752cd36881c9754fc4dcfc1',
    },
  },
} as const
const [name, path, trialText = '5', latencyText = '25', index, strategy] = process.argv.slice(2)
if ((name !== 'streamline' && name !== 'wood') || !path)
  throw new Error('Expected streamline or wood and the corresponding WDF path')
const fixture = fixtures[name]
const trials = Number(trialText),
  delayMs = Number(latencyText)
assert(Number.isSafeInteger(trials) && trials >= 1 && trials <= 50)
const policies = [
  { pageKiB: 256, cacheMiB: 1, adaptive: false },
  { pageKiB: 256, cacheMiB: 4, adaptive: false },
  { pageKiB: 256, cacheMiB: 16, adaptive: false },
  { pageKiB: 64, cacheMiB: 1, adaptive: false },
  { pageKiB: 64, cacheMiB: 1, adaptive: true },
]
const crops = {
  start: [2, 3, 16, 19],
  pan: [11, 12, 16, 19],
  jump: fixture.jump,
  point: [4, 5, 1, 1],
} as const
const sequence = ['start', 'start', 'pan', 'jump', 'point', 'start'] as const

function task(crop: keyof typeof crops) {
  const [x, y, width, height] = crops[crop]
  const [a, bgA, b, bgB] = fixture.bounds
  return {
    spectralAxis: 'shift',
    unit: 'cm⁻¹',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], x, y, width, height },
    windows: [
      { name: 'a', from: a[0], to: a[1], reduction: 'sum' },
      { name: 'bgA', from: bgA[0], to: bgA[1], reduction: 'mean' },
      { name: 'b', from: b[0], to: b[1], reduction: 'sum' },
      { name: 'bgB', from: bgB[0], to: bgB[1], reduction: 'mean' },
    ],
    corrections: [
      { name: 'left', peak: 'a', background: 'bgA' },
      { name: 'right', peak: 'b', background: 'bgB' },
    ],
    ratios: [{ name: 'ratio', numerator: 'left', denominator: 'right' }],
  } as const
}

function digest(values: Float64Array, valid: Uint8Array) {
  const data = new Uint8Array(values.length * 9)
  const view = new DataView(data.buffer)
  const pixels = values.length / 7
  for (let p = 0; p < pixels; p++)
    for (let k = 0; k < 7; k++) {
      const i = k * pixels + p
      const value = values[i] ?? Number.NaN
      const bit = Number(Number.isFinite(value))
      assert.equal(valid[i], bit)
      const offset = (p * 7 + k) * 9
      view.setFloat64(offset, bit ? value : 0)
      data[offset + 8] = bit
    }
  return createHash('sha256').update(data).digest('hex')
}

async function client(url: string, mode: 'fused' | 'separate') {
  const policy = policies[Number(index)]
  assert(policy)
  const measure = mode === 'fused' ? fused : separate
  const maxCacheBytes = policy.cacheMiB * 1048576
  assert(global.gc)
  global.gc()
  const baseline = process.memoryUsage()
  const t = performance.now()
  const remote = await HttpRangeSource.open(url, {
    blockBytes: policy.pageKiB * 1024,
    maxCacheBytes,
    ...(policy.adaptive
      ? { rangePolicy: { kind: 'adaptive' as const, maxBlockBytes: 262144 } }
      : {}),
  })
  let counter = new CountingImageSource(remote)
  let previous: HttpRangeSourceStats | undefined
  const source: ImageSource = {
    size: remote.size,
    [imageSourceIdentity]: counter[imageSourceIdentity],
    read: (...args) => counter.read(...args),
  }
  function snapshot(ms: number) {
    const {
      readCalls,
      requestedBytes,
      returnedBytes,
      uniqueSourceBytesTouched,
      largestIndividualReadBytes,
    } = counter.snapshot
    assert.equal(requestedBytes, returnedBytes)
    const stats = remote.stats
    assert(stats.cacheBytes <= maxCacheBytes)
    const row = {
      ms,
      readCalls,
      requestedBytes,
      uniqueSourceBytesTouched,
      largestIndividualReadBytes,
      requests: stats.requests - (previous?.requests ?? 0),
      transferBytes: stats.transferBytes - (previous?.transferBytes ?? 0),
      firstTimeBytes: stats.uniqueBytes - (previous?.uniqueBytes ?? 0),
      hits: stats.cacheHits - (previous?.cacheHits ?? 0),
      cacheBytes: stats.cacheBytes,
      memory: process.memoryUsage(),
      peakRssKiB: process.resourceUsage().maxRSS,
    }
    counter = new CountingImageSource(remote)
    previous = stats
    return row
  }
  const doc = await new ScientificReaderRegistry([wdfReader]).open({
    primary: { source, id: 'map' },
    readerId: wdfReader.descriptor.id,
  })
  const steps = []
  try {
    const dataset = await doc.openDataset('image')
    const open = snapshot(performance.now() - t)
    for (const crop of sequence) {
      const request = task(crop)
      const pixels = request.selection.width * request.selection.height
      const values = new Float64Array(pixels * 7)
      const valid = new Uint8Array(values.length)
      const start = performance.now()
      const plan = await measure(dataset, request, values, valid, [5, 7])
      const io = snapshot(performance.now() - start)
      const hash = digest(values, valid)
      assert.equal(hash, fixture.hashes[crop])
      assert(io.largestIndividualReadBytes <= 1048576)
      if (mode === 'fused') {
        assert.equal(plan?.channels, 19)
        assert.equal(io.uniqueSourceBytesTouched, io.requestedBytes)
      }
      if (crop === 'point') assert.equal(io.requestedBytes, 19 * 4)
      // At 16 MiB the query pages survive on either map. Metadata pages can still be evicted.
      // At 1 MiB even the first rectangular sweep evicts earlier pages.
      if (crop === 'start' && steps.length > 0) {
        if (policy.cacheMiB === 16) assert.equal(io.requests, 0)
        if (policy.cacheMiB === 1) assert(io.requests > 0)
      }
      steps.push({ crop, hash, pixels, ...io })
    }
    const { requests, transferBytes, uniqueBytes } = remote.stats
    console.log(
      JSON.stringify({
        name,
        input: fixture.input,
        trial: trials,
        policy,
        mode,
        delayMs,
        node: process.version,
        platform: process.platform,
        cpu: cpus()[0]?.model,
        baseline,
        open,
        steps,
        requests,
        transferBytes,
        uniqueBytes,
      }),
    )
  } finally {
    await doc.close?.()
    await remote.quiesce()
    remote.clearCache()
    assert.equal(remote.stats.cacheBytes, 0)
  }
}

if (strategy === 'fused' || strategy === 'separate') await client(path, strategy)
else {
  const server = await serveFixture(path, fixture.input, delayMs)
  try {
    for (let trial = 1; trial <= trials; trial++) {
      for (let i = 0; i < policies.length; i++) {
        const slot = (trial - 1 + i) % policies.length
        for (const mode of trial % 2 ? ['separate', 'fused'] : ['fused', 'separate']) {
          const before = server.stats
          const { stdout } = await promisify(execFile)(
            process.execPath,
            [
              '--expose-gc',
              import.meta.filename,
              name,
              server.url,
              String(trial),
              latencyText,
              String(slot),
              mode,
            ],
            { timeout: 60000 + delayMs * 700 },
          )
          const row: unknown = JSON.parse(stdout)
          assert(row && typeof row === 'object' && 'requests' in row && 'transferBytes' in row)
          const after = server.stats
          assert.equal(row.requests, after.requests - before.requests)
          assert.equal(row.transferBytes, after.transferBytes - before.transferBytes)
          process.stdout.write(stdout)
        }
      }
    }
  } finally {
    await server.close()
  }
}

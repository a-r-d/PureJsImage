// node benchmark/scientific/run-hdf5-windows.ts delmic|hspy|hspy-tiled|patch|eiger <file> [trials] [HTTP page bytes] [HTTP cache bytes]
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpus } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { createEvidenceSession } from '../../src/evidence.ts'
import { FileSource } from '../../src/node-source.ts'
import type { ScientificDataset } from '../../src/scientific/dataset.ts'
import { ScientificReaderRegistry } from '../../src/scientific/reader.ts'
import { delmicReader } from '../../src/scientific/readers/delmic.ts'
import { createEigerReader } from '../../src/scientific/readers/eiger.ts'
import { hdf5Reader } from '../../src/scientific/readers/hdf5.ts'
import { hspyReader } from '../../src/scientific/readers/hspy.ts'
import { prepareSpectralWindows } from '../../src/scientific/spectral-windows.ts'
import { type ImageSource, withSourceSession } from '../../src/source.ts'
import { imageSourceIdentity } from '../../src/source-identity.ts'
import { HttpRangeSource, type HttpRangeSourceStats } from '../../src/sources/http-range.ts'
import { CountingImageSource } from '../scientific-readers/sources.ts'
import { serveFixture } from './loopback.ts'

// From the h5py recipes in PureJsImage-corpus e6fa3ff. Hash each pixel's
// seven (big-endian f64, validity byte) pairs. Use zero for invalid values.
// For the spatial patches hash the concatenated native uint8 samples.
// For EIGER use the five big-endian uint16 crops from corpus 54f2a7c.
const fixtures = {
  eiger: {
    input: 'e4d809dbbe939b7811f099643af63f515f2e68a01475e6b97a8e005cccd027ac',
    companion: '200Hz_0.1dpf_1_data_000001.h5',
    companionDigest: 'e20248fa54a882a3e3226df8cb63c08381211bb0b726b40a43a06e9835f8ace6',
    output: 'b029691399344cc1736cf566681d94df811de2cf9ccd698e55dbfe48001209d3',
    reader: createEigerReader({ segment: 1 }),
    dataset: 'data_000001',
    adequate: 40666360,
    pressure: 20333180,
    chunks: 2,
    uncached: 5,
    samples: 87,
  },
  delmic: {
    input: '7518419cf7949b8b07257cfac3f7f1ad91076501e15f6ad6fec3676b32f3f7f6',
    output: 'b36d53a15f146cabf274d801345354c314b31b3134bd7e48fc27aa6d653c4ed1',
    reader: delmicReader,
    dataset: '/Acquisition2',
    adequate: 16384,
    pressure: 8192,
    chunks: 2,
    uncached: 22,
    samples: 9 * 22,
    measurement: {
      spectralAxis: 'wavelength',
      unit: 'm',
      selection: { displayAxes: ['x', 'y'], x: 0, y: 1, width: 3, height: 3, fixedIndices: [] },
      windows: [
        { name: 'a', from: 5.973824462890625e-7, to: 6.034884643554688e-7, reduction: 'sum' },
        { name: 'bgA', from: 5.956373291015626e-7, to: 5.982549438476562e-7, reduction: 'mean' },
        { name: 'b', from: 8.149227294921875e-7, to: 8.208825073242188e-7, reduction: 'sum' },
        { name: 'bgB', from: 6.391939697265625e-7, to: 6.41802490234375e-7, reduction: 'mean' },
      ],
    },
  },
  hspy: {
    input: 'bed4a47f587d025e2c8d5c8f10a6df35a9e17f3368a7a01a470b925cf64bc6c2',
    output: '2241d3e27f99b5216c8843122a5576dcf18e5cb7c113d706e3c778515b82c057',
    reader: hspyReader,
    dataset: 'compressed',
    adequate: 1056,
    pressure: 192,
    chunks: 11,
    uncached: 40,
    samples: 12 * 11,
    measurement: {
      spectralAxis: 'axis2',
      unit: 'eV',
      selection: {
        displayAxes: ['axis1', 'axis0'],
        x: 3,
        y: 2,
        width: 4,
        height: 3,
        fixedIndices: [],
      },
      windows: [
        { name: 'a', from: 10.5, to: 11.25, reduction: 'sum' },
        { name: 'bgA', from: 10, to: 10.5, reduction: 'mean' },
        { name: 'b', from: 11.75, to: 12.5, reduction: 'sum' },
        { name: 'bgB', from: 11.25, to: 11.75, reduction: 'mean' },
      ],
    },
  },
  patch: {
    input: '68b8f8915e927b4f9a839444a4dc02e627b0c8d74210163292111bb2866d7035',
    output: '0b96d3cf9ff7776978be2b180e607bbb8d2cc12766caef2764b77a9b3cdde4ba',
    reader: hdf5Reader,
    dataset: '/Band1',
    adequate: 32,
    pressure: 8,
    chunks: 16,
    uncached: 18,
    samples: 30,
  },
} as const

// Read the control through all four spatial chunks. The read limit can
// fit one whole 4 × 3 plane but only one row at full image width.
const tiledHspy = {
  ...fixtures.hspy,
  output: 'dc57d902441ece8a5899d5e7867834b2bd433a748841a127ca342d2078bc35a8',
  uncached: 5 * 2 * 11 - 2 * 4, // Two rows intersect an unallocated four-channel chunk.
  samples: 5 * 7 * 11,
  measurement: {
    ...fixtures.hspy.measurement,
    selection: { ...fixtures.hspy.measurement.selection, x: 0, y: 0, width: 7, height: 5 },
    limits: { maxReadBytes: 24 },
  },
} as const

const [id, input, repetitions = '5', page = '4096', capacity = '8192', worker, bytes, extra] =
  process.argv.slice(2)
if (
  (id !== 'delmic' && id !== 'hspy' && id !== 'hspy-tiled' && id !== 'patch' && id !== 'eiger') ||
  !input
)
  throw new Error('Expected delmic|hspy|hspy-tiled|patch|eiger and a path')
const job = id === 'hspy-tiled' ? tiledHspy : fixtures[id]
const blockBytes = Number(page)
const maxCacheBytes = Number(capacity)
const trial = Number(repetitions)
if (!Number.isSafeInteger(trial) || trial < 1 || trial > 100)
  throw new Error('Expected 1 to 100 trials')

async function patches(dataset: ScientificDataset) {
  const eiger = id === 'eiger'
  const pixelBytes = eiger ? 2 : 1
  const data = new Uint8Array(job.samples * pixelBytes)
  const crops = eiger
    ? ([
        [49, 1510, 1550, 5, 3],
        [49, 1512, 1551, 6, 4],
        [0, 1510, 1550, 5, 3],
        [0, 1028, 1254, 6, 3],
        [49, 3105, 3266, 5, 3],
      ] as const)
    : ([
        [0, 11, 16, 5, 3],
        [0, 15, 17, 5, 3],
      ] as const)
  let base = 0
  for (const [index, x, y, width, height] of crops) {
    const request = {
      displayAxes: eiger ? (['x', 'y'] as const) : (['axis1', 'axis0'] as const),
      x,
      y,
      width,
      height,
      fixedIndices: eiger ? [{ axisId: 'frame', index }] : [],
    }
    let samples = 0
    for await (const block of dataset.readPlane(request)) {
      try {
        for (let row = 0; row < block.height; row++) {
          const start = row * block.stride
          data.set(
            block.data.subarray(start, start + block.width * pixelBytes),
            (base + width * (block.y + row - y) + block.x - x) * pixelBytes,
          )
          samples += block.width
        }
      } finally {
        block.release?.()
      }
    }
    assert.equal(samples, width * height)
    base += samples
  }
  assert.equal(base, job.samples)
  return data
}

async function measure(dataset: ScientificDataset) {
  if (!('measurement' in job)) return patches(dataset)
  const prepared = prepareSpectralWindows(dataset, {
    ...job.measurement,
    corrections: [
      { name: 'netA', peak: 'a', background: 'bgA' },
      { name: 'netB', peak: 'b', background: 'bgB' },
    ],
    ratios: [{ name: 'ratio', numerator: 'netA', denominator: 'netB' }],
  })
  if (id === 'hspy-tiled') assert.ok(prepared.plan.maximumReadBytes <= 24)
  const { selection, selectedIndices } = prepared.plan
  const pixels = selection.width * selection.height
  assert.equal(pixels * selectedIndices.length, job.samples)
  const result = new Uint8Array(pixels * 7 * 9)
  const view = new DataView(result.buffer)
  let count = 0
  for await (const tile of prepared.read()) {
    try {
      assert.equal(tile.componentCount, 7)
      for (let y = 0; y < tile.height; y++)
        for (let x = 0; x < tile.width; x++) {
          const p = selection.width * (tile.y + y - selection.y) + tile.x + x - selection.x
          for (let i = 0; i < 7; i++) {
            const index = i * tile.planeStrideElements + y * tile.width + x
            const value = tile.data[index] ?? Number.NaN
            const valid = Number(Number.isFinite(value))
            assert.equal(valid, tile.valid[index])
            const offset = (p * 7 + i) * 9
            view.setFloat64(offset, valid ? value : 0)
            result[offset + 8] = valid
          }
          count++
        }
    } finally {
      tile.release()
    }
  }
  assert.equal(count, pixels)
  return result
}

async function metered(location: string, transport: 'file' | 'http') {
  const remote =
    transport === 'http'
      ? await HttpRangeSource.open(location, { blockBytes, maxCacheBytes })
      : undefined
  const raw = remote ?? (await FileSource.open(location))
  let counter = new CountingImageSource(raw)
  let previous: HttpRangeSourceStats | undefined
  const source: ImageSource = {
    size: raw.size,
    [imageSourceIdentity]: counter[imageSourceIdentity],
    read: (...args) => counter.read(...args),
  }
  function snapshot() {
    const { requestedBytes, readCalls, returnedBytes, uniqueSourceBytesTouched } = counter.snapshot
    assert.equal(requestedBytes, returnedBytes)
    const now = remote?.stats
    const requests = (now?.requests ?? 0) - (previous?.requests ?? 0)
    const transferBytes = (now?.transferBytes ?? 0) - (previous?.transferBytes ?? 0)
    const pageHits = (now?.cacheHits ?? 0) - (previous?.cacheHits ?? 0)
    previous = now
    counter = new CountingImageSource(raw)
    return {
      requestedBytes,
      readCalls,
      uniqueSourceBytesTouched,
      requests,
      transferBytes,
      pageHits,
    }
  }
  async function releasePages() {
    if (!remote) return
    await remote.quiesce()
    remote.clearCache()
    assert.equal(remote.stats.cacheBytes, 0)
  }
  return { raw, source, snapshot, releasePages }
}

async function reclaimed() {
  assert(global.gc)
  for (let i = 0; i < 3; i++) {
    global.gc()
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  return process.memoryUsage()
}

async function client(location: string, transport: 'file' | 'http', budget: number) {
  const registry = new ScientificReaderRegistry([job.reader])
  const evidence = createEvidenceSession({ mode: 'trace' })
  let hits = 0,
    misses = 0,
    evictions = 0,
    inflations = 0,
    lz4 = 0
  evidence.subscribe((event) => {
    if (
      event.type === 'operation' &&
      event.operationId === 'hdf5-inflate' &&
      event.phase === 'complete'
    )
      inflations++
    if (
      event.type === 'operation' &&
      event.operationId === 'hdf5-lz4' &&
      event.phase === 'complete'
    )
      lz4++
    if (event.type === 'cache') {
      if (event.action === 'hit') hits++
      if (event.action === 'miss') misses++
      if (event.action === 'evict') evictions++
    }
  })
  const initial = await reclaimed()
  // Both HTTP page caches stay open. Reject even one additional retained
  // EIGER frame after collection, allowing for pages and metadata.
  const pageBudget = transport === 'http' ? maxCacheBytes * 2 : 0
  function checkFrames(memory: NodeJS.MemoryUsage, expected: number) {
    if (id !== 'eiger') return
    const delta = memory.arrayBuffers - initial.arrayBuffers
    assert(
      delta >= expected && delta < expected + pageBudget + job.pressure / 2,
      `Unexpected EIGER ArrayBuffer retention: ${delta} bytes`,
    )
  }
  const start = performance.now()
  const primary = await metered(location, transport)
  const companion = extra ? await metered(extra, transport) : undefined
  const phases: Array<{ state: string; ms: number; digest?: string; samplesPerSecond?: number }> =
    []
  async function read() {
    function phase(state: string, ms: number, baseline: NodeJS.MemoryUsage) {
      const a = primary.snapshot()
      const b = companion?.snapshot()
      const result = {
        state,
        ms,
        hits,
        misses,
        evictions,
        inflations,
        lz4,
        requestedBytes: a.requestedBytes + (b?.requestedBytes ?? 0),
        readCalls: a.readCalls + (b?.readCalls ?? 0),
        uniqueSourceBytesTouched: a.uniqueSourceBytesTouched + (b?.uniqueSourceBytesTouched ?? 0),
        ...(transport === 'http'
          ? {
              requests: a.requests + (b?.requests ?? 0),
              transferBytes: a.transferBytes + (b?.transferBytes ?? 0),
              pageHits: a.pageHits + (b?.pageHits ?? 0),
            }
          : {}),
        ...(b ? { master: a, companion: b } : {}),
        baseline,
        memory: process.memoryUsage(),
        peakRssKiB: process.resourceUsage().maxRSS,
      }
      hits = misses = evictions = inflations = lz4 = 0
      return result
    }
    const doc = await registry.open({
      primary: { source: primary.source, id: 'input' },
      companions: {
        async resolve(ref) {
          if (
            'companion' in job &&
            companion &&
            ref.kind === 'relative-name' &&
            ref.name === job.companion
          )
            return { source: companion.source, id: ref.name }
          throw new Error('Unexpected companion')
        },
      },
      readerId: job.reader.descriptor.id,
      evidence: evidence.context,
      ...(budget ? { hdf5ChunkCacheBytes: budget } : {}),
    })
    try {
      const dataset = await doc.openDataset(job.dataset)
      phases.push(phase('open', performance.now() - start, initial))
      for (const state of ['cold', 'warm']) {
        const baseline = state === 'warm' ? await reclaimed() : process.memoryUsage()
        if (state === 'warm') checkFrames(baseline, budget)
        const before = performance.now()
        const result = await measure(dataset)
        const resultPhase = phase(state, performance.now() - before, baseline)
        const digest = createHash('sha256').update(result).digest('hex')
        assert.equal(digest, job.output)
        const cold = state === 'cold'
        const decodes = id === 'eiger' ? resultPhase.lz4 : resultPhase.inflations
        if (budget === job.adequate) assert.equal(decodes, cold ? job.chunks : 0)
        if (budget === job.pressure) {
          assert.equal(decodes, id === 'eiger' && cold ? 3 : job.chunks)
          assert.ok(resultPhase.evictions > 0)
        }
        if (!budget) assert.equal(decodes, job.uncached)
        if (id === 'eiger') {
          assert.equal(resultPhase.inflations, 0)
          assert.equal(resultPhase.misses, budget ? decodes : 0)
          assert.equal(resultPhase.hits, budget ? 5 - decodes : 0)
          assert.equal(resultPhase.master?.readCalls, 0)
          // h5py get_chunk_info_by_coord for frames 0 and 49. The first
          // selection also needs one index page.
          const zeros = !decodes ? 0 : budget ? 1 : 2
          const payload = zeros * 2222706 + (decodes - zeros) * 2217989
          assert.equal(resultPhase.requestedBytes, payload + (cold ? 4096 : 0))
          assert.equal(resultPhase.readCalls, decodes + (cold ? 1 : 0))
          if (!decodes) assert.equal(resultPhase.transferBytes ?? 0, 0)
        }
        phases.push({
          ...resultPhase,
          digest,
          samplesPerSecond: (1000 * job.samples) / resultPhase.ms,
        })
      }
    } finally {
      await doc.close?.()
    }
  }
  await withSourceSession(primary.raw, () =>
    companion ? withSourceSession(companion.raw, read) : read(),
  )
  const report = evidence.finalize()
  const afterClose = await reclaimed()
  checkFrames(afterClose, 0)
  await primary.releasePages()
  await companion?.releasePages()
  const afterPageRelease = transport === 'http' ? await reclaimed() : afterClose
  checkFrames(afterPageRelease, 0)
  assert.equal(report.session.droppedEvents, 0)
  assert.equal(report.managedMemory.retainedCacheBytes, 0)
  const peakCacheBytes = report.managedMemory.categories['hdf5-decoded-chunks']?.peakBytes ?? 0
  assert.ok(peakCacheBytes <= budget)
  if (id === 'eiger') assert.equal(peakCacheBytes, budget)
  for (const phase of phases)
    console.log(
      JSON.stringify({
        id,
        trial,
        input: job.input,
        ...('companionDigest' in job ? { companionDigest: job.companionDigest } : {}),
        transport,
        budget,
        blockBytes,
        maxCacheBytes,
        peakCacheBytes,
        initial,
        afterClose,
        afterPageRelease,
        node: process.version,
        cpu: cpus()[0]?.model,
        platform: process.platform,
        ...phase,
      }),
    )
}

if (worker === 'file' || worker === 'http') await client(input, worker, Number(bytes))
else {
  const server = await serveFixture(input, job.input)
  const other = 'companion' in job ? join(dirname(input), job.companion) : undefined
  let companion: Awaited<ReturnType<typeof serveFixture>> | undefined
  try {
    if (other && 'companionDigest' in job)
      companion = await serveFixture(other, job.companionDigest)
    const budgets = [0, job.pressure, job.adequate]
    for (let run = 1; run <= trial; run++) {
      for (const transport of ['file', 'http']) {
        for (const budget of budgets) {
          const { stdout } = await promisify(execFile)(
            process.execPath,
            [
              '--expose-gc',
              import.meta.filename,
              id,
              transport === 'file' ? input : server.url,
              String(run),
              page,
              capacity,
              transport,
              String(budget),
              ...(other && companion ? [transport === 'file' ? other : companion.url] : []),
            ],
            { timeout: 60000 },
          )
          process.stdout.write(stdout)
        }
      }
      const first = budgets.shift()
      if (first !== undefined) budgets.push(first)
    }
  } finally {
    await Promise.all([server.close(), companion?.close()])
  }
}

// node benchmark/scientific/run-hdf5-windows.ts delmic|hspy|patch <file> [trials] [HTTP page bytes] [HTTP cache bytes]
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpus } from 'node:os'
import { promisify } from 'node:util'
import { createEvidenceSession } from '../../src/evidence.ts'
import { FileSource } from '../../src/node-source.ts'
import type { ScientificDataset } from '../../src/scientific/dataset.ts'
import { ScientificReaderRegistry } from '../../src/scientific/reader.ts'
import { delmicReader } from '../../src/scientific/readers/delmic.ts'
import { hdf5Reader } from '../../src/scientific/readers/hdf5.ts'
import { hspyReader } from '../../src/scientific/readers/hspy.ts'
import { prepareSpectralWindows } from '../../src/scientific/spectral-windows.ts'
import { type ImageSource, withSourceSession } from '../../src/source.ts'
import { HttpRangeSource, type HttpRangeSourceStats } from '../../src/sources/http-range.ts'
import { CountingImageSource } from '../scientific-readers/sources.ts'
import { serveFixture } from './loopback.ts'

// From the h5py recipes in PureJsImage-corpus e6fa3ff. Hash each pixel's
// seven (big-endian f64, validity byte) pairs. Use zero for invalid values.
// For the spatial patches hash the concatenated native uint8 samples.
const fixtures = {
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

const [id, input, repetitions = '5', page = '4096', capacity = '8192', worker, bytes] =
  process.argv.slice(2)
if ((id !== 'delmic' && id !== 'hspy' && id !== 'patch') || !input)
  throw new Error('Expected delmic|hspy|patch and a path')
const job = fixtures[id]
const blockBytes = Number(page)
const maxCacheBytes = Number(capacity)
const trial = Number(repetitions)
if (!Number.isSafeInteger(trial) || trial < 1 || trial > 100)
  throw new Error('Expected 1 to 100 trials')

async function patches(dataset: ScientificDataset) {
  const data = new Uint8Array(30)
  let base = 0
  for (const [x, y] of [
    [11, 16],
    [15, 17],
  ] as const) {
    const request = {
      displayAxes: ['axis1', 'axis0'],
      x,
      y,
      width: 5,
      height: 3,
      fixedIndices: [],
    } as const
    let samples = 0
    for await (const block of dataset.readPlane(request)) {
      try {
        for (let row = 0; row < block.height; row++) {
          const start = row * block.stride
          data.set(
            block.data.subarray(start, start + block.width),
            base + 5 * (block.y + row - y) + block.x - x,
          )
          samples += block.width
        }
      } finally {
        block.release?.()
      }
    }
    assert.equal(samples, 15)
    base += 15
  }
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

async function client(location: string, transport: 'file' | 'http', budget: number) {
  const registry = new ScientificReaderRegistry([job.reader])
  const evidence = createEvidenceSession({ mode: 'trace' })
  let hits = 0,
    misses = 0,
    evictions = 0,
    inflations = 0
  evidence.subscribe((event) => {
    if (
      event.type === 'operation' &&
      event.operationId === 'hdf5-inflate' &&
      event.phase === 'complete'
    )
      inflations++
    if (event.type === 'cache') {
      if (event.action === 'hit') hits++
      if (event.action === 'miss') misses++
      if (event.action === 'evict') evictions++
    }
  })
  global.gc?.({ type: 'major', execution: 'sync', flavor: 'last-resort' })
  const initial = process.memoryUsage()
  const start = performance.now()
  const remote =
    transport === 'http'
      ? await HttpRangeSource.open(location, { blockBytes, maxCacheBytes })
      : undefined
  const raw = remote ?? (await FileSource.open(location))
  const phases: Array<{ state: string; ms: number; digest?: string; samplesPerSecond?: number }> =
    []
  await withSourceSession(raw, async () => {
    let counter = new CountingImageSource(raw)
    let previous: HttpRangeSourceStats | undefined
    const source: ImageSource = { size: raw.size, read: (...args) => counter.read(...args) }
    function phase(state: string, ms: number) {
      const { requestedBytes, readCalls, returnedBytes, uniqueSourceBytesTouched } =
        counter.snapshot
      assert.equal(requestedBytes, returnedBytes)
      const now = remote?.stats
      const result = {
        state,
        ms,
        hits,
        misses,
        evictions,
        inflations,
        requestedBytes,
        readCalls,
        uniqueSourceBytesTouched,
        ...(now
          ? {
              requests: now.requests - (previous?.requests ?? 0),
              transferBytes: now.transferBytes - (previous?.transferBytes ?? 0),
            }
          : {}),
        memory: process.memoryUsage(),
        peakRssKiB: process.resourceUsage().maxRSS,
      }
      hits = misses = evictions = inflations = 0
      previous = now
      counter = new CountingImageSource(raw)
      return result
    }
    const doc = await registry.open({
      primary: { source, id: 'input' },
      readerId: job.reader.descriptor.id,
      evidence: evidence.context,
      ...(budget ? { hdf5ChunkCacheBytes: budget } : {}),
    })
    try {
      const dataset = await doc.openDataset(job.dataset)
      phases.push(phase('open', performance.now() - start))
      for (const state of ['cold', 'warm']) {
        if (state === 'warm')
          global.gc?.({ type: 'major', execution: 'sync', flavor: 'last-resort' })
        const before = performance.now()
        const result = await measure(dataset)
        const resultPhase = phase(state, performance.now() - before)
        const digest = createHash('sha256').update(result).digest('hex')
        assert.equal(digest, job.output)
        if (budget === job.adequate)
          assert.equal(resultPhase.inflations, state === 'cold' ? job.chunks : 0)
        if (budget === job.pressure) {
          assert.equal(resultPhase.inflations, job.chunks)
          assert.ok(resultPhase.evictions > 0)
        }
        if (!budget) assert.equal(resultPhase.inflations, job.uncached)
        phases.push({
          ...resultPhase,
          digest,
          samplesPerSecond: (1000 * job.samples) / resultPhase.ms,
        })
      }
    } finally {
      await doc.close?.()
    }
  })
  const report = evidence.finalize()
  assert.equal(report.session.droppedEvents, 0)
  assert.equal(report.managedMemory.retainedCacheBytes, 0)
  const peakCacheBytes = report.managedMemory.categories['hdf5-decoded-chunks']?.peakBytes ?? 0
  assert.ok(peakCacheBytes <= budget)
  for (const phase of phases)
    console.log(
      JSON.stringify({
        id,
        trial,
        input: job.input,
        transport,
        budget,
        blockBytes,
        maxCacheBytes,
        peakCacheBytes,
        initial,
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
  try {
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
    await server.close()
  }
}

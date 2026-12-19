// node benchmark/scientific/run-wdf-io.ts streamline|wood <file> [repeats] [both|reader|generic] [cacheKiB]
// The HTTP server, input hashing and process orchestration stay outside client RSS.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpus } from 'node:os'
import { promisify } from 'node:util'
import { FileSource } from '../../src/node-source.ts'
import { ScientificReaderRegistry } from '../../src/scientific/reader.ts'
import { wdfReader } from '../../src/scientific/readers/wdf.ts'
import { reduceSpectralRange } from '../../src/scientific/spectral.ts'
import { type ImageSource, withSourceSession } from '../../src/source.ts'
import { HttpRangeSource, type HttpRangeSourceStats } from '../../src/sources/http-range.ts'
import { CountingImageSource } from '../scientific-readers/sources.ts'
import { serveFixture } from './loopback.ts'

// SHA-256 of the original file and of the row-major big-endian Float64 sums.
// The independent NumPy reference places spectra by ORGN before hashing.
const maps = {
  streamline: {
    input: '857acee66c0c4fa7b009cb68f1eb6ac2493769271de0e0ef81902e64a0890f80',
    output: '1c5dee6114c2384a8c73e6e87571ec5a2e56d4d8d8416f43d83577f510fc1b77',
    width: 45,
    height: 49,
    from: 1122.8994140625,
    to: 1244.658203125,
  },
  wood: {
    input: '6650527b089053c73911ea16687deb312499263f6b3ab4776bc28873f7f2b0be',
    output: '9690466760e67c579a97537197e52c83757dd11f48f10b2cda907701bf573671',
    width: 150,
    height: 150,
    from: 2041.6416015625,
    to: 2128.783203125,
  },
}
const [id, path, repeats = '3', mode = 'both', cacheKiB = '1024', worker] = process.argv.slice(2)
if ((id !== 'streamline' && id !== 'wood') || !path)
  throw new Error('Expected streamline|wood and input file')
const fixture = maps[id]
const trials = Number(repeats)
const maxCacheBytes = Number(cacheKiB) * 1024
const blockBytes = 256 * 1024
if (!Number.isInteger(trials) || trials < 1 || trials > 100)
  throw new Error('Expected 1 to 100 trials')
if (mode !== 'both' && mode !== 'reader' && mode !== 'generic')
  throw new Error('Expected both, generic or reader')
if (
  !Number.isSafeInteger(maxCacheBytes) ||
  maxCacheBytes < blockBytes ||
  maxCacheBytes > 128 * 1024 ** 2
)
  throw new Error('Expected a 256 KiB to 128 MiB cache')

function stats(
  counter: CountingImageSource,
  remote?: HttpRangeSource,
  before?: HttpRangeSourceStats,
) {
  const {
    readCalls,
    requestedBytes,
    returnedBytes,
    uniqueSourceBytesTouched,
    largestIndividualReadBytes,
  } = counter.snapshot
  assert.equal(returnedBytes, requestedBytes)
  const now = remote?.stats
  return {
    readCalls,
    requestedBytes,
    uniqueSourceBytesTouched,
    largestIndividualReadBytes,
    ...(now
      ? {
          requests: now.requests - (before?.requests ?? 0),
          transferBytes: now.transferBytes - (before?.transferBytes ?? 0),
          cacheHits: now.cacheHits - (before?.cacheHits ?? 0),
          cacheBytes: now.cacheBytes,
        }
      : {}),
  }
}

async function client(location: string, transport: 'file' | 'http') {
  const registry = new ScientificReaderRegistry([wdfReader])
  const started = performance.now()
  const remote =
    transport === 'http'
      ? await HttpRangeSource.open(location, { blockBytes, maxCacheBytes })
      : undefined
  const raw = remote ?? (await FileSource.open(location))
  const sourceMs = performance.now() - started
  await withSourceSession(raw, async () => {
    for (const state of ['cold', 'warm']) {
      global.gc?.({ type: 'major', execution: 'sync', flavor: 'last-resort' })
      const initial = process.memoryUsage()
      const before = state === 'cold' ? undefined : remote?.stats
      let counter = new CountingImageSource(raw)
      const source: ImageSource = { size: raw.size, read: (...args) => counter.read(...args) }
      const openStart = performance.now()
      const doc = await registry.open({ primary: { id: 'input', source } })
      try {
        const map = await doc.openDataset('image')
        const openMs = performance.now() - openStart + (state === 'cold' ? sourceMs : 0)
        const open = stats(counter, remote, before)
        const last = remote?.stats
        const dataset =
          mode === 'generic'
            ? { descriptor: map.descriptor, readPlane: map.readPlane.bind(map) }
            : map
        counter = new CountingImageSource(raw)
        const start = performance.now()
        const result = reduceSpectralRange(dataset, {
          spectralAxis: 'shift',
          from: fixture.from,
          to: fixture.to,
          reduction: 'sum',
        })
        const output = new Uint8Array(fixture.width * fixture.height * 8)
        let row = 0
        for await (const block of result.readPlane({ displayAxes: ['x', 'y'], fixedIndices: [] })) {
          try {
            assert.equal(block.x, 0)
            assert.equal(block.y, row)
            assert.equal(block.width, fixture.width)
            assert.equal(block.stride, fixture.width * 8)
            output.set(block.data, row * block.stride)
            row += block.height
          } finally {
            block.release?.()
          }
        }
        const computeMs = performance.now() - start
        const memory = process.memoryUsage()
        const peakRssKiB = process.resourceUsage().maxRSS
        const compute = stats(counter, remote, last)
        assert.equal(row, fixture.height)
        assert.deepEqual(
          result.sourceIndices,
          Array.from({ length: 64 }, (_, i) => i + 100),
        )
        assert.equal(createHash('sha256').update(output).digest('hex'), fixture.output)
        console.log(
          JSON.stringify({
            id,
            fixture,
            trial: trials,
            mode,
            transport,
            state,
            node: process.version,
            cpu: cpus()[0]?.model,
            platform: process.platform,
            arch: process.arch,
            blockBytes,
            maxCacheBytes,
            openMs,
            open,
            computeMs,
            compute,
            initial,
            memory,
            peakRssKiB,
            selectedSamplesPerSecond: (64000 * fixture.width * fixture.height) / computeMs,
          }),
        )
      } finally {
        await doc.close?.()
      }
    }
  })
}

if (worker === 'file' || worker === 'http') await client(path, worker)
else {
  const server = await serveFixture(path, fixture.input)
  try {
    const modes = mode === 'both' ? ['generic', 'reader'] : [mode]
    for (let trial = 1; trial <= trials; trial++) {
      for (const transport of ['file', 'http']) {
        for (const method of modes) {
          const { stdout } = await promisify(execFile)(
            process.execPath,
            [
              '--expose-gc',
              import.meta.filename,
              id,
              transport === 'file' ? path : server.url,
              String(trial),
              method,
              cacheKiB,
              transport,
            ],
            { timeout: 300_000 },
          )
          process.stdout.write(stdout)
        }
      }
      modes.reverse()
    }
  } finally {
    await server.close()
  }
}

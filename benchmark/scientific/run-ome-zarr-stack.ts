// node benchmark/scientific/run-ome-zarr-stack.ts project|project-wide|control|small INPUT NEW_DIR [trials] [1|10|100]
// Each child runs a cold observation, closes the documents, reclaims memory
// and repeats with warmed code. Never time two benchmark clients concurrently.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, readdir, stat } from 'node:fs/promises'
import { cpus } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import {
  normalizeScientificPlaneReadRequest,
  type ScientificDataset,
} from '../../src/scientific/dataset.ts'
import { copyNativePlane } from '../../src/scientific/native-plane.ts'
import { createScientificPathContext } from '../../src/scientific/node.ts'
import { writeOmeZarrStack } from '../../src/scientific/ome-zarr/index.ts'
import { createOmeZarrDirectorySink } from '../../src/scientific/ome-zarr/node.ts'
import type {
  ScientificDocument,
  ScientificOpenContext,
  ScientificResource,
} from '../../src/scientific/reader.ts'
import { lifReader } from '../../src/scientific/readers/lif.ts'
import { createOmeZarrReader, omeZarrReader } from '../../src/scientific/readers/ome-zarr.ts'
import { createVirtualOmeZarrStore } from '../../src/scientific/virtual-ome-zarr.ts'
import { MemorySource } from '../../src/source.ts'
import { getImageSourceIdentity, imageSourceIdentity } from '../../src/source-identity.ts'

// Corpus commit 47b0ec7 checks the digests using independent NumPy arrays.
// Each tuple is channel, depth, left, top. Each view is a square.
const fixtures = {
  project: {
    sha256: 'a4bc49b2fb9f1adf3a66872d01e1450db1d898fc7f4d2386aefa28836c2ec419',
    querySha256: 'a5f28872a3c979365e890af3feb04af198989831243b94e1f94717772c0f4456',
    chunkTableSha256: '20595208c3a1b6ef138b60898c5308ec3324eb4af42b7aac1a0608f44eeaf636',
    id: 'MemBlock_2642',
    channels: 4,
    tile: 256,
    edge: 32,
    bytes: 1,
    queries: [
      [0, 0, 0, 0],
      [1, 3, 112, 112],
      [2, 0, 240, 0],
      [3, 6, 0, 240],
      [0, 3, 240, 240],
      [3, 6, 480, 480],
    ],
  },
  control: {
    sha256: 'c00a6ff83540fe3f5b4143a0bc84549eff3e8cb9e58ec845e7edbf90f8d3076b',
    querySha256: '9f9c4ca005e0df8a917890ba89b786e9ad57e07a57b2dbd42d2342776b18773b',
    chunkTableSha256: '5e28bcb8ae887866b98b98da47ed43eb503a711207e60abd688cb1d41180ccef',
    id: 'image',
    channels: 3,
    tile: 4,
    edge: 2,
    bytes: 2,
    queries: [
      [0, 0, 0, 0],
      [1, 1, 1, 1],
      [2, 0, 3, 0],
      [2, 2, 0, 3],
      [0, 1, 3, 3],
      [2, 2, 9, 5],
    ],
  },
  small: {
    sha256: '9e28541038aa0c667820a01d91bc4160ed636458bb1f7cdc21d17643e593764c',
    querySha256: '6a18c0e240cbde4b63e797ea1960708d449b8b7ba07eff0de3c87b398ebba158',
    chunkTableSha256: '34f4457d1d0fd3ddbc82f47d04f8c93bd7a93f7bd18c6b66820f5f0f9a092256',
    id: 'Scan',
    channels: 3,
    tile: 2,
    edge: 2,
    bytes: 4,
    queries: [
      [0, 0, 0, 0],
      [1, 1, 0, 0],
      [2, 0, 1, 0],
      [2, 1, 0, 0],
      [0, 1, 1, 0],
      [2, 1, 1, 0],
    ],
  },
} as const

const [label, input, destination, trialText = '3', maximumText = '100', worker, trial] =
  process.argv.slice(2)
if (
  (label !== 'project' && label !== 'project-wide' && label !== 'control' && label !== 'small') ||
  !input ||
  !destination
)
  throw new Error('Expected project|project-wide|control|small INPUT NEW_DIR [trials] [1|10|100]')
const trials = Number(trialText)
const maximum = Number(maximumText)
if (!Number.isSafeInteger(trials) || trials < 1 || trials > 20 || ![1, 10, 100].includes(maximum))
  throw new Error('Expected 1 to 20 trials and a maximum of 1, 10 or 100 sets')
const spec =
  label === 'project-wide'
    ? {
        ...fixtures.project,
        tile: 512,
        chunkTableSha256: '54eeab11a8cec46ae20ced6756a7f304d9842e794ea2e4ac57da1bfcfdcdc78a',
      }
    : fixtures[label]
const { edge, tile, queries } = spec
const bytesPerCrop = edge * edge * spec.bytes

async function fileHash(path: string) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

async function tree(path: string, pin: boolean) {
  const files = await readdir(path, { recursive: true })
  const hash = createHash('sha256')
  let bytes = 0,
    objects = 0,
    allocated = (await stat(path)).blocks * 512
  for (const name of files.sort()) {
    const key = join(path, name)
    const info = await stat(key)
    allocated += info.blocks * 512
    if (!info.isFile()) continue
    objects++
    bytes += info.size
    if (pin) hash.update(`${name.replaceAll('\\', '/')}\n${info.size}\n${await fileHash(key)}\n`)
  }
  return { bytes, allocated, objects, ...(pin ? { sha256: hash.digest('hex') } : {}) }
}

const counters = () => ({ calls: 0, requested: 0, returned: 0, largest: 0, virtualChunks: 0 })
type Counts = ReturnType<typeof counters>

// Count file requests without retaining an interval per row in the RSS sample.
function counted(resource: ScientificResource, stats: Counts): ScientificResource {
  const source = resource.source
  return {
    ...resource,
    source: {
      size: source.size,
      [imageSourceIdentity]: () => getImageSourceIdentity(source),
      async read(offset, length, options) {
        stats.calls++
        stats.requested += length
        stats.largest = Math.max(stats.largest, length)
        const bytes = await source.read(offset, length, options)
        stats.returned += bytes.byteLength
        return bytes
      },
    },
  }
}

async function local(path: string, stats: Counts): Promise<ScientificOpenContext> {
  const context = await createScientificPathContext(path, { id: 'primary' })
  return {
    primary: counted(context.primary, stats),
    companions: {
      async resolve(request, options) {
        const file = await context.companions?.resolve(request, options)
        const key = request.kind === 'relative-name' ? request.name : request.relativeName
        if (file) return counted({ ...file, id: key ?? file.id }, stats)
      },
    },
  }
}

async function original(path: string, stats: Counts) {
  const reader = label === 'control' ? omeZarrReader : lifReader
  return reader.open(await local(path, stats))
}

type Reader = 'virtual' | 'persisted'

async function virtualChannel(dataset: ScientificDataset, c: number, stats: Counts) {
  const store = createVirtualOmeZarrStore(dataset, {
    includeZ: true,
    tileSize: tile,
    fixedIndices: [{ axisId: label === 'control' ? 'c' : 'channel', index: c }],
  })
  const group = await store.get('.zgroup')
  assert(group)
  // Each virtual volume has one channel. Divide the default reader budget
  // across volumes, so the combined limit does not grow with channel count.
  const reader = createOmeZarrReader({
    limits: {
      maxOpenSources: Math.floor(4096 / spec.channels),
      maxCachedChunkBytes: Math.floor(16_777_216 / spec.channels),
    },
  })
  return reader.open({
    primary: { name: '.zgroup', id: 'primary', source: new MemorySource(group) },
    companions: {
      async resolve(request, options) {
        const key = request.kind === 'relative-name' ? request.name : request.relativeName
        if (!key) return
        const data = await store.get(key, options)
        if (!data) return
        if (/^0\/\d/.test(key)) stats.virtualChunks++
        return { id: key, name: key, source: new MemorySource(data) }
      },
    },
  })
}

async function openQueries(engine: Reader, path: string, output: string, stats: Counts) {
  const docs: ScientificDocument[] = []
  const planes: ScientificDataset[] = []
  const close = async () => {
    for (const doc of docs.reverse()) await doc.close?.()
  }
  try {
    if (engine === 'persisted') {
      const doc = await omeZarrReader.open(await local(join(output, '.zgroup'), stats))
      docs.push(doc)
      planes.push(await doc.openDataset('image'))
    } else {
      const doc = await original(path, stats)
      docs.push(doc)
      const dataset = await doc.openDataset(spec.id)
      for (let c = 0; c < spec.channels; c++) {
        const volume = await virtualChannel(dataset, c, stats)
        docs.push(volume)
        planes.push(await volume.openDataset('image'))
      }
    }
    return { planes, close }
  } catch (error) {
    await close()
    throw error
  }
}

async function readSet(engine: Reader, planes: readonly ScientificDataset[], buffer: Uint8Array) {
  let offset = 0
  for (const [c, z, x, y] of queries) {
    const dataset = planes[engine === 'virtual' ? c : 0]
    assert(dataset)
    const fixedIndices = [{ axisId: 'z', index: z }]
    if (engine === 'persisted') fixedIndices.push({ axisId: 'c', index: c })
    const selected = normalizeScientificPlaneReadRequest(dataset.descriptor, {
      displayAxes: ['x', 'y'],
      fixedIndices,
      x,
      y,
      width: edge,
      height: edge,
    })
    await copyNativePlane(dataset, selected, buffer.subarray(offset, offset + bytesPerCrop), edge)
    offset += bytesPerCrop
  }
}

async function baseline() {
  assert(global.gc)
  for (let i = 0; i < 3; i++) {
    global.gc()
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  return process.memoryUsage()
}

const memory = (before: NodeJS.MemoryUsage) => ({
  before,
  after: process.memoryUsage(),
  peakRssKiB: process.resourceUsage().maxRSS,
})

async function convert(path: string, output: string, state: string) {
  const before = await baseline()
  const io = counters()
  const t = performance.now()
  const doc = await original(path, io)
  try {
    const dataset = await doc.openDataset(spec.id)
    const start = performance.now()
    const { chunkTableSha256, outputBytes, sourceChunkReads, verifiedChunks } =
      await writeOmeZarrStack(dataset, createOmeZarrDirectorySink(output), {
        conversion: { tileWidth: tile, tileHeight: tile, fidelity: 'report' },
      })
    const end = performance.now()
    assert.equal(chunkTableSha256, spec.chunkTableSha256)
    const metrics = memory(before)
    const disk = await tree(output, false)
    assert.equal(disk.bytes, outputBytes)
    console.log(
      JSON.stringify({
        fixture: label,
        trial: Number(trial),
        engine: 'convert',
        state,
        openMs: start - t,
        writeMs: end - start,
        totalMs: end - t,
        chunkTableSha256,
        verifiedChunks,
        sourceChunkReads,
        io,
        disk,
        ...metrics,
      }),
    )
  } finally {
    await doc.close?.()
  }
}

async function read(engine: Reader, path: string, output: string, reopen: boolean, state: string) {
  const before = await baseline()
  const io = counters()
  const buffers = new Uint8Array(queries.length * bytesPerCrop)
  let openMs = 0,
    readMs = 0,
    closeMs = 0
  let session: Awaited<ReturnType<typeof openQueries>> | undefined
  try {
    for (let sets = 1; sets <= maximum; sets++) {
      if (!session) {
        const t = performance.now()
        session = await openQueries(engine, path, output, io)
        openMs += performance.now() - t
      }
      const start = performance.now()
      await readSet(engine, session.planes, buffers)
      readMs += performance.now() - start
      assert.equal(createHash('sha256').update(buffers).digest('hex'), spec.querySha256)
      if (reopen || sets === maximum) {
        const t = performance.now()
        await session.close()
        session = undefined
        closeMs += performance.now() - t
      }
      if (sets === 1 || sets === 10 || sets === 100) {
        const totalMs = openMs + readMs + closeMs
        console.log(
          JSON.stringify({
            fixture: label,
            trial: Number(trial),
            engine,
            state,
            reopen,
            sets,
            openMs,
            readMs,
            closeMs,
            totalMs,
            setsPerSecond: (1000 * sets) / totalMs,
            checkedBytes: sets * buffers.length,
            io,
            ...memory(before),
          }),
        )
      }
    }
  } finally {
    await session?.close()
  }
}

if (worker) {
  if (!trial || !/^[1-9]\d?$/.test(trial) || Number(trial) > trials)
    throw new Error('Missing or invalid child trial')
  for (const state of ['cold', 'warm']) {
    if (worker === 'convert') await convert(input, join(destination, `${trial}-${state}`), state)
    else {
      const [engine, policy, extra]: string[] = worker.split('-')
      assert.equal(extra, undefined)
      assert(engine === 'virtual' || engine === 'persisted')
      assert(policy === 'hold' || policy === 'reopen')
      await read(engine, input, join(destination, `${trial}-cold`), policy === 'reopen', state)
    }
  }
} else {
  const pin =
    label === 'control' ? (await tree(dirname(input), true)).sha256 : await fileHash(input)
  assert.equal(pin, spec.sha256, 'The benchmark input differs from the pinned acquisition')
  await mkdir(destination, { mode: 0o700 })
  console.log(
    JSON.stringify({
      fixture: label,
      node: process.version,
      cpu: cpus()[0]?.model,
      platform: process.platform,
      trials,
      maximum,
      spec,
    }),
  )
  const run = promisify(execFile)
  for (let index = 1; index <= trials; index++) {
    const modes = ['virtual-hold', 'persisted-hold', 'virtual-reopen', 'persisted-reopen']
    if (index % 2 === 0) modes.reverse()
    for (const mode of ['convert', ...modes]) {
      const { stdout } = await run(
        process.execPath,
        [
          '--expose-gc',
          fileURLToPath(import.meta.url),
          label,
          input,
          destination,
          trialText,
          maximumText,
          mode,
          String(index),
        ],
        { timeout: 600_000 },
      )
      process.stdout.write(stdout)
    }
  }
}

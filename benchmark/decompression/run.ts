/** Run from the project root after preparing inputs and controls. See README.md. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { cpus, release } from 'node:os'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { constants, zstdCompressSync } from 'node:zlib'

const dir = resolve(process.argv[2] ?? '.')
const mode = process.argv[3] ?? 'study'
const isolated = mode === 'base' || mode === 'candidate'
const rounds = mode === 'noise' || mode === 'noise-frame' ? 48 : 8
const warmups = 3
const read = (path: string) => readFileSync(resolve(dir, 'inputs', path))
const sha = (x: Uint8Array) => createHash('sha256').update(x).digest('hex')
function metadata(file: string) {
  const rows: unknown = JSON.parse(read(file).toString())
  if (!Array.isArray(rows)) throw new Error(file)
  return rows.map((item: unknown) => {
    if (
      !item ||
      typeof item !== 'object' ||
      !('name' in item) ||
      typeof item.name !== 'string' ||
      !/^[-\w]+$/.test(item.name)
    )
      throw new Error(file)
    return {
      name: item.name,
      w: 'w' in item ? Number(item.w) : 0,
      h: 'h' in item ? Number(item.h) : 0,
      predictor: 'predictor' in item ? Number(item.predictor) : 0,
    }
  })
}
const encode = (d: Uint8Array, check: boolean) =>
  zstdCompressSync(d, {
    params: {
      [constants.ZSTD_c_checksumFlag]: Number(check),
      [constants.ZSTD_c_compressionLevel]: 3,
    },
  })
function makeTiff(src: Buffer, w: number, h: number, check: boolean) {
  const stripHeight = 128
  const strips = []
  for (let y = 0; y < h; y += stripHeight) {
    const buf = Buffer.from(src.subarray(y * w * 3, (y + stripHeight) * w * 3))
    for (let j = buf.length - 1; j >= 0; j--)
      if (j % (w * 3) >= 3) buf[j] = (buf[j] ?? 0) - (buf[j - 3] ?? 0)
    strips.push(encode(buf, check))
  }
  const n = strips.length
  const head = Buffer.alloc(8 + 2 + 12 * 11 + 4 + 6 + 8 * n)
  head.write('II')
  head.writeUInt16LE(42, 2)
  head.writeUInt32LE(8, 4)
  head.writeUInt16LE(11, 8)
  let p = 10
  const tag = (id: number, type: number, count: number, value: number) => {
    head.writeUInt16LE(id, p)
    head.writeUInt16LE(type, p + 2)
    head.writeUInt32LE(count, p + 4)
    head.writeUInt32LE(value, p + 8)
    p += 12
  }
  tag(256, 4, 1, w)
  tag(257, 4, 1, h)
  tag(258, 3, 3, 146)
  tag(259, 3, 1, 50000)
  tag(262, 3, 1, 2)
  tag(273, 4, n, n === 1 ? head.length : 152)
  tag(277, 3, 1, 3)
  tag(278, 4, 1, stripHeight)
  tag(279, 4, n, n === 1 ? (strips[0]?.length ?? 0) : 152 + 4 * n)
  tag(284, 3, 1, 1)
  tag(317, 3, 1, 2)
  for (let i = 0; i < 3; i++) head.writeUInt16LE(8, 146 + i * 2)
  let offset = head.length
  strips.forEach((s, i) => {
    head.writeUInt32LE(offset, 152 + 4 * i)
    head.writeUInt32LE(s.length, 152 + 4 * (n + i))
    offset += s.length
  })
  return Buffer.concat([head, ...strips])
}
async function load(label: string) {
  const url = (module: string) => pathToFileURL(resolve(dir, label, 'src', `${module}.ts`)).href
  const { decodeZstd }: typeof import('../../src/compression/zstd/index.ts') = await import(
    url('compression/zstd/index')
  )
  const { decodeLz4Block }: typeof import('../../src/compression/lz4/block.ts') = await import(
    url('compression/lz4/block')
  )
  const { decodeBlosc }: typeof import('../../src/zarr/blosc.ts') = await import(url('zarr/blosc'))
  const codecs = { decodeZstd, decodeLz4Block, decodeBlosc }
  if (label !== 'base' && label !== 'candidate') return { ...codecs, workflow: undefined }
  const { createTiffDecoder }: typeof import('../../src/codecs/tiff-read.ts') = await import(
    url('codecs/tiff-read')
  )
  const { MemorySource }: typeof import('../../src/source.ts') = await import(url('source'))
  const { defaultImageLimits }: typeof import('../../src/limits.ts') = await import(url('limits'))
  const { createZarrStore }: typeof import('../../src/zarr/index.ts') = await import(
    url('zarr/index')
  )
  const { xisfReader }: typeof import('../../src/scientific/readers/xisf.ts') = await import(
    url('scientific/readers/xisf')
  )
  return {
    ...codecs,
    workflow: { createTiffDecoder, MemorySource, defaultImageLimits, createZarrStore, xisfReader },
  }
}
type Version = Awaited<ReturnType<typeof load>>
const versions = new Map<string, Version>()
const pair = ['base', 'candidate']
const numeric = ['camera16', 'float32', 'segments16', 'spots16', 'height64']
const controls = ['period7', 'tiny', 'noise', 'solid']
const zarrMeta = Buffer.from(
  JSON.stringify({
    zarr_format: 2,
    shape: [512, 512],
    chunks: [512, 512],
    dtype: '<u2',
    compressor: { id: 'blosc', cname: 'lz4', clevel: 5, shuffle: 2, blocksize: 65536 },
    fill_value: 0,
    order: 'C',
    filters: null,
  }),
)
const limits = {
  maxMetadataBytes: 65536,
  maxDimensions: 8,
  maxChunkBytes: 2097152,
  maxDecodedChunkBytes: 2097152,
  maxOpenSources: 8,
  maxCachedChunkBytes: 2097152,
  maxStoreResolutions: 64,
}

function operation(v: Version, kind: string, input: Uint8Array, n: number) {
  const options = { expectedOutputBytes: n, maxOutputBytes: n }
  if (kind.startsWith('zstd')) return () => v.decodeZstd(input, options)
  if (kind === 'lz4') return () => v.decodeLz4Block(input, options)
  if (kind.startsWith('blosc')) return () => v.decodeBlosc(input, options)
  if (!v.workflow) throw new Error(kind)
  const { createTiffDecoder, MemorySource, defaultImageLimits, createZarrStore, xisfReader } =
    v.workflow
  if (kind === 'zarr')
    return async () => {
      const files = new Map([
        ['.zarray', zarrMeta],
        ['0.0', input],
      ])
      const store = createZarrStore(
        {
          async resolve(id) {
            const bytes = files.get(id)
            return bytes ? { id, source: new MemorySource(bytes) } : undefined
          },
        },
        undefined,
        limits,
        2,
      )
      try {
        const array = await store.openArray('')
        return await store.readRegion(array, [0, 0], [512, 512])
      } finally {
        await store.close()
      }
    }
  return async () => {
    const source = new MemorySource(input)
    const output = new Uint8Array(n)
    let cursor = 0
    if (kind === 'xisf') {
      const doc = await xisfReader.open({ primary: { id: 'image', name: 'camera.xisf', source } })
      const dataset = await doc.openDataset('image-0')
      for await (const block of dataset.readPlane({ displayAxes: ['x', 'y'], fixedIndices: [] })) {
        output.set(block.data, cursor)
        cursor += block.data.length
      }
    } else {
      const decoder = await createTiffDecoder(source, defaultImageLimits)
      for await (const block of decoder.decode()) {
        output.set(block.data, cursor)
        cursor += block.data.length
        block.release?.()
      }
    }
    if (cursor !== n) throw new Error('Unexpected image length')
    return output
  }
}
const rows: { kind: string; name: string; times: Record<string, number[]> }[] = []
async function run(kind: string, name: string, raw: Buffer, input: Buffer, labels = pair) {
  const compare = isolated ? [mode] : labels
  const jobs = []
  for (const label of compare) {
    const v = versions.get(label) ?? (await load(label))
    versions.set(label, v)
    jobs.push({ label, decode: operation(v, kind, input, raw.length) })
  }
  const times: Record<string, number[]> = {}
  const cycles =
    kind === 'lz4' || kind.startsWith('blosc') ? Math.min(256, Math.ceil(1048576 / raw.length)) : 1
  let coldKiB = 0
  for (let r = mode === 'smoke' ? 0 : -warmups; r < (mode === 'smoke' ? 1 : rounds); r++) {
    if (isolated && r === 0) {
      await new Promise<void>((done) => setImmediate(done))
      globalThis.gc?.()
      globalThis.gc?.()
    }
    for (const { label, decode } of r % 2 ? [...jobs].reverse() : jobs) {
      let elapsed = 0
      for (let i = 0; i < cycles; i++) {
        const start = performance.now()
        const result = await decode()
        elapsed += performance.now() - start
        assert.equal(Buffer.compare(result, raw), 0, [kind, name, label].join('/'))
      }
      if (isolated && r === -warmups) coldKiB = process.resourceUsage().maxRSS
      times[label] ??= []
      if (r >= 0) times[label].push(elapsed / cycles)
    }
  }
  const row = {
    kind,
    name,
    cycles,
    raw: raw.length,
    bytes: input.length,
    input: sha(input),
    output: sha(raw),
    times,
    ...(isolated
      ? { coldKiB, warmKiB: process.resourceUsage().maxRSS, memory: process.memoryUsage() }
      : {}),
  }
  console.error(kind, name)
  rows.push(row)
}
function revision(label: string) {
  const rev = (ref: string) =>
    execFileSync('git', ['-C', resolve(dir, label), 'rev-parse', ref], { encoding: 'utf8' }).trim()
  return { commit: rev('HEAD'), src: rev('HEAD:src') }
}
const identity = { base: revision('base'), candidate: revision('candidate') }
if (mode === 'noise-frame') {
  const raw = read('noise.rgb')
  await run('zstd-off', 'noise', raw, encode(raw, false))
} else if (mode === 'noise') {
  const raw = read('noise.rgb')
  await run('tiff-off', 'noise', raw, makeTiff(raw, 512, 512, false))
} else {
  for (const { name, predictor } of metadata('native.json')) {
    const kind = name === 'map' || name.startsWith('hdr-foliage') ? 'extra' : 'libtiff'
    await run(
      kind,
      `${name}-p${predictor}`,
      read(`${name}.native.rgb`),
      read(`${name + predictor}.tif`),
    )
    if (isolated) break
  }
  if (!isolated) {
    for (const { name, w, h } of metadata('manifest.json')) {
      const raw = read(`${name}.rgb`)
      assert.equal(raw.length, w * h * 3)
      for (const check of [false, true]) {
        await run(check ? 'tiff-on' : 'tiff-off', name, raw, makeTiff(raw, w, h, check))
        await run(
          check ? 'zstd-on' : 'zstd-off',
          name,
          raw,
          encode(raw, check),
          check
            ? ['base', 'view', 'round', 'split', 'candidate']
            : ['base', 'table', 'huff', 'bits', 'states', 'copies', 'candidate'],
        )
      }
    }
    for (const { name } of metadata('packed.json')) {
      const raw = read(`${name}.bin`)
      const lz = read(`${name}.lz4`)
      const blosc = read(`${name}.blosc`)
      await run('lz4', name, raw, lz, ['base', 'reserve', 'period', 'candidate'])
      await run('blosc', name, raw, blosc, ['base', 'bulk', 'shuffle', 'candidate'])
      if (numeric.includes(name)) await run('blosc-zstd', name, raw, read(`${name}.blosc-zstd`))
      if (name === 'camera16' || name === 'segments16') {
        // Region and plane reads return big-endian UInt16 samples.
        const expected = Buffer.from(raw).swap16()
        await run('zarr', name, expected, blosc)
        const header = Buffer.alloc(1024)
        const xml =
          '<xisf version="1.0" xmlns="http://www.pixinsight.com/xisf"><Image geometry="512:512:1" sampleFormat="UInt16" compression="lz4:' +
          raw.length +
          '" location="attachment:1024:' +
          lz.length +
          '"/></xisf>'
        header.write('XISF0100')
        header.writeUInt32LE(xml.length, 8)
        header.write(xml, 16)
        await run('xisf', name, expected, Buffer.concat([header, lz]))
      }
    }
  }
}
console.log(
  JSON.stringify({
    identity,
    mode,
    os: release(),
    cpu: cpus()[0]?.model,
    node: process.version,
    zstd: process.versions.zstd,
    flags: process.execArgv,
    rounds,
    warmups,
    peakKiB: process.resourceUsage().maxRSS,
    controls,
    rows,
  }),
)

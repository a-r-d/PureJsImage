import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { wasmAvifAccelerator } from '../src/accelerator-entries/wasm-avif-node.ts'
import {
  cachedAvifInstances,
  createWasmAvifAcceleratorWithLoader,
  loadAvifKernels,
} from '../src/accelerators/wasm/avif.ts'
import type { DecodeRequest, ImageCodec } from '../src/codec.ts'
import { avifCodec } from '../src/codec-entries/avif.ts'
import { av1ObuType } from '../src/codecs/av1.ts'
import { parseAv1Frame } from '../src/codecs/av1-frame.ts'
import {
  av1ToRgbaRegion,
  decodeRestrictedAv1Intra,
  decodeRestrictedAv1IntraRows,
} from '../src/codecs/av1-intra.ts'
import {
  type Av1FilterPlane,
  type Av1PostFilterState,
  type Av1RestorationPlaneState,
  applyAv1DeblockAndCdef,
  createAv1RestorationBandFilter,
} from '../src/codecs/av1-post-filter.ts'
import { inspectAvifBitstreams } from '../src/codecs/avif.ts'
import { createAvifEncoder } from '../src/codecs/avif-encode.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { MemorySource } from '../src/source.ts'

const fox = 'fox.profile0.8bpc.yuv420'
const fixture = async (name: string) =>
  new MemorySource(
    await readFile(new URL(`../benchmark/corpus/files/avif/${name}.avif`, import.meta.url)),
  )
const variants = ['scalar', 'simd'] as const
type Variant = (typeof variants)[number]
const instantiate = async (variant: Variant = 'scalar') =>
  (
    await WebAssembly.instantiate(
      await readFile(
        new URL(
          `../src/accelerator-entries/avif-decoder${variant === 'simd' ? '-simd' : ''}.wasm`,
          import.meta.url,
        ),
      ),
    )
  ).instance

const observe = (beforeBand?: () => void, variant: Variant = 'scalar', minimumPixels = 16384) => {
  const counts = { loads: 0, calls: 0, successes: 0, deblock: 0, cdef: 0, tiles: 0 }
  const accelerator = createWasmAvifAcceleratorWithLoader(
    async (selected) => {
      counts.loads++
      const instance = await instantiate(selected)
      const exports = { ...instance.exports }
      for (const [kind, name] of [
        ['tiles', 'avif_tile_band'],
        ['deblock', 'avif_deblock_band'],
        ['cdef', 'avif_cdef_band'],
      ] as const) {
        const band = exports[name]
        if (typeof band !== 'function') throw new Error('Missing early filter')
        exports[name] = (...args: number[]) => {
          const status: unknown = band(...args)
          if (status === 0) counts[kind]++
          return status
        }
      }
      const run = exports.avif_restore_band
      if (typeof run !== 'function') throw new Error('Missing AVIF kernel')
      return {
        exports: {
          ...exports,
          avif_restore_band: (...args: number[]) => {
            counts.calls++
            beforeBand?.()
            const status: unknown = run(...args)
            if (status === 0) counts.successes++
            return status
          },
        },
      }
    },
    { variant, minimumPixels },
  )
  return { counts, codec: accelerator.accelerate(avifCodec) }
}

const digest = async (
  codec: ImageCodec,
  source: MemorySource,
  region?: DecodeRequest,
  afterBlock?: () => void,
) => {
  const decoder = await codec.createDecoder?.(source, defaultImageLimits, { frame: 0 })
  if (!decoder) throw new Error('Missing AVIF decoder')
  const hash = createHash('sha256')
  const rows: number[][] = []
  for await (const block of decoder.decode(region)) {
    hash.update(block.data)
    rows.push([block.x, block.y, block.width, block.height, block.stride])
    afterBlock?.()
  }
  return { hash: hash.digest('hex'), rows }
}

it.each(variants)(
  'uses the complete luma transform at clipped edges in a %s tile',
  async (variant) => {
    const source = new MemorySource(await readFile('test-fixtures/avif/cfl-edge-8.avif'))
    const { codec, counts } = observe(undefined, variant, 1)
    expect(await digest(codec, source)).toEqual(await digest(avifCodec, source))
    expect(counts.tiles).toBe(1)
  },
)

describe('AVIF restoration', () => {
  it.each([
    [
      'diagnostic-baby-ffmpeg-crf30-yuv420',
      '819d046be8dfc6b72fb722488216cdb4dfcb8e6eb2953a53932a7a2f03baeccb',
    ],
    [
      'diagnostic-baby-ffmpeg-crf45-yuv444',
      '030e44892698be8cb28a3d2fd75bfc65b0fc656f2e03314c89dadd1e8f99f89f',
    ],
    [fox, 'cd94cd9d459af6338f77cf401749656b647f88b9e357c737a0a88c34584a46ec'],
    [
      'fox.profile0.8bpc.yuv420.monochrome',
      '207521f4de944619a5f14b107d39b2a4dab7aafe8fae3082ea6bbb4ba27b38bc',
    ],
    [
      'fox.profile1.8bpc.yuv444',
      'd46498beea49ddf03420810e33d30a2534395827bd19b22a287a6031debf9cd1',
    ],
    [
      'fox.profile2.8bpc.yuv422',
      '4ef692312c9c87692b548ebbd6ba100feb3ec53f5b1929bdd9f2c86d78a31f95',
    ],
    [
      'libaom-lossy-multitile-yuv420-256x256',
      '64d50b1df2d192b1dcac24d4bd0e0df6996c00a1a3ecbd97bd9a888edf3dd737',
    ],
    [
      'ms-mexico-nonstill-sequence',
      '99f28f0e2fdc30dab25ad903ce043e7af30b7097d1f3402e692b3f8629bff6c1',
    ],
    [
      'post-filter-restoration-units-300x130',
      'c59d67e1cf6f95f158c27fcfcdacfee4cff132aa8671ffb05b15943e87fbd9ec',
    ],
    [
      'post-filter-wiener-sgr-66x70',
      'd929382004601d9d6de09d5c0ea0c23e6db7d67215a1e6fde5254647079e11cd',
    ],
    [
      'rav1e-segmentation-q60-512x512',
      '91010159de46936ec760a1b60f7f2cc62a59674a101755e308aa0c3b8bdad5ad',
    ],
  ])('runs bounded WASM bands and matches every pixel and row for %s', async (name, pixelHash) => {
    const source = await fixture(name)
    const expected = await digest(avifCodec, source)
    expect(expected.hash).toBe(pixelHash)
    for (const variant of variants) {
      const { codec, counts } = observe(undefined, variant)
      expect(await digest(codec, source)).toEqual(expected)
      expect(counts.loads).toBe(1)
      expect(counts.calls).toBeGreaterThan(1)
      expect(counts.successes).toBe(counts.calls)
      if (name === fox || name === `${fox}.monochrome`) expect(counts.tiles).toBe(7)
      if (name === fox || name.startsWith('diagnostic-baby-ffmpeg')) {
        expect(counts.deblock).toBeGreaterThan(1)
        if (name === fox) expect(counts.cdef).toBe(0)
        else expect(counts.cdef).toBeGreaterThan(1)
      }
    }
  })

  it('skips deblocking at zero luma levels while accelerating CDEF and restoration', async () => {
    const source = await fixture('sharp-qmatrix-q30-256x192')
    const expected = await digest(avifCodec, source)
    expect(expected.hash).toBe('896f85acc26b5af8627964c2f21228c1daa94a896e9d75d428c076f25a3b51b9')
    for (const variant of variants) {
      const { codec, counts } = observe(undefined, variant)
      expect(await digest(codec, source)).toEqual(expected)
      expect(counts.tiles).toBeGreaterThan(0)
      expect(counts.cdef).toBeGreaterThan(0)
      expect(counts.successes).toBeGreaterThan(0)

      // The stream ABI advances even with a zero filter level. The standalone
      // ABI should bypass deblocking entirely when tiles stay in TypeScript.
      const standalone = observe(undefined, variant, 256 * 192 + 1)
      expect(await digest(standalone.codec, source)).toEqual(expected)
      expect(standalone.counts.tiles).toBe(0)
      expect(standalone.counts.deblock).toBe(0)
      expect(standalone.counts.cdef).toBeGreaterThan(0)
    }
  })

  it('loads the checked-in public artifact and restores an odd crop across stripe and unit boundaries', async () => {
    const source = await fixture(fox)
    const crop = { x: 119, y: 43, width: 267, height: 137 }
    expect(await digest(wasmAvifAccelerator.accelerate(avifCodec), source, crop)).toEqual(
      await digest(avifCodec, source, crop),
    )
  })

  it.each([
    'restoration-matrix-sgr-12bpc-yuv422-642x386',
    'self-guided-10bpc-yuv420-320x192',
    'post-filter-disabled-66x70',
  ])('keeps %s on the reference path without instantiating WASM', async (name) => {
    const { codec, counts } = observe()
    const source = await fixture(name)
    expect(await digest(codec, source)).toEqual(await digest(avifCodec, source))
    expect(counts.loads).toBe(0)
  })

  it('finishes the current plane and subsequent bands in TypeScript after yielding pixels', async () => {
    const source = await fixture('post-filter-restoration-units-300x130')
    let published = false
    let failures = 0
    const { counts, codec } = observe(() => {
      if (published) {
        failures++
        throw new WebAssembly.RuntimeError('simulated execution failure')
      }
    })
    const actual = await digest(codec, source, undefined, () => {
      published = true
    })
    expect(actual).toEqual(await digest(avifCodec, source))
    expect(failures).toBe(1)
    expect(counts.successes).toBeGreaterThan(0)
    published = false
    const previous = counts.successes
    expect(await digest(codec, source)).toEqual(actual)
    expect(counts.successes).toBeGreaterThan(previous)
    expect(counts.loads).toBe(1)
  })

  it('shares an instance between interleaved strict and tolerant decoders', async () => {
    const { counts, codec } = observe()
    const [a, b] = await Promise.all([
      fixture('post-filter-restoration-units-300x130'),
      fixture('post-filter-wiener-sgr-66x70'),
    ])
    const [first, second] = await Promise.all([
      codec.createDecoder?.(a, defaultImageLimits),
      codec.createDecoder?.(b, defaultImageLimits, { tolerantDecoding: true }),
    ])
    if (!first || !second) throw new Error('Missing AVIF decoders')
    const streams = [
      first.decode()[Symbol.asyncIterator](),
      second.decode()[Symbol.asyncIterator](),
    ]
    const hashes = [createHash('sha256'), createHash('sha256')]
    for (;;) {
      const blocks = await Promise.all(streams.map((stream) => stream.next()))
      if (blocks.every((block) => block.done)) break
      for (const [i, block] of blocks.entries()) {
        if (!block.done) hashes[i]?.update(block.value.data)
      }
    }
    expect(hashes.map((hash) => hash.digest('hex'))).toEqual([
      (await digest(avifCodec, a)).hash,
      (await digest(avifCodec, b)).hash,
    ])
    expect(counts.loads).toBe(1)
    expect(counts.successes).toBe(counts.calls)
    expect(counts.successes).toBeGreaterThan(6)
  })

  it('keeps separate crop readers on one prepared decoder when a later band fails', async () => {
    const source = await fixture('post-filter-restoration-units-300x130')
    let fail = false
    const { codec, counts } = observe(() => {
      if (fail) throw new WebAssembly.RuntimeError('simulated execution failure')
    })
    const decoder = await codec.createDecoder?.(source, defaultImageLimits)
    const reference = await avifCodec.createDecoder?.(source, defaultImageLimits)
    if (!decoder || !reference) throw new Error('Missing AVIF decoders')
    const crops = [
      { x: 3, y: 9, width: 241, height: 101 },
      { x: 97, y: 35, width: 151, height: 85 },
    ]
    const readers = crops.map((crop) => ({
      actual: decoder.decode(crop)[Symbol.asyncIterator](),
      expected: reference.decode(crop)[Symbol.asyncIterator](),
    }))
    const compareNext = async ({ actual, expected }: (typeof readers)[number]) => {
      const block = await actual.next()
      const referenceBlock = await expected.next()
      expect(block.done).toBe(referenceBlock.done)
      if (block.done || referenceBlock.done) return false
      // The release callback depends on which decoder owns the backing storage.
      expect({ ...block.value, release: undefined }).toEqual({
        ...referenceBlock.value,
        release: undefined,
      })
      return true
    }
    for (const reader of readers) expect(await compareNext(reader)).toBe(true)
    expect(counts.successes).toBeGreaterThan(0)
    fail = true
    for (const reader of readers) {
      while (await compareNext(reader)) {
        // Drain each reader across the failure and its fallback.
      }
    }
    expect(counts.calls - counts.successes).toBe(1)
    expect(counts.loads).toBe(1)
  })

  it('tries scalar when SIMD initialization fails, and caches that selection', async () => {
    const attempts: Variant[] = []
    const accelerator = createWasmAvifAcceleratorWithLoader(async (variant) => {
      attempts.push(variant)
      return variant === 'simd' ? { exports: {} } : instantiate('scalar')
    })
    const codec = accelerator.accelerate(avifCodec)
    const source = await fixture('post-filter-restoration-units-300x130')
    const expected = await digest(avifCodec, source)
    expect(await digest(codec, source)).toEqual(expected)
    expect(await digest(codec, source)).toEqual(expected)
    expect(attempts).toEqual(['simd', 'scalar'])
  })

  it('falls back on both loading and ABI initialization failures', async () => {
    const source = await fixture('post-filter-restoration-units-300x130')
    const expected = await digest(avifCodec, source)
    for (const load of [
      async () => {
        throw new Error('unavailable')
      },
      async () => ({ exports: {} }),
    ]) {
      expect(
        await digest(createWasmAvifAcceleratorWithLoader(load).accelerate(avifCodec), source),
      ).toEqual(expected)
    }
  })

  // A 129-pixel band leaves one pixel after the first 128-pixel restoration tile.
  it.each(
    variants.flatMap((variant) => [
      { variant, width: 155, height: 31 },
      { variant, width: 129, height: 32 },
    ]),
  )(
    'matches every SGR parameter set on high-contrast $width × $height bands with $variant',
    async ({ variant, width, height }) => {
      const { codedImages } = await inspectAvifBitstreams(await fixture(fox))
      const coded = codedImages.find((image) => image.role === 'color')
      const obu = coded?.obus.find((o) => o.type === av1ObuType.frame)
      if (!coded || !obu) throw new Error('Missing AV1 frame header')
      const unitSize = 128
      const header = {
        ...parseAv1Frame(coded.sequence, obu.payload).header,
        frameHeight: height,
        upscaledWidth: width,
      }
      const unit: Av1RestorationPlaneState = {
        unitSize,
        columns: 1,
        rows: 1,
        types: Uint8Array.of(2),
        sgrSets: new Uint8Array(1),
        sgrXqd: new Int16Array(2),
        wiener: new Int8Array(6),
      }
      const source = {
        width,
        height,
        stride: width,
        data: Uint8Array.from({ length: width * height }, (_, i) =>
          i % 17 < 6 ? (i * 12347) & 255 : (i + Math.floor(i / width)) % 2 ? 0 : 255,
        ),
      }
      const target = { ...source, data: new Uint8Array(width * height) }
      const planes = [source, source, source] as const
      const filter = createAv1RestorationBandFilter(
        planes,
        planes,
        header,
        {
          bitDepth: 8,
          chromaShiftX: 0,
          chromaShiftY: 0,
          restoration: [unit, unit, unit],
        },
        32,
      )
      const { exports } = await instantiate(variant)
      const { avif_band_workspace: pointer, avif_restore_band: run, memory } = exports
      if (
        typeof pointer !== 'function' ||
        typeof run !== 'function' ||
        !(memory instanceof WebAssembly.Memory)
      )
        throw new Error('Missing AVIF restoration ABI')
      const address: unknown = pointer()
      if (typeof address !== 'number') throw new Error('Missing workspace')
      const stride = width + 6
      const arena = new Uint8Array(memory.buffer, address)
      for (let y = 0; y < height + 6; y++)
        for (let x = 0; x < stride; x++) {
          const row = Math.max(0, Math.min(height - 1, y - 3))
          const col = Math.max(0, Math.min(width - 1, x - 3))
          arena[8 + y * stride + x] = source.data[row * width + col] ?? 0
        }
      const start = 8 + stride * (height + 6)
      for (let set = 0; set < 16; set++) {
        for (const extreme of [false, true]) {
          const w0 = set >= 10 && set < 14 ? 0 : extreme ? -96 : 31
          const w1 = set >= 14 || extreme ? 95 : -32
          unit.sgrSets[0] = set
          unit.sgrXqd.set([w0, w1])
          arena.set([2, set, w0, w1], 0)
          filter(0, [target, target, target], 0, width, 32)
          expect(run(width, 0, width, height, unitSize)).toBe(0)
          expect(arena.subarray(start, start + width * height)).toEqual(target.data)
        }
      }
    },
  )

  it('rejects invalid dimensions and filter records before publishing output', async () => {
    const { exports } = await instantiate()
    const { memory, avif_band_workspace: pointer, avif_restore_band: run } = exports
    if (
      !(memory instanceof WebAssembly.Memory) ||
      typeof pointer !== 'function' ||
      typeof run !== 'function'
    )
      throw new Error('Missing restoration ABI')
    for (const args of [
      [0, 0, 8, 8, 32],
      [4097, 0, 1, 1, 32],
      [32, -1, 1, 1, 32],
      [32, 0, 33, 1, 32],
      [32, 0, 1, 33, 32],
      [32, 0, 1, 1, 0],
    ]) {
      expect(run(...args)).not.toBe(0)
    }
    const address: unknown = pointer()
    if (typeof address !== 'number') throw new Error('Missing workspace')
    const record = new Uint8Array(memory.buffer, address, 8)
    for (const invalid of [[3], [1, 127], [2, 16], [2, 10, 1, 0]]) {
      record.fill(0)
      record.set(invalid)
      expect(run(32, 0, 32, 4, 32)).not.toBe(0)
    }
  })
})

// Derive a valid header from the first-party encoder. The filter planes,
// segmentation map, transform sizes, index map and all failures are generated.
const generatedHeader = async () => {
  const sink = new Uint8ArraySink()
  const encoder = await createAvifEncoder(sink, {
    width: 1,
    height: 1,
    pixelFormat: 'gray8',
    options: { lossless: true },
  })
  await encoder.write({
    x: 0,
    y: 0,
    width: 1,
    height: 1,
    stride: 1,
    format: 'gray8',
    data: Uint8Array.of(90),
  })
  await encoder.finish()
  const inspection = await inspectAvifBitstreams(new MemorySource(sink.toUint8Array()))
  const coded = inspection.codedImages[0],
    frame = coded?.obus.find((o) => o.type === av1ObuType.frame)
  if (!coded || !frame) throw new Error('Generated header missing')
  return parseAv1Frame(coded.sequence, frame.payload).header
}

describe('AVIF reconstruction filters', () => {
  it.each(variants)(
    'preserves the completed bands, stripe boundaries and all remaining samples after a %s failure',
    async (variant) => {
      const width = 88,
        height = 152
      const baseHeader = await generatedHeader()
      const header = {
        ...baseHeader,
        frameWidth: width - 3,
        frameHeight: height - 5,
        upscaledWidth: width - 3,
        loopFilterLevels: [27, 24, 30, 31],
        loopFilterSharpness: 4,
        loopFilterDeltaEnabled: true,
        loopFilterRefDeltas: [1],
        cdefYPrimaryStrengths: [8, 15],
        cdefYSecondaryStrengths: [4, 1],
        cdefUvPrimaryStrengths: [12, 5],
        cdefUvSecondaryStrengths: [2, 4],
        cdefDamping: 4,
        segmentation: {
          ...baseHeader.segmentation,
          enabled: true,
          featureEnabled: [[false], [false, true, true, true, true]],
          featureData: [[0], [0, -6, 7, 5, -10]],
        },
      }
      const unit: Av1RestorationPlaneState = {
        unitSize: 64,
        rows: 1,
        columns: 1,
        types: Uint8Array.of(1),
        wiener: new Int8Array(6),
        sgrSets: new Uint8Array(1),
        sgrXqd: new Int16Array(2),
      }
      for (const [sx, sy] of [
        [1, 1],
        [1, 0],
        [0, 0],
      ] as const) {
        const plane = (w: number, h: number, seed: number): Av1FilterPlane => ({
          width: w,
          height: h,
          stride: w,
          data: Uint8Array.from({ length: w * h }, (_, i) => {
            const x = i % w,
              y = Math.floor(i / w)
            return 32 + (((x >> 3) * 7 + (y >> 3) * 5 + seed + Number((x + y) % 5 === 0)) % 160)
          }),
        })
        const planes = (): [Av1FilterPlane, Av1FilterPlane, Av1FilterPlane] => [
          plane(width, height, 5),
          plane(width >> sx, height >> sy, 11),
          plane(width >> sx, height >> sy, 19),
        ]
        const miColumns = width / 4,
          miRows = height / 4,
          n = miColumns * miRows,
          nc = (miColumns >> sx) * (miRows >> sy)
        const state: Av1PostFilterState = {
          bitDepth: 8,
          chromaShiftX: sx,
          chromaShiftY: sy,
          miColumnStart: 0,
          miRowStart: 0,
          contextMiColumns: miColumns,
          contextMiRows: miRows,
          miColumns,
          miRows,
          cdefColumns: 2,
          cdefIndices: Uint16Array.of(1, 2, 2, 1, 1, 2),
          restoration: [unit, unit, unit],
          segmentIds: Uint8Array.from({ length: n }, (_, i) => (i >> 3) & 1),
          skips: Uint8Array.from({ length: n }, (_, i) => Number(i % 20 < 6)),
          transformWidths: [
            new Uint8Array(n).fill(16),
            new Uint8Array(nc).fill(8),
            new Uint8Array(nc).fill(4),
          ],
          transformHeights: [
            new Uint8Array(n).fill(8),
            new Uint8Array(nc).fill(4),
            new Uint8Array(nc).fill(8),
          ],
        }
        const expected = applyAv1DeblockAndCdef(planes(), header, state, true)
        expect(expected.cdef[0].data).not.toEqual(planes()[0].data)
        for (const [name, failAt] of [
          ['avif_deblock_band', 0],
          ['avif_deblock_band', 2],
          ['avif_deblock_band', 8],
          ['avif_deblock_band', 13],
          ['avif_deblock_band', 16],
          ['avif_cdef_band', 9],
          ['avif_cdef_band', 12],
        ] as const) {
          let calls = 0,
            disabled = 0
          const kernels = await loadAvifKernels(async () => {
            const instance = await instantiate(variant)
            const band = instance.exports[name],
              memory = instance.exports.memory
            if (typeof band !== 'function' || !(memory instanceof WebAssembly.Memory))
              throw new Error('Missing early filter')
            return {
              exports: {
                ...instance.exports,
                [name]: (...args: number[]) => {
                  calls++
                  const status: unknown = band(...args)
                  if (calls === failAt) {
                    if (failAt === 12) {
                      memory.grow(0)
                      return status
                    }
                    throw new WebAssembly.RuntimeError('after writing the scratch band')
                  }
                  return status
                },
              },
            }
          })
          if (!kernels) throw new Error('Could not initialize AVIF')
          const actual = kernels.early(() => {
            disabled++
          })(planes(), header, state, true)
          expect(disabled).toBe(Number(failAt > 0))
          if (failAt) expect(calls).toBe(failAt)
          expect(actual.cdef).toEqual(expected.cdef)
          for (let p = 0; p < 3; p++) {
            const a = actual.deblocked[p],
              b = expected.deblocked[p]
            if (!a || !b || !a.rowOffsets || !b.rowOffsets)
              throw new Error('Missing stripe boundaries')
            for (let y = 0; y < a.height; y++) {
              const x = a.rowOffsets[y] ?? -1,
                z = b.rowOffsets[y] ?? -1
              expect(x >= 0).toBe(z >= 0)
              if (x >= 0)
                expect(a.data.subarray(x * a.stride, (x + 1) * a.stride)).toEqual(
                  b.data.subarray(z * b.stride, (z + 1) * b.stride),
                )
            }
          }
        }
        // A missing predecessor next to the left edge uses the reference's
        // packed-array boundary semantics, after one band has already committed.
        state.transformWidths[0][9 * miColumns] = 0
        state.transformWidths[0][9 * miColumns + 1] = 4
        const edgePlanes = planes()
        for (const plane of edgePlanes) {
          for (let i = 0; i < plane.data.length; i++) plane.data[i] = 127 + Number(i % 11 === 0)
        }
        const boundaryExpected = applyAv1DeblockAndCdef(
          structuredClone(edgePlanes),
          header,
          state,
          true,
        )
        const bounded = await loadAvifKernels(() => instantiate(variant))
        if (!bounded) throw new Error('Missing AVIF filters')
        let stopped = 0
        const boundaryActual = bounded.early(() => {
          stopped++
        })(edgePlanes, header, state, true)
        expect(stopped).toBe(1)
        expect(boundaryActual.cdef).toEqual(boundaryExpected.cdef)
      }
    },
  )

  it.each(variants)(
    'rejects invalid early-filter ABI dimensions and parameters in %s',
    async (variant) => {
      const { exports } = await instantiate(variant)
      const cdef = exports.avif_cdef_band,
        deblock = exports.avif_deblock_band
      const pointer = exports.avif_band_workspace,
        memory = exports.memory
      if (
        typeof cdef !== 'function' ||
        typeof deblock !== 'function' ||
        typeof pointer !== 'function' ||
        !(memory instanceof WebAssembly.Memory)
      )
        throw new Error('Missing early filter ABI')
      const address: unknown = pointer()
      if (typeof address !== 'number') throw new Error('Missing workspace')
      const data = new Uint8Array(memory.buffer, address)
      for (const args of [
        [0, 1, 1, 0, 3, 0, 0],
        [4097, 1, 1, 0, 3, 0, 0],
        [8, 1, 2, 0, 3, 0, 0],
        [8, 0, 0, 0, 9, 0, 0],
        [8, 0, 0, 0, 3, 0, 2],
      ])
        expect(cdef(...args)).not.toBe(0)
      data[0] = 16
      expect(cdef(8, 1, 1, 0, 3, 0, 0)).not.toBe(0)
      for (const args of [
        [8, 8, 8, 8, 4, 8, 0, 1, 0, 0],
        [7, 8, 7, 8, 0, 4, 0, 1, 0, 0],
        [8, 8, 8, 8, 0, 4, 0, 1, 8, 0],
        [8, -1, 8, 8, 0, 4, 0, 1, 0, 0],
      ])
        expect(deblock(...args)).not.toBe(0)
      data[0] = 64
      expect(deblock(8, 8, 8, 8, 0, 4, 0, 1, 0, 0)).not.toBe(0)
    },
  )
})

const generatedTileImage = async (bias = 0, height = 421) => {
  const width = 73
  const sink = new Uint8ArraySink()
  const encoder = await createAvifEncoder(sink, {
    width,
    height,
    pixelFormat: 'gray8',
    options: { lossless: true },
  })
  const data = Uint8Array.from(
    { length: width * height },
    (_, i) => 96 + bias + 3 * ((((i % width) >> 2) + (Math.floor(i / width) >> 2)) % 7),
  )
  await encoder.write({ x: 0, y: 0, width, height, format: 'gray8', stride: width, data })
  await encoder.finish()
  return new MemorySource(sink.toUint8Array())
}

describe('AVIF tile reconstruction', () => {
  it('requires a positive integer tile selection threshold', () => {
    for (const minimumPixels of [0, -1, 0.5, Number.NaN, Infinity]) {
      expect(() =>
        createWasmAvifAcceleratorWithLoader(() => instantiate(), { minimumPixels }),
      ).toThrow('positive integer')
    }
  })

  it('resumes interleaved tile readers that share one WASM instance', async () => {
    let bands = 0
    const accelerator = createWasmAvifAcceleratorWithLoader(
      async () => {
        const { exports } = await instantiate()
        const run = exports.avif_tile_band
        if (typeof run !== 'function') throw new Error('Missing tile decoder')
        return {
          exports: {
            ...exports,
            avif_tile_band: (y: number) => {
              const status: unknown = run(y)
              if (status === 0) bands++
              return status
            },
          },
        }
      },
      { variant: 'scalar' },
    )
    const codec = accelerator.accelerate(avifCodec)
    const sources = await Promise.all([generatedTileImage(), generatedTileImage(17)])
    const expected = await Promise.all(sources.map((source) => digest(avifCodec, source)))
    const readers = await Promise.all(
      sources.map(async (source, index) => {
        const decoder = await codec.createDecoder?.(source, defaultImageLimits, {
          tolerantDecoding: index === 1,
        })
        if (!decoder) throw new Error('Missing decoder')
        return decoder.decode()[Symbol.asyncIterator]()
      }),
    )
    const hashes = [createHash('sha256'), createHash('sha256')]
    const rows: number[][][] = [[], []]
    for (;;) {
      const blocks = await Promise.all(readers.map((reader) => reader.next()))
      if (blocks.every((block) => block.done)) break
      for (const [i, step] of blocks.entries()) {
        if (step.done) continue
        const block = step.value
        hashes[i]?.update(block.data)
        rows[i]?.push([block.x, block.y, block.width, block.height, block.stride])
      }
    }
    expect(hashes.map((h, i) => ({ hash: h.digest('hex'), rows: rows[i] }))).toEqual(expected)
    expect(expected[0]?.hash).not.toBe(expected[1]?.hash)
    expect(bands).toBeGreaterThan(3)
  })

  it.each(variants)(
    'replays a %s tile after output has begun and preserves every row',
    async (variant) => {
      const source = await generatedTileImage()
      const expected = await digest(avifCodec, source)
      let emitted = 0,
        completed = 0,
        failed = 0
      const accelerator = createWasmAvifAcceleratorWithLoader(
        async () => {
          const { exports } = await instantiate(variant)
          const run = exports.avif_tile_band
          if (typeof run !== 'function') throw new Error('Missing tile decoder')
          return {
            exports: {
              ...exports,
              avif_tile_band: (y: number) => {
                const status: unknown = run(y)
                if (emitted && !failed) {
                  failed++
                  throw new WebAssembly.RuntimeError('interrupted after writing the next band')
                }
                if (status === 0) completed++
                return status
              },
            },
          }
        },
        { variant },
      )
      const codec = accelerator.accelerate(avifCodec)
      expect(
        await digest(codec, source, undefined, () => {
          emitted++
        }),
      ).toEqual(expected)
      expect(failed).toBe(1)
      expect(completed).toBeGreaterThanOrEqual(2)
      const before = completed
      expect(await digest(codec, source)).toEqual(expected)
      expect(completed - before).toBeGreaterThanOrEqual(4)
    },
  )

  it.each(variants)(
    'recovers from an interrupted %s tile or horizontal pass after vertical deblocking',
    async (variant) => {
      const { codedImages } = await inspectAvifBitstreams(await generatedTileImage())
      const coded = codedImages[0],
        obu = coded?.obus.find((o) => o.type === av1ObuType.frame)
      if (!coded || !obu) throw new Error('Missing generated tile')
      const parsed = parseAv1Frame(coded.sequence, obu.payload)
      const frame = {
        ...parsed,
        header: {
          ...parsed.header,
          allLossless: false,
          loopFilterLevels: [36, 36, 24, 24],
          loopFilterSharpness: 3,
        },
      }
      const expected = decodeRestrictedAv1Intra(coded.sequence, frame)
      const original = decodeRestrictedAv1Intra(coded.sequence, parsed)
      expect(original.y).not.toEqual(expected.y)
      for (const name of ['avif_tile_band', 'avif_deblock_band'] as const) {
        let calls = 0
        const kernels = await loadAvifKernels(async () => {
          const { exports } = await instantiate(variant)
          const run = exports[name]
          if (typeof run !== 'function') throw new Error('Missing band')
          return {
            exports: {
              ...exports,
              [name]: (...args: number[]) => {
                const status: unknown = run(...args)
                if (++calls === 2)
                  throw new WebAssembly.RuntimeError('failed after writing scratch')
                return status
              },
            },
          }
        })
        const tiles = await kernels?.tiles?.(coded.sequence, frame, true)
        if (!kernels || !tiles) throw new Error('Missing tile module')
        const actual = decodeRestrictedAv1Intra(
          coded.sequence,
          frame,
          () => {},
          kernels.early(() => {}),
          tiles,
        )
        expect(calls).toBe(2)
        expect(actual.y).toEqual(expected.y)
        expect(actual.u).toEqual(expected.u)
        expect(actual.v).toEqual(expected.v)
      }
    },
  )

  it.each(variants)(
    'rejects invalid tile dimensions, lengths and band positions in %s',
    async (variant) => {
      const { exports } = await instantiate(variant)
      const {
        memory,
        avif_tile_header: header,
        avif_tile_prepare: prepare,
        avif_tile_band: band,
      } = exports
      if (
        !(memory instanceof WebAssembly.Memory) ||
        typeof header !== 'function' ||
        typeof prepare !== 'function' ||
        typeof band !== 'function'
      )
        throw new Error('Missing tile ABI')
      const address: unknown = header()
      if (typeof address !== 'number') throw new Error('Missing tile header')
      const params = new Uint32Array(memory.buffer, address, 33)
      params.set([
        64, 192, 64, 1, 0, 1, 0, 0, 0, 0, 80, 0, 0, 0, 0, 0, 0, 0, 0, 64, 64, 64, 0, 0, 0, 0, 0, 0,
        15, 15, 15, 0, 0,
      ])
      expect(prepare(0)).toBe(0)
      expect(prepare(0x7fffffff)).toBe(0)
      params[0] = 4097
      expect(prepare(1)).toBe(0)
      params[0] = 64
      expect(prepare(1)).toBeGreaterThan(0)
      const workingBytes = memory.buffer.byteLength
      new Uint32Array(memory.buffer, address, 37)[1] = 65536
      expect(prepare(1)).toBeGreaterThan(0)
      expect(memory.buffer.byteLength).toBe(workingBytes)
      expect(band(64)).not.toBe(0)
      expect(band(0)).not.toBe(0)
    },
  )
})

describe('AVIF filtered tile windows', () => {
  it.each(variants)(
    'replays an interrupted %s filtered tile without repeating a crop row',
    async (variant) => {
      const source = await generatedTileImage(0, 837)
      const inspected = await inspectAvifBitstreams(source)
      const coded = inspected.codedImages[0]
      const obu = coded?.obus.find((o) => o.type === av1ObuType.frame)
      if (!coded || !obu) throw new Error('Missing generated AV1 frame')
      const parsed = parseAv1Frame(coded.sequence, obu.payload)
      const frame = {
        ...parsed,
        header: {
          ...parsed.header,
          allLossless: false,
          loopFilterLevels: [36, 36, 24, 24],
          loopFilterSharpness: 3,
        },
      }
      const reference = decodeRestrictedAv1Intra(coded.sequence, frame)
      const region = { x: 3, y: 41, width: 67, height: 773 }
      const expected = av1ToRgbaRegion(coded.sequence, reference, region, inspected.nclx)
      for (const operation of [
        'avif_tile_band',
        'avif_deblock_band',
        'avif_restore_band',
      ] as const) {
        let published = 0,
          failures = 0
        const kernels = await loadAvifKernels(async () => {
          const instance = await instantiate(variant)
          const run = instance.exports[operation]
          if (typeof run !== 'function') throw new Error('Missing band kernel')
          return {
            exports: {
              ...instance.exports,
              [operation]: (...args: number[]) => {
                const status: unknown = run(...args)
                if (published >= 320 && failures === 0) {
                  failures++
                  throw new WebAssembly.RuntimeError('failed after mutating the unpublished window')
                }
                return status
              },
            },
          }
        })
        const tiles = await kernels?.tiles?.(coded.sequence, frame, true, 64 * 1024 * 1024)
        const decoder = tiles?.filtered?.create(
          { x: 0, y: 0, width: reference.width, height: reference.height },
          inspected.nclx,
          () => region,
        )
        if (!decoder) throw new Error('Expected the streaming filters')
        for await (const block of decoder.decode(region)) {
          expect(block.y).toBe(published)
          const first = published * region.width * 4
          expect(block.data).toEqual(expected.subarray(first, first + block.data.length))
          published += block.height
        }
        expect(published).toBe(region.height)
        expect(failures).toBe(1)
      }
    },
  )
  it.each(variants)(
    'matches exact %s RGB rounding and chroma interpolation for odd crops',
    async (variant) => {
      const width = 81,
        height = 139
      const sink = new Uint8ArraySink()
      const encoder = await createAvifEncoder(sink, {
        width,
        height,
        pixelFormat: 'rgb8',
        options: { lossless: true },
      })
      const data = Uint8Array.from(
        { length: width * height * 3 },
        (_, i) => (i * 83 + (i >>> 4) * 19 + (i >>> 8)) & 255,
      )
      await encoder.write({ x: 0, y: 0, width, height, format: 'rgb8', stride: width * 3, data })
      await encoder.finish()
      const { codedImages } = await inspectAvifBitstreams(new MemorySource(sink.toUint8Array()))
      const im = codedImages[0]
      const obu = im?.obus.find((o) => o.type === av1ObuType.frame)
      if (!im || !obu) throw new Error('Missing generated color tile')
      const parsed = parseAv1Frame(im.sequence, obu.payload)
      const frame = {
        ...parsed,
        header: { ...parsed.header, allLossless: false, loopFilterLevels: [10, 10, 8, 8] },
      }
      const reference = decodeRestrictedAv1Intra(im.sequence, frame)
      let conversions = 0,
        failAt = 0,
        interrupted = false
      const kernels = await loadAvifKernels(async () => {
        const instance = await instantiate(variant)
        const run = instance.exports.avif_stream_rgba
        if (typeof run !== 'function') throw new Error('Missing color kernel')
        return {
          exports: {
            ...instance.exports,
            avif_stream_rgba: (...args: number[]) => {
              const rc: unknown = run(...args)
              if (rc === 0) conversions++
              if (failAt && conversions === failAt) {
                interrupted = true
                throw new WebAssembly.RuntimeError('failed after color conversion')
              }
              return rc
            },
          },
        }
      })
      const tiles = await kernels?.tiles?.(im.sequence, frame, false, 64 * 1024 * 1024)
      if (!tiles?.filtered) throw new Error('Missing streaming reader')
      for (const matrixCoefficients of [1, 2, 5, 6, 9]) {
        for (const fullRange of [true, false]) {
          const color = { primaries: 1, transferCharacteristics: 1, matrixCoefficients, fullRange }
          for (const region of [
            { x: 0, y: 0, width, height },
            { x: 5, y: 11, width: 73, height: 119 },
            { x: 80, y: 138, width: 1, height: 1 },
          ]) {
            const decoder = tiles.filtered.create(
              { x: 0, y: 0, width, height },
              color,
              () => region,
            )
            for await (const b of decoder.decode(region)) {
              const want = av1ToRgbaRegion(
                im.sequence,
                reference,
                { ...region, y: region.y + b.y, height: b.height },
                color,
              )
              expect(b.data).toEqual(want)
            }
          }
        }
      }
      expect(conversions).toBe(100)
      failAt = conversions + 3
      const full = { x: 0, y: 0, width, height }
      const decoder = tiles.filtered.create(full, undefined, () => full)
      let published = 0
      for await (const block of decoder.decode()) {
        expect(block.y).toBe(published)
        expect(block.data).toEqual(
          av1ToRgbaRegion(im.sequence, reference, { ...full, y: published, height: block.height }),
        )
        published += block.height
      }
      expect(published).toBe(height)
      expect(interrupted).toBe(true)
    },
  )

  it.each(variants)(
    'bounds %s filter storage independently of frame height and rejects invalid ranges',
    async (variant) => {
      const { exports } = await instantiate(variant)
      const {
        memory,
        avif_stream_config: config,
        avif_tile_header: header,
        avif_tile_prepare: prepare,
        avif_stream_output: output,
        avif_restore_band: restore,
      } = exports
      if (
        !(memory instanceof WebAssembly.Memory) ||
        typeof config !== 'function' ||
        typeof header !== 'function' ||
        typeof prepare !== 'function' ||
        typeof output !== 'function' ||
        typeof restore !== 'function'
      )
        throw new Error('Missing streaming filters')
      const configAt: unknown = config(),
        headerAt: unknown = header()
      if (typeof configAt !== 'number' || typeof headerAt !== 'number')
        throw new Error('Invalid directory')
      const heights = [512, 8192, 65536]
      const sizes: number[] = []
      for (const height of heights) {
        const h = new Uint32Array(memory.buffer, headerAt, 37)
        h.fill(0)
        h.set([4096, height, 128, 0, 1])
        h.set([3, 3, 3, 64, 64, 64], 16)
        const cfg = new Uint32Array(memory.buffer, configAt, 34)
        cfg.fill(0)
        cfg.set([0, 4, 8])
        expect(prepare(256, 1)).toBeGreaterThan(0)
        sizes.push(memory.buffer.byteLength)
        expect(output(1)).not.toBe(0)
        expect(output(height)).not.toBe(0)
        expect(restore(4096, 0, 4096, 32, 0, 1)).not.toBe(0)
      }
      expect(new Set(sizes).size).toBe(1)
      const cfg = new Uint32Array(memory.buffer, configAt, 34)
      cfg[2] = 16
      expect(prepare(256, 1)).toBe(0)
    },
  )
})

describe('AVIF 10-bit tiles', () => {
  it.each(variants)(
    'preserves native %s samples and resumes at the first unpublished band',
    async (variant) => {
      const width = 73,
        height = 421
      const sink = new Uint8ArraySink()
      const encoder = await createAvifEncoder(sink, {
        width,
        height,
        pixelFormat: 'rgb8',
        options: { lossless: true },
      })
      const pixels = Uint8Array.from({ length: width * height * 3 }, (_, i) => {
        const x = Math.floor(i / 3) % width,
          y = Math.floor(i / (width * 3))
        return 96 + (i % 3) * 40 + 4 * (((x >> 2) + (y >> 2)) % 9)
      })
      await encoder.write({
        x: 0,
        y: 0,
        width,
        height,
        format: 'rgb8',
        stride: 3 * width,
        data: pixels,
      })
      await encoder.finish()
      const { codedImages } = await inspectAvifBitstreams(new MemorySource(sink.toUint8Array()))
      const image = codedImages[0]
      const obu = image?.obus.find((obu) => obu.type === av1ObuType.frame)
      if (!image || !obu) throw new Error('Missing generated AVIF')
      const frame = parseAv1Frame(image.sequence, obu.payload)
      // The lossless tile syntax without a palette is common to both bit depths.
      // Increasing the prediction midpoint produces real native values above 255.
      const sequence = { ...image.sequence, bitDepth: 10 as const }
      const reference = [...decodeRestrictedAv1IntraRows(sequence, frame)]
      expect(reference[0]?.frame.y).toBeInstanceOf(Uint16Array)
      expect(reference[0]?.frame.y.some((value) => value > 255)).toBe(true)
      for (const fail of [false, true]) {
        let calls = 0,
          failures = 0,
          published = 0
        const kernels = await loadAvifKernels(async () => {
          const { exports } = await instantiate(variant)
          const run = exports.avif_tile_band
          if (typeof run !== 'function') throw new Error('Missing AV1 tile kernel')
          return {
            exports: {
              ...exports,
              avif_tile_band: (y: number) => {
                const result: unknown = run(y)
                if (result === 0) calls++
                if (fail && published >= 128 && failures === 0) {
                  failures++
                  throw new WebAssembly.RuntimeError('interrupted high-depth reconstruction')
                }
                return result
              },
            },
          }
        })
        const tiles = await kernels?.tiles?.(sequence, frame, fail)
        if (!tiles) throw new Error('Missing high-depth tile reader')
        let index = 0
        for (const band of decodeRestrictedAv1IntraRows(sequence, frame, tiles)) {
          expect(band.y).toBe(published)
          expect(band).toEqual(reference[index++])
          published += band.height
        }
        expect(published).toBe(height)
        expect(calls).toBe(fail ? 4 : 7)
        expect(failures).toBe(Number(fail))
      }
      const filtered = {
        ...frame,
        header: { ...frame.header, allLossless: false, loopFilterLevels: [40, 38, 20, 20] },
      }
      const decoded = decodeRestrictedAv1Intra(sequence, filtered)
      const region = { x: 3, y: 27, width: 65, height: 367 }
      const expected = av1ToRgbaRegion(sequence, decoded, region)
      let published = 0,
        restored = 0,
        interrupted = 0
      const kernels = await loadAvifKernels(async () => {
        const { exports } = await instantiate(variant)
        const restore = exports.avif_restore_band
        if (typeof restore !== 'function') throw new Error('Missing restoration band')
        return {
          exports: {
            ...exports,
            avif_restore_band: (...args: number[]) => {
              const rc: unknown = restore(...args)
              if (rc === 0) restored++
              if (published >= 160 && !interrupted) {
                interrupted++
                throw new WebAssembly.RuntimeError('interrupted high-depth filter window')
              }
              return rc
            },
          },
        }
      })
      const tiles = await kernels?.tiles?.(sequence, filtered, true, 64 * 1024 * 1024)
      if (!tiles?.filtered) throw new Error('Missing high-depth filter window')
      const decoder = tiles.filtered.create({ x: 0, y: 0, width, height }, undefined, () => region)
      for await (const block of decoder.decode(region)) {
        expect(block.y).toBe(published)
        const offset = published * region.width * 4
        expect(block.data).toEqual(expected.subarray(offset, offset + block.data.length))
        published += block.height
      }
      expect(published).toBe(region.height)
      expect(restored).toBeGreaterThan(5)
      expect(interrupted).toBe(1)
    },
  )
  it.each(variants)(
    'bounds the %s 10-bit filter arena and rejects unsupported headers',
    async (variant) => {
      const { exports } = await instantiate(variant)
      const {
        memory,
        avif_tile_header: header,
        avif_tile_prepare_10: prepare,
        avif_stream_config: config,
        avif_stream_planes: planes,
      } = exports
      if (
        !(memory instanceof WebAssembly.Memory) ||
        typeof header !== 'function' ||
        typeof prepare !== 'function' ||
        typeof config !== 'function' ||
        typeof planes !== 'function'
      )
        throw new Error('Missing 10-bit band ABI')
      const headerAt: unknown = header(),
        configAt: unknown = config(),
        directory: unknown = planes()
      if (
        typeof headerAt !== 'number' ||
        typeof configAt !== 'number' ||
        typeof directory !== 'number'
      )
        throw new Error('Invalid band ABI addresses')
      const sizes: number[] = []
      for (const height of [512, 8192, 65536]) {
        const h = new Uint32Array(memory.buffer, headerAt, 37)
        h.fill(0)
        h.set([2048, height, 128, 0, 1])
        h.set([1, 1, 1, 64, 64, 64], 16)
        new Uint32Array(memory.buffer, configAt, 34).set([10, 4, 8])
        expect(prepare(257, 1)).toBeGreaterThan(0)
        expect(
          [...new Uint32Array(memory.buffer, directory, 3)].every(
            (offset) => offset > 0 && offset % 2 === 0,
          ),
        ).toBe(true)
        sizes.push(memory.buffer.byteLength)
      }
      expect(new Set(sizes).size).toBe(1)
      const h = new Uint32Array(memory.buffer, headerAt, 37)
      h[0] = 2049
      expect(prepare(257, 1)).toBe(0)
      h[0] = 2048
      h[16] = 2
      expect(prepare(257, 1)).toBe(0)
      h[16] = 1
      h[32] = 1
      expect(prepare(257, 1)).toBe(0)
    },
  )
})

describe('AVIF auxiliary alpha reconstruction', () => {
  it.each(variants)(
    'recovers a %s alpha merge after publishing premultiplied rows',
    async (variant) => {
      const source = await fixture('alpha-premultiplied-64x48')
      const request = { x: 3, y: 5, width: 57, height: 41 }
      let published = false,
        failures = 0,
        merged = 0
      const codec = createWasmAvifAcceleratorWithLoader(
        async (selected) => {
          const { exports } = await instantiate(selected)
          const merge = exports.avif_merge_alpha
          if (typeof merge !== 'function') throw new Error('Missing alpha kernel')
          return {
            exports: {
              ...exports,
              avif_merge_alpha: (...args: number[]) => {
                const rc: unknown = merge(...args)
                if (rc === 0) merged++
                if (published && !failures) {
                  failures++
                  throw new Error('Interrupted after native merge')
                }
                return rc
              },
            },
          }
        },
        { variant, minimumPixels: 1 },
      ).accelerate(avifCodec)
      expect(
        await digest(codec, source, request, () => {
          published = true
        }),
      ).toEqual(await digest(avifCodec, source, request))
      expect(failures).toBe(1)
      expect(merged).toBe(2)
    },
  )

  it.each(variants)(
    'resumes the %s auxiliary tile after output and preserves scaled crops',
    async (variant) => {
      const source = await fixture('bounded-row-alpha-lossless-64x192')
      let loads = 0,
        published = false,
        failed = false
      const codec = createWasmAvifAcceleratorWithLoader(
        async (selected) => {
          const { exports } = await instantiate(selected)
          const aux = loads++ === 1
          const band = exports.avif_tile_band
          if (typeof band !== 'function') throw new Error('Missing tile kernel')
          return {
            exports: {
              ...exports,
              avif_tile_band: (y: number) => {
                if (aux && published && !failed) {
                  failed = true
                  throw new Error('Interrupted auxiliary tile')
                }
                return band(y)
              },
            },
          }
        },
        { variant, minimumPixels: 1 },
      ).accelerate(avifCodec)
      for (const scaleDenominator of [1, 2, 4, 8] as const) {
        const request = { x: 1, y: 1, scaleDenominator }
        expect(
          await digest(codec, source, request, () => {
            published = true
          }),
        ).toEqual(await digest(avifCodec, source, request))
      }
      expect(loads).toBe(2)
      expect(failed).toBe(true)
    },
  )

  it.each(variants)('checks %s packed alpha capacity and flags before writing', async (variant) => {
    const { exports } = await instantiate(variant)
    const merge = exports.avif_merge_alpha
    if (typeof merge !== 'function') throw new Error('Missing alpha kernel')
    for (const args of [
      [0, 1, 0],
      [-1, 1, 0],
      [65536, 1, 0],
      [1, 2, 0],
      [1, 0, 2],
    ])
      expect(merge(...args)).not.toBe(0)
  })
})

describe('10-bit AVIF auxiliary alpha', () => {
  it.each(variants)(
    'matches %s scaled alpha and resumes after a filtered merge fails',
    async (variant) => {
      const small = await fixture('alpha-full-10bpc-64x48')
      const large = await fixture('linku-plum-10bpc-alpha-full')
      let published = false,
        failed = false,
        merges = 0,
        averaged = 0
      const codec = createWasmAvifAcceleratorWithLoader(
        async (selected) => {
          const { exports } = await instantiate(selected)
          const merge = exports.avif_merge_alpha_10,
            average = exports.avif_average_alpha_10
          if (typeof merge !== 'function' || typeof average !== 'function')
            throw new Error('Missing 10-bit alpha ABI')
          return {
            exports: {
              ...exports,
              avif_average_alpha_10: (...args: number[]) => {
                const status: unknown = average(...args)
                if (status === 0) averaged++
                return status
              },
              avif_merge_alpha_10: (...args: number[]) => {
                const status: unknown = merge(...args)
                if (status === 0) merges++
                if (published && !failed) {
                  failed = true
                  throw new WebAssembly.RuntimeError('Interrupted after a 10-bit merge')
                }
                return status
              },
            },
          }
        },
        { variant, minimumPixels: 1 },
      ).accelerate(avifCodec)
      for (const scaleDenominator of [1, 2, 4, 8] as const) {
        const request = { x: 1, y: 1, scaleDenominator }
        expect(await digest(codec, small, request)).toEqual(await digest(avifCodec, small, request))
      }
      expect(averaged).toBeGreaterThanOrEqual(3)
      const request = { x: 31, y: 63, width: 97, height: 277 }
      expect(
        await digest(codec, large, request, () => {
          published = true
        }),
      ).toEqual(await digest(avifCodec, large, request))
      expect(merges).toBeGreaterThan(4)
      expect(failed).toBe(true)
    },
  )
  it.each(variants)(
    'normalizes all %s ten-bit alpha samples across both ranges',
    async (variant) => {
      const { exports } = await instantiate(variant)
      const { memory, avif_band_workspace: pointer, avif_merge_alpha_10: merge } = exports
      if (
        !(memory instanceof WebAssembly.Memory) ||
        typeof pointer !== 'function' ||
        typeof merge !== 'function'
      )
        throw new Error('Missing 10-bit alpha workspace')
      const address: unknown = pointer()
      if (typeof address !== 'number') throw new Error('Invalid alpha workspace')
      const pixels = new Uint8Array(memory.buffer, address, 4096)
      const samples = new Uint16Array(memory.buffer, address + pixels.length, 1024)
      for (let i = 0; i < samples.length; i++) samples[i] = i
      for (const full of [false, true])
        for (const premultiplied of [false, true]) {
          pixels.fill(59)
          expect(merge(1024, Number(full), Number(premultiplied))).toBe(0)
          for (let i = 0; i < samples.length; i++) {
            const alpha = Math.min(
              255,
              Math.max(0, Math.round(((i - (full ? 0 : 64)) * 255) / (full ? 1023 : 876))),
            )
            const color = premultiplied
              ? alpha
                ? Math.min(255, Math.round((59 * 255) / alpha))
                : 0
              : 59
            expect(pixels[i * 4 + 3]).toBe(alpha)
            expect(pixels[i * 4]).toBe(color)
          }
        }
      samples[0] = 1024
      expect(merge(1024, 1, 0)).not.toBe(0)
      expect(merge(65536, 1, 0)).not.toBe(0)
    },
  )
})

describe('AVIF multi-tile reconstruction', () => {
  it.each(variants)(
    'resumes a %s tile row after a crop crosses internal filter boundaries',
    async (variant) => {
      const source = await fixture('libaom-lossy-multitile-yuv420-256x256')
      const request = { x: 13, y: 31, width: 221, height: 207 }
      let emitted = 0,
        failures = 0,
        columnRows = 0
      const codec = createWasmAvifAcceleratorWithLoader(
        async (selected) => {
          const { exports } = await instantiate(selected)
          const row = exports.avif_tile_row
          if (typeof row !== 'function') throw new Error('Missing multi-tile reader')
          return {
            exports: {
              ...exports,
              avif_tile_row: (...args: number[]) => {
                const rc: unknown = row(...args)
                if (rc === 0) columnRows++
                if (emitted && !failures) {
                  failures++
                  throw new Error('Interrupted the second tile row')
                }
                return rc
              },
            },
          }
        },
        { variant },
      ).accelerate(avifCodec)
      expect(
        await digest(codec, source, request, () => {
          emitted++
        }),
      ).toEqual(await digest(avifCodec, source, request))
      expect(columnRows).toBe(2)
      expect(failures).toBe(1)
    },
  )

  it.each(variants)(
    'bounds %s tile-column state and validates hostile tile-row extents',
    async (variant) => {
      const { exports } = await instantiate(variant)
      const {
        memory,
        avif_tile_header: header,
        avif_tile_columns: columns,
        avif_stream_config: config,
        avif_tile_prepare: prepare,
        avif_tile_row: row,
      } = exports
      if (
        !(memory instanceof WebAssembly.Memory) ||
        typeof header !== 'function' ||
        typeof columns !== 'function' ||
        typeof config !== 'function' ||
        typeof prepare !== 'function' ||
        typeof row !== 'function'
      )
        throw new Error('Missing multi-tile ABI')
      const h: unknown = header(),
        c: unknown = columns(),
        s: unknown = config()
      if (typeof h !== 'number' || typeof c !== 'number' || typeof s !== 'number')
        throw new Error('Invalid multi-tile addresses')
      new Uint32Array(memory.buffer, s, 34).set([0, 4])
      const layout = () => new Uint32Array(memory.buffer, c, 24)
      const start = (height: number) => {
        new Uint32Array(memory.buffer, h, 37).set([3840, height, 128, 0, 1])
        for (let i = 0; i < 8; i++) layout().set([i === 7 ? 256 : 512, 1024, 512], 3 * i)
        return prepare(8, 2)
      }
      const sizes: number[] = []
      for (const height of [512, 8192, 65536]) {
        expect(start(height)).toBeGreaterThan(0)
        sizes.push(memory.buffer.byteLength)
        expect(row(0, 95)).not.toBe(0)
      }
      expect(new Set(sizes).size).toBe(1)
      expect(start(512)).toBeGreaterThan(0)
      layout()[2] = 1025
      expect(row(0, 128)).not.toBe(0)
      expect(start(512)).toBeGreaterThan(0)
      expect(row(0, 256)).toBe(0)
      expect(row(256, 256)).not.toBe(0)
      layout()[0] = 513
      expect(prepare(8, 2)).toBe(0)
      layout()[0] = 512
      layout()[22] = 0xffffffff
      expect(prepare(8, 2)).toBe(0)
      expect(prepare(65, 2)).toBe(0)
    },
  )
})

describe('AVIF grid cell streams', () => {
  it('reads each compiled asset once while keeping simultaneous cell memories independent', async () => {
    const bytes = await readFile(
      new URL('../src/accelerator-entries/avif-decoder.wasm', import.meta.url),
    )
    let reads = 0
    const load = cachedAvifInstances(async () => {
      if (++reads === 1) throw new Error('Temporary asset read failure')
      return bytes
    })
    await expect(load('scalar')).rejects.toThrow('Temporary asset read failure')
    const [left, right] = await Promise.all([load('scalar'), load('scalar')])
    expect(left.exports.memory).not.toBe(right.exports.memory)
    expect(reads).toBe(2)
  })
  it.each(variants)(
    'stitches an odd %s alpha grid crop across both axes after a cell fails',
    async (variant) => {
      const source = await fixture('libavif-imir-clap-irot-grid-alpha-160x160')
      const request = { x: 7, y: 5, width: 101, height: 85 }
      let loads = 0,
        published = 0,
        failures = 0
      const codec = createWasmAvifAcceleratorWithLoader(
        async (selected) => {
          const { exports } = await instantiate(selected)
          const slot = loads++,
            run = exports.avif_restore_band
          if (typeof run !== 'function') throw new Error('Missing filtered cell ABI')
          return {
            exports: {
              ...exports,
              avif_restore_band: (...args: number[]) => {
                const rc: unknown = run(...args)
                if (slot === 3 && published && !failures) {
                  failures++
                  throw new Error('Interrupted second column alpha')
                }
                return rc
              },
            },
          }
        },
        { variant, minimumPixels: 1 },
      ).accelerate(avifCodec)
      expect(
        await digest(codec, source, request, () => {
          published++
        }),
      ).toEqual(await digest(avifCodec, source, request))
      expect(loads).toBe(4)
      expect(failures).toBe(1)
      expect(published).toBeGreaterThan(2)
    },
  )
  it.each(variants)(
    'reuses one %s instance for consecutive grid cells and validates cropped rows',
    async (variant) => {
      const source = await fixture('sofa_grid1x5_420')
      const request = { x: 111, y: 143, width: 879, height: 342 }
      const { counts, codec } = observe(undefined, variant)
      expect(await digest(codec, source, request)).toEqual(await digest(avifCodec, source, request))
      expect(counts.loads).toBe(1)
      expect(counts.tiles).toBe(12)
    },
  )
})

describe('10-bit AVIF self-guided restoration', () => {
  it.each(variants)('restores odd %s crop rows and recovers after output', async (variant) => {
    const source = await fixture('self-guided-10bpc-yuv444-320x192')
    const crop = { x: 7, y: 19, width: 277, height: 157 }
    const expected = await digest(avifCodec, source, crop)
    for (const fail of [false, true]) {
      let published = false
      let interrupted = false
      const { codec, counts } = observe(() => {
        if (fail && published && !interrupted) {
          interrupted = true
          throw new WebAssembly.RuntimeError('Interrupted 10-bit restoration')
        }
      }, variant)
      expect(
        await digest(codec, source, crop, () => {
          published = true
        }),
      ).toEqual(expected)
      expect(counts.tiles).toBeGreaterThan(0)
      expect(counts.successes).toBeGreaterThan(0)
      expect(interrupted).toBe(fail)
    }
  })
})

describe('AVIF grid column memory limits', () => {
  it.each(variants)(
    'enforces a private %s page limit and replays a rejected cell',
    async (variant) => {
      // Rearrange the five committed sofa cells horizontally. Only the primary
      // grid descriptor and its spatial extent change. AV1 payloads stay intact.
      const bytes = await readFile(
        new URL('../benchmark/corpus/files/avif/sofa_grid1x5_420.avif', import.meta.url),
      )
      const grid = bytes.indexOf(Uint8Array.of(0, 0, 4, 0, 4, 0, 3, 2))
      const extent = bytes.indexOf(Uint8Array.of(0, 0, 4, 0, 0, 0, 3, 2))
      if (grid < 0 || extent < 0) throw new Error('Missing sofa grid fields')
      bytes.set([0, 0, 0, 4, 20, 0, 0, 154], grid)
      bytes.set([0, 0, 20, 0, 0, 0, 0, 154], extent)
      const source = new MemorySource(bytes)
      const request = { x: 101, y: 5, width: 4801, height: 139 }
      const expected = await digest(avifCodec, source, request)
      const memories: WebAssembly.Memory[] = []
      let limited = 0,
        rejected = 0
      const codec = createWasmAvifAcceleratorWithLoader(
        async (selected) => {
          const { exports } = await instantiate(selected)
          const memory = exports.memory,
            run = exports.avif_bounded_tile_prepare
          if (!(memory instanceof WebAssembly.Memory) || typeof run !== 'function')
            throw new Error('Missing grid allocation ABI')
          const index = memories.push(memory) - 1
          return {
            exports: {
              ...exports,
              avif_bounded_tile_prepare: (
                length: number,
                mode: number,
                depth: number,
                pages: number,
              ) => {
                expect(pages).toBeGreaterThan(1)
                expect(pages).toBeLessThan(224)
                if (index === 3) {
                  const before = memory.buffer.byteLength
                  expect(run(length, mode, depth, 1)).toBe(0)
                  expect(memory.buffer.byteLength).toBe(before)
                  rejected++
                  return 0
                }
                const status: unknown = run(length, mode, depth, pages)
                if (typeof status === 'number' && status > 0) limited++
                expect(memory.buffer.byteLength).toBeLessThanOrEqual(pages * 65536)
                return status
              },
            },
          }
        },
        { variant },
      ).accelerate(avifCodec)
      expect(await digest(codec, source, request)).toEqual(expected)
      expect(new Set(memories).size).toBe(5)
      expect(limited).toBe(4)
      expect(rejected).toBe(1)
    },
  )
})

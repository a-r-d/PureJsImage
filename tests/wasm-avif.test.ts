import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { wasmAvifAccelerator } from '../src/accelerator-entries/wasm-avif-node.ts'
import {
  createWasmAvifAcceleratorWithLoader,
  loadAvifKernels,
} from '../src/accelerators/wasm/avif.ts'
import type { DecodeRequest, ImageCodec } from '../src/codec.ts'
import { avifCodec } from '../src/codec-entries/avif.ts'
import { parseAv1Frame } from '../src/codecs/av1-frame.ts'
import {
  createAv1RestorationBandFilter,
  applyAv1DeblockAndCdef,
  type Av1PostFilterState,
  type Av1FilterPlane,
  type Av1RestorationPlaneState,
} from '../src/codecs/av1-post-filter.ts'
import { inspectAvifBitstreams } from '../src/codecs/avif.ts'
import { createAvifEncoder } from '../src/codecs/avif-encode.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { av1ObuType } from '../src/codecs/av1.ts'
import { defaultImageLimits } from '../src/limits.ts'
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

const observe = (beforeBand?: () => void, variant: Variant = 'scalar') => {
  const counts = { loads: 0, calls: 0, successes: 0, deblock: 0, cdef: 0 }
  const accelerator = createWasmAvifAcceleratorWithLoader(
    async (selected) => {
      counts.loads++
      const instance = await instantiate(selected)
      const exports = { ...instance.exports }
      for (const [kind, name] of [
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
    { variant },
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
      if (name === fox || name.startsWith('diagnostic-baby-ffmpeg')) {
        expect(counts.deblock).toBeGreaterThan(1)
        if (name === fox) expect(counts.cdef).toBe(0)
        else expect(counts.cdef).toBeGreaterThan(1)
      }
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
    for (const { actual, expected } of readers)
      expect(await actual.next()).toEqual(await expected.next())
    expect(counts.successes).toBeGreaterThan(0)
    fail = true
    for (const { actual, expected } of readers) {
      for (;;) {
        const block = await actual.next()
        expect(block).toEqual(await expected.next())
        if (block.done) break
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

  it.each(variants)(
    'matches every SGR parameter set on odd, high-contrast bands with %s',
    async (variant) => {
      const { codedImages } = await inspectAvifBitstreams(await fixture(fox))
      const coded = codedImages.find((image) => image.role === 'color')
      const obu = coded?.obus.find((o) => o.type === av1ObuType.frame)
      if (!coded || !obu) throw new Error('Missing AV1 frame header')
      const width = 155,
        height = 31,
        unitSize = 128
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
    options: {},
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

import { readFile } from 'node:fs/promises'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { jpegxlCodec } from '../src/codec-entries/jpegxl.ts'
import { runJpegXlDecodeJob } from '../src/codecs/jpegxl-parallel-decode.ts'
import { createImageLibraryForPlatform } from '../src/image-core.ts'
import { nodePlatform } from '../src/node-platform.ts'
import { nodeRuntime } from '../src/node-runtime.ts'
import type { ImageRuntime } from '../src/runtime.ts'

import { decodeBands } from './helpers/jpegxl-bands.ts'

const fixture = 'benchmark/fixtures/jpegxl/generated-vardct-v0.12.0/rgb8-distance1-multi-group-odd'

// Exercise the worker kernel locally across the whole matrix. A separate
// case checks the real worker transport against a libjxl fixture.
const localRuntime: ImageRuntime = {
  ...nodeRuntime,
  async createJpegXlWorker() {
    return {
      async run(job) {
        if (job.kind !== 'decode') throw new Error('Expected a VarDCT band')
        return runJpegXlDecodeJob(job)
      },
      async close() {},
    }
  },
}

describe('JPEG XL VarDCT workers', () => {
  it('keeps native color and alpha samples across odd group boundaries and progressive passes', async () => {
    const library = createImageLibraryForPlatform([jpegxlCodec], nodePlatform)
    const width = 33,
      height = 513
    for (const format of ['gray8', 'gray16', 'rgb16', 'rgba8', 'rgba16'] as const) {
      const channels = format.startsWith('gray') ? 1 : format.startsWith('rgba') ? 4 : 3
      const length = width * height * channels
      const samples = format.endsWith('16') ? new Uint16Array(length) : new Uint8Array(length)
      for (let i = 0; i < length; i++) samples[i] = (i * 631 + (i % 21) * 2931) >>> 3
      const input = library.fromRaw(samples, { width, height, format })
      const encoded = await input
        .jpegxl({ mode: 'lossy', distance: 1, effort: 1, progressive: format === 'rgba16' })
        .toUint8Array()
      const reference = await (await library.open(encoded)).toRaw()
      expect(reference.format).toBe(format)
      const parallel = await decodeBands(encoded, localRuntime)
      if (!parallel) throw new Error(`Missing ${format} band output`)
      const view = new DataView(parallel.buffer, parallel.byteOffset, parallel.byteLength)
      let differences = 0
      for (let i = 0; i < length; i++) {
        const sample = samples instanceof Uint16Array ? view.getUint16(i * 2, false) : parallel[i]
        if (sample !== reference.data[i]) differences++
        if (channels === 4 && i % 4 === 3 && sample !== samples[i]) differences++
      }
      expect(differences, format).toBe(0)
    }
  })

  it('matches pinned libjxl alpha pixels and defers dependent alpha to the serial decoder', async () => {
    const path = 'tests/fixtures/jpegxl/grouped-alpha/'
    const direct = await readFile(`${path}sdr8-direct.jxl`)
    const actual = await decodeBands(direct, localRuntime)
    if (!actual) throw new Error('Missing independent alpha output')
    const expected = gunzipSync(await readFile(`${path}sdr8-direct.rgba.gz`))
    expect(actual.length).toBe(expected.length)
    let maximum = 0
    for (let i = 0; i < actual.length; i++) {
      const difference = Math.abs((actual[i] ?? -1000) - (expected[i] ?? 1000))
      if (i % 4 === 3 && difference) throw new Error('Changed alpha')
      maximum = Math.max(maximum, difference)
    }
    expect(maximum).toBeLessThanOrEqual(1)
    for (const name of ['sdr16-squeeze', 'linear16-shift1-associated']) {
      expect(await decodeBands(await readFile(`${path}${name}.jxl`), localRuntime)).toBeUndefined()
    }
  })

  it('caps jobs by available CPUs and cancels before publishing any photo bands', async () => {
    const controller = new AbortController()
    const reason = new Error('Stop after dispatch')
    let opened = 0,
      closed = 0,
      transferredSections = 0
    const runtime: ImageRuntime = {
      ...nodeRuntime,
      availableParallelism: () => 2,
      async createJpegXlWorker() {
        opened++
        return {
          async run(job) {
            if (job.kind === 'decode') {
              transferredSections = job.sections.filter((section) => section.length > 0).length
              controller.abort(reason)
            }
            return undefined
          },
          async close() {
            closed++
          },
        }
      },
    }
    const library = createImageLibraryForPlatform([jpegxlCodec], { ...nodePlatform, runtime })
    const input = await readFile('tests/fixtures/jpegxl/m7-effort1-context-map/image.jxl')
    const image = await library.open(input, { threads: 99 })
    await expect(image.toRaw({ signal: controller.signal })).rejects.toBe(reason)
    expect({ opened, closed }).toEqual({ opened: 1, closed: 1 })
    // The worker receives a subset of the 192 AC groups and shared headers.
    expect(transferredSections).toBeGreaterThan(0)
    expect(transferredSections).toBeLessThan(192)
  })

  it('joins real worker and caller bands with the same filtered edge pixels as a complete decode', async () => {
    let opened = 0
    const runtime: ImageRuntime = {
      ...nodeRuntime,
      availableParallelism: () => 2,
      async createJpegXlWorker() {
        opened++
        return nodeRuntime.createJpegXlWorker?.()
      },
    }
    const library = createImageLibraryForPlatform([jpegxlCodec], { ...nodePlatform, runtime })
    const input = await readFile(`${fixture}.jxl`)
    const reference = await (await library.open(input, { threads: 2 })).toRaw()
    expect(opened).toBe(0)
    const parallel = await decodeBands(input, runtime)
    expect(opened).toBe(1)
    if (!parallel || !(reference.data instanceof Uint8Array)) throw new Error('Missing RGB pixels')
    expect(Buffer.compare(parallel, reference.data)).toBe(0)
    const ppm = await readFile(`${fixture}.oracle.ppm`)
    const expected = ppm.subarray(-parallel.byteLength)
    let maximum = 0
    for (let i = 0; i < parallel.length; i++) {
      maximum = Math.max(maximum, Math.abs((parallel[i] ?? -1000) - (expected[i] ?? 1000)))
    }
    expect(maximum).toBeLessThanOrEqual(1)
  })

  it('reserves the full band budget before opening workers and rejects a truncated reply', async () => {
    let opened = 0,
      closed = 0
    const runtime: ImageRuntime = {
      ...nodeRuntime,
      async createJpegXlWorker() {
        opened++
        return {
          async run() {
            return new Uint8Array(1)
          },
          async close() {
            closed++
          },
        }
      },
    }
    const input = await readFile(`${fixture}.jxl`)
    expect(await decodeBands(input, runtime, 64 * 1024 * 1024)).toBeUndefined()
    expect(opened).toBe(0)
    expect(await decodeBands(input, runtime)).toBeUndefined()
    expect({ opened, closed }).toEqual({ opened: 1, closed: 1 })
  })
})

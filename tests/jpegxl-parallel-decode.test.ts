import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { jpegxlCodec } from '../src/codec-entries/jpegxl.ts'
import { createImageLibraryForPlatform } from '../src/image-core.ts'
import { nodePlatform } from '../src/node-platform.ts'
import { nodeRuntime } from '../src/node-runtime.ts'
import type { ImageRuntime } from '../src/runtime.ts'

import { decodeBands } from './helpers/jpegxl-bands.ts'

const fixture = 'benchmark/fixtures/jpegxl/generated-vardct-v0.12.0/rgb8-distance1-multi-group-odd'

describe('JPEG XL VarDCT workers', () => {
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

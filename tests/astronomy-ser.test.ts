import { Writable } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { nodeSink } from '../src/node-streams.ts'
import {
  encodeSer,
  formatSerTimestamp,
  openSer,
  rankSerFrames,
  type SerWriteOptions,
  serFrameSource,
  stackSerFrames,
  writeSer,
} from '../src/scientific/astronomy/ser.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { webSink } from '../src/streams.ts'

const epoch = 621355968000000000n
const sequence: SerWriteOptions = {
  width: 3,
  height: 2,
  frameCount: 2,
  pixelDepth: 16,
  layout: 'RGGB',
  frames: [Uint16Array.of(1, 255, 256, 257, 32768, 65535), Uint16Array.of(23, 24, 25, 26, 27, 28)],
  observer: 'Observer',
  cameraId: 15,
  instrument: 'Camera',
  telescope: 'Scope',
  startLocal: epoch,
  startUtc: epoch,
  timestamps: [epoch, epoch + 1234567n],
}

describe('astronomical SER', () => {
  it('distinguishes legacy and published endian flags and keeps 100 ns timestamps', async () => {
    for (const endianConvention of ['spec', 'legacy'] as const) {
      for (const byteOrder of ['little', 'big'] as const) {
        const bytes = await encodeSer({ ...sequence, endianConvention, byteOrder })
        expect(bytes.length).toBe(178 + 24 + 16)
        expect(bytes[22]).toBe(Number((byteOrder === 'little') === (endianConvention === 'spec')))
        expect(bytes[178]).toBe(byteOrder === 'little' ? 1 : 0)
        const video = await openSer(bytes, { endianConvention })
        expect(video).toMatchObject({
          layout: 'RGGB',
          observer: 'Observer',
          cameraId: 15,
          instrument: 'Camera',
          telescope: 'Scope',
          startUtc: epoch,
          byteOrder,
          channels: 1,
        })
        expect((await video.readFrame(0)).data).toEqual(
          Uint16Array.of(1, 255, 256, 257, 32768, 65535),
        )
        expect((await video.readFrame(1)).timestampUtc).toBe(epoch + 1234567n)
        const other = await openSer(bytes, {
          endianConvention: endianConvention === 'spec' ? 'legacy' : 'spec',
        })
        expect((await other.readFrame(0)).data[0]).toBe(256)
      }
    }
    expect(formatSerTimestamp(epoch + 1234567n)).toBe('1970-01-01T00:00:00.1234567Z')
    expect(formatSerTimestamp(epoch - 1n)).toBe('1969-12-31T23:59:59.9999999Z')
    expect(() => formatSerTimestamp(0n)).toThrow()
  })

  it('reads only the header, requested rows and timestamp, even on a reusable source', async () => {
    const bytes = await encodeSer(sequence)
    const requests: number[][] = []
    const buffer = new Uint8Array(bytes.length)
    const video = await openSer({
      size: bytes.length,
      async read(offset, length) {
        requests.push([offset, length])
        buffer.set(bytes.subarray(offset, offset + length))
        return buffer.subarray(0, length)
      },
    })
    expect(requests).toEqual([[0, 178]])
    const selected = await video.readFrame(1, { region: { x: 1, y: 0, width: 1, height: 2 } })
    expect(requests).toEqual([
      [0, 178],
      [192, 2],
      [198, 2],
      [210, 8],
    ])
    expect(selected.data).toEqual(Uint16Array.of(24, 27))
    expect(selected.timestampUtc).toBe(epoch + 1234567n)
    for await (const frame of video.frames({ start: 0, count: 2, timestamp: false })) {
      expect(frame.timestampUtc).toBeUndefined()
      break
    }
    expect(requests).toHaveLength(5)
    expect(selected.data).toEqual(Uint16Array.of(24, 27))
  })

  it('round trips mono, raw Bayer and interleaved color without reordering channels', async () => {
    for (const layout of ['MONO', 'GRBG', 'GBRG', 'BGGR', 'RGB', 'BGR'] as const) {
      const channels = layout === 'RGB' || layout === 'BGR' ? 3 : 1
      const data = Uint8Array.from({ length: 12 * channels }, (_, i) => i)
      const bytes = await encodeSer({
        layout,
        width: 4,
        height: 3,
        pixelDepth: 8,
        frameCount: 1,
        frames: [data],
      })
      const video = await openSer(new Blob([bytes]))
      expect(video).toMatchObject({ layout, channels, hasTimestamps: false })
      expect((await video.readFrame(0)).data).toEqual(data)
      if (channels === 3) {
        expect(() => serFrameSource(video, 0)).toThrow(/channel/)
        const source = serFrameSource(video, 0, 1)
        expect((await source.read({ x: 1, y: 1, width: 2, height: 1 })).data).toEqual(
          Uint8Array.of(16, 19),
        )
      }
    }
  })

  it('streams a single-use iterator, enforces length, and aborts on cancellation', async () => {
    const sink = new Uint8ArraySink()
    const frames = async function* () {
      yield* sequence.frames
    }
    await writeSer({ ...sequence, frames: frames() }, sink)
    expect(sink.toUint8Array()).toEqual(await encodeSer(sequence))
    const controller = new AbortController()
    let aborted = false
    await expect(
      writeSer(
        { ...sequence, signal: controller.signal },
        {
          async write() {
            controller.abort()
          },
          async close() {
            throw Error('Unexpected close')
          },
          async abort() {
            aborted = true
          },
        },
      ),
    ).rejects.toThrow()
    expect(aborted).toBe(true)
    await expect(encodeSer({ ...sequence, frames: [] })).rejects.toThrow(/few/)
    await expect(encodeSer({ ...sequence, frames: [new Uint8Array(12)] })).rejects.toThrow(/type/)
    await expect(encodeSer({ ...sequence, timestamps: [] })).rejects.toThrow(/timestamps/)
    await expect(encodeSer({ ...sequence, observer: 'é' })).rejects.toThrow(/ASCII/)
    await expect(encodeSer({ ...sequence, maxOutputBytes: 217 })).rejects.toThrow(/maxOutputBytes/)
  })

  it('aborts the sink if a frame iterator cancels while finishing', async () => {
    const controller = new AbortController()
    const frames = async function* () {
      yield* sequence.frames
      controller.abort()
    }
    const sink = new Uint8ArraySink()
    const { width, height, frameCount, pixelDepth, layout } = sequence
    await expect(
      writeSer(
        {
          width,
          height,
          frameCount,
          pixelDepth,
          layout,
          frames: frames(),
          signal: controller.signal,
        },
        sink,
      ),
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(sink.toUint8Array()).toHaveLength(0)
  })

  it('cancels a blocked SER header write and releases the stream', async () => {
    const web = new AbortController()
    const stream = new WritableStream<Uint8Array>({
      write() {
        web.abort()
        return new Promise<void>(() => {})
      },
    })
    await expect(
      writeSer({ ...sequence, signal: web.signal }, webSink(stream)),
    ).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(stream.locked).toBe(false)

    const node = new AbortController()
    const writable = new Writable({
      write() {
        node.abort()
      },
    })
    await expect(
      writeSer({ ...sequence, signal: node.signal }, nodeSink(writable)),
    ).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(writable.destroyed).toBe(true)
  })

  it('ranks sharpness, estimates integer translations and masks uncovered edges', async () => {
    const frame = (x: number, peak: number) =>
      Uint8Array.from({ length: 20 * 20 }, (_, i) => (i === 200 + x ? peak : 0))
    const data = await encodeSer({
      width: 20,
      height: 20,
      frameCount: 4,
      layout: 'MONO',
      pixelDepth: 8,
      frames: [frame(10, 10), frame(10, 200), frame(12, 150), frame(10, 10)],
    })
    const video = await openSer(data)
    const ranking = await rankSerFrames(video)
    expect(ranking.map((s) => s.index)).toEqual([1, 2, 0, 3])
    const stack = await stackSerFrames(video, [1, 2], { maxShift: 3, tileSize: 5 })
    expect(stack.shifts).toEqual([
      { index: 1, dx: 0, dy: 0 },
      { index: 2, dx: 2, dy: 0 },
    ])
    expect(stack.data[210]).toBe(175)
    expect(stack.coverage[210]).toBe(2)
    expect(stack.coverage[219]).toBe(1)
    expect(stack.invalid[219]).toBe(1)
    await expect(stackSerFrames(video, [0, 0])).rejects.toThrow(/distinct/)
    await expect(stackSerFrames(video, [1], { maxShift: 20 })).rejects.toThrow(/maxShift/)
    await expect(rankSerFrames(video, { signal: AbortSignal.abort() })).rejects.toThrow()
    data[18] = 8
    const bayer = await openSer(data)
    await expect(stackSerFrames(bayer, [0, 1], { maxShift: 1 })).rejects.toThrow(/Bayer/)
  })

  it('rejects invalid signatures, layout, trailer, frame count and resource limits', async () => {
    const data = await encodeSer(sequence)
    for (const [index, value] of [
      [0, 0],
      [18, 16],
      [22, 2],
      [26, 0],
      [34, 17],
      [38, 0],
      [177, 255],
    ] as const) {
      const broken = data.slice()
      broken[index] = value
      await expect(openSer(broken)).rejects.toThrow()
    }
    await expect(openSer(data.subarray(0, 177))).rejects.toThrow()
    await expect(openSer(data.subarray(0, 201))).rejects.toThrow(/incomplete/)
    await expect(openSer(data.subarray(0, 217))).rejects.toThrow(/trailer/)
    await expect(openSer(data, { maxFrames: 1 })).rejects.toThrow(/maxFrames/)
    await expect(openSer(data, { maxDecodedBytes: 11 })).rejects.toThrow(/maxDecodedBytes/)
    await expect(openSer(data, { maxInputBytes: 217 })).rejects.toThrow(/maxInputBytes/)
    const video = await openSer(data)
    await expect(video.readFrame(2)).rejects.toThrow(/index/)
    await expect(
      video.readFrame(0, { region: { x: 2, y: 0, width: 2, height: 1 } }),
    ).rejects.toThrow()
    await expect(video.readFrame(0, { signal: AbortSignal.abort() })).rejects.toThrow()
  })
})

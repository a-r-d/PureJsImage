import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, truncatedInput, unsupportedOperation } from '../../errors.ts'
import {
  type ImageLimitOptions,
  resolveLimits,
  validateAnimationPixels,
  validateImageDimensions,
  validateInputSize,
} from '../../limits.ts'
import { type ImageSink, sinkSignal } from '../../sink.ts'
import { BlobSource, type ImageSource, MemorySource, readExactly } from '../../source.ts'
import { type AstroRegion, validateAstroRegion } from './frame.ts'

export * from './ser-stack.ts'

const headerBytes = 178
const signature = 'LUCAM-RECORDER'
const layouts = { MONO: 0, RGGB: 8, GRBG: 9, GBRG: 10, BGGR: 11, RGB: 100, BGR: 101 }
export type SerLayout = keyof typeof layouts
export type SerSamples = Uint8Array | Uint16Array
export type SerEndianConvention = 'legacy' | 'spec'

export interface SerInfo {
  readonly width: number
  readonly height: number
  readonly frameCount: number
  readonly layout: SerLayout
  readonly channels: 1 | 3
  readonly pixelDepth: number
  readonly frameBytes: number
  readonly cameraId: number
  readonly observer: string
  readonly instrument: string
  readonly telescope: string
  /** 100 ns ticks since 0001-01-01. Zero means unknown. */
  readonly startLocal: bigint
  readonly startUtc: bigint
  readonly hasTimestamps: boolean
  readonly endianFlag: number
  readonly byteOrder: 'little' | 'big'
}

export interface SerFrame extends AstroRegion {
  readonly index: number
  /** Raw Bayer or mono samples, or interleaved channels in file order. */
  readonly data: SerSamples
  readonly timestampUtc?: bigint
}

export interface SerFrameOptions extends AbortOptions {
  /** Zero-based coordinates from top left. No demosaicing or scaling. */
  readonly region?: AstroRegion
  /** Read the optional trailer entry. Defaults to true. */
  readonly timestamp?: boolean
}

export interface SerFrameRange extends SerFrameOptions {
  readonly start?: number
  readonly count?: number
}

export interface SerVideo extends SerInfo {
  readFrame(index: number, options?: SerFrameOptions): Promise<SerFrame>
  frames(options?: SerFrameRange): AsyncIterable<SerFrame>
}

export interface SerOpenOptions extends ImageLimitOptions, AbortOptions {
  /** Most recorders use 0 for little endian. SER v3 specifies 1 for little endian. */
  readonly endianConvention?: SerEndianConvention
}

const flagForLittle = (convention: SerEndianConvention = 'legacy'): number => {
  if (convention === 'legacy') return 0
  if (convention === 'spec') return 1
  throw invalidInput('Invalid SER endian convention')
}

const layoutFor = (id: number): SerLayout => {
  for (const name of ['MONO', 'RGGB', 'GRBG', 'GBRG', 'BGGR', 'RGB', 'BGR'] as const)
    if (layouts[name] === id) return name
  throw unsupportedOperation(`Unsupported SER color ID ${id}`)
}

const ticks = (value: bigint): bigint => {
  if (typeof value !== 'bigint' || value < 0n || value > 3155378975999999999n)
    throw invalidInput('SER timestamp outside years 1 through 9999')
  return value
}

/** Preserve the four sub-millisecond digits that JavaScript Date would discard. */
export const formatSerTimestamp = (value: bigint): string => {
  if (ticks(value) === 0n) throw invalidInput('SER timestamp is unknown')
  const millis = Number(value / 10000n - 62135596800000n)
  return `${new Date(millis).toISOString().slice(0, -1)}${String(value % 10000n).padStart(4, '0')}Z`
}

const geometry = (
  width: number,
  height: number,
  frameCount: number,
  layout: SerLayout,
  depth: number,
  options: ImageLimitOptions,
) => {
  if (!Object.hasOwn(layouts, layout)) throw unsupportedOperation('Unsupported SER color layout')
  if (!Number.isInteger(depth) || depth < 1 || depth > 16)
    throw unsupportedOperation('SER sample depths must be in 1..16')
  const channels = layout === 'RGB' || layout === 'BGR' ? 3 : 1
  const step = channels * (depth <= 8 ? 1 : 2)
  const limits = resolveLimits(options)
  validateImageDimensions(width, height, frameCount, limits, step)
  validateAnimationPixels(width, height, frameCount, limits)
  const frameBytes = width * height * step
  const trailer = headerBytes + frameBytes * frameCount
  if (
    Math.max(width, height, frameCount) > 0x7fffffff ||
    frameBytes > 0x7fffffff ||
    !Number.isSafeInteger(trailer + frameCount * 8)
  )
    throw limitExceeded('SER exceeds frame or address limits')
  return { channels, step, frameBytes, trailer } as const
}

const metadata = (bytes: Uint8Array, at: number): string => {
  let text = ''
  for (let i = at; i < at + 40; i++) {
    const byte = bytes[i] ?? 0
    if (byte === 0) break
    if (byte < 32 || byte > 126) throw invalidInput('Invalid SER ASCII metadata')
    text += String.fromCharCode(byte)
  }
  return text.trimEnd()
}

/** Open the astronomical video format. This does not probe electron microscopy SER. */
export const openSer = async (
  input: ImageSource | Uint8Array | ArrayBuffer | Blob,
  options: SerOpenOptions = {},
): Promise<SerVideo> => {
  throwIfAborted(options.signal)
  const source =
    input instanceof Uint8Array || input instanceof ArrayBuffer
      ? new MemorySource(input)
      : 'read' in input
        ? input
        : new BlobSource(input)
  validateInputSize(source.size, resolveLimits(options))
  const bytes = await readExactly(source, 0, headerBytes, options)
  throwIfAborted(options.signal)
  if (new TextDecoder().decode(bytes.subarray(0, 14)) !== signature)
    throw invalidInput('Invalid astronomical SER signature')
  const header = new DataView(bytes.buffer, bytes.byteOffset, headerBytes)
  const layout = layoutFor(header.getInt32(18, true))
  const endianFlag = header.getInt32(22, true)
  if (endianFlag !== 0 && endianFlag !== 1) throw invalidInput('Invalid SER endian flag')
  const little = endianFlag === flagForLittle(options.endianConvention)
  const width = header.getInt32(26, true)
  const height = header.getInt32(30, true)
  const pixelDepth = header.getInt32(34, true)
  const frameCount = header.getInt32(38, true)
  const { channels, step, frameBytes, trailer } = geometry(
    width,
    height,
    frameCount,
    layout,
    pixelDepth,
    options,
  )
  if (source.size < trailer) throw truncatedInput('SER frame data is incomplete')
  const hasTimestamps = source.size === trailer + 8 * frameCount
  if (source.size !== trailer && !hasTimestamps) throw invalidInput('Unexpected SER trailer length')
  const readFrame = async (index: number, request: SerFrameOptions = {}): Promise<SerFrame> => {
    const { signal } = request
    throwIfAborted(signal)
    if (!Number.isInteger(index) || index < 0 || index >= frameCount)
      throw invalidInput('SER frame index out of range')
    const region = request.region ?? { x: 0, y: 0, width, height }
    validateAstroRegion(region, width, height)
    const { x, y, width: w, height: h } = region
    const at = headerBytes + index * frameBytes + (y * width + x) * step
    const data =
      pixelDepth <= 8 ? new Uint8Array(w * h * channels) : new Uint16Array(w * h * channels)
    const rows = w === width ? h : 1
    for (let row = 0; row < h; row += rows) {
      throwIfAborted(signal)
      const raw = await readExactly(source, at + row * width * step, w * rows * step, request)
      const start = row * w * channels
      if (data instanceof Uint8Array) data.set(raw, start)
      else {
        const view = new DataView(raw.buffer, raw.byteOffset, raw.length)
        for (let i = 0; i < raw.length / 2; i++) data[start + i] = view.getUint16(2 * i, little)
      }
    }
    throwIfAborted(signal)
    const result = { index, x, y, width: w, height: h, data }
    if (!hasTimestamps || request.timestamp === false) return result
    const stamp = await readExactly(source, trailer + index * 8, 8, request)
    throwIfAborted(signal)
    return {
      ...result,
      timestampUtc: ticks(new DataView(stamp.buffer, stamp.byteOffset, 8).getBigUint64(0, true)),
    }
  }
  return Object.freeze({
    width,
    height,
    layout,
    channels,
    pixelDepth,
    frameCount,
    frameBytes,
    endianFlag,
    byteOrder: little ? 'little' : 'big',
    cameraId: header.getInt32(14, true),
    observer: metadata(bytes, 42),
    instrument: metadata(bytes, 82),
    telescope: metadata(bytes, 122),
    startLocal: ticks(header.getBigUint64(162, true)),
    startUtc: ticks(header.getBigUint64(170, true)),
    hasTimestamps,
    readFrame,
    async *frames(request: SerFrameRange = {}) {
      const start = request.start ?? 0
      const count = request.count ?? frameCount - start
      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(count) ||
        start < 0 ||
        count < 1 ||
        start > frameCount - count
      )
        throw invalidInput('SER frame range is invalid')
      for (let i = start; i < start + count; i++) yield await readFrame(i, request)
    },
  })
}

export interface SerWriteOptions extends Omit<ImageLimitOptions, 'maxInputBytes'>, AbortOptions {
  readonly width: number
  readonly height: number
  readonly layout: SerLayout
  readonly pixelDepth: 8 | 16
  readonly byteOrder?: 'little' | 'big'
  readonly endianConvention?: SerEndianConvention
  readonly frameCount: number
  readonly frames: Iterable<SerSamples> | AsyncIterable<SerSamples>
  readonly observer?: string
  readonly instrument?: string
  readonly telescope?: string
  readonly cameraId?: number
  readonly startLocal?: bigint
  readonly startUtc?: bigint
  /** One UTC timestamp per frame. Requires a positive local start time. */
  readonly timestamps?: readonly bigint[]
  /** Maximum entire file length, default 128 MiB. */
  readonly maxOutputBytes?: number
}

const writePlan = (options: SerWriteOptions) => {
  throwIfAborted(options.signal)
  const { width, height, layout, pixelDepth, frameCount, timestamps } = options
  if (pixelDepth !== 8 && pixelDepth !== 16)
    throw unsupportedOperation('SER writing requires 8 or 16 bits')
  const { frameBytes, trailer } = geometry(width, height, frameCount, layout, pixelDepth, options)
  const size = trailer + (timestamps ? frameCount * 8 : 0)
  const limit = options.maxOutputBytes ?? 128 * 1024 * 1024
  if (!Number.isSafeInteger(limit) || limit < 1) throw invalidInput('Invalid SER maxOutputBytes')
  if (size > limit) throw limitExceeded('SER exceeds maxOutputBytes')
  const little = (options.byteOrder ?? 'little') === 'little'
  if (!little && options.byteOrder !== 'big') throw invalidInput('Unknown SER byte order')
  const cameraId = options.cameraId ?? 0
  if (!Number.isInteger(cameraId) || cameraId < -2147483648 || cameraId > 2147483647)
    throw invalidInput('Invalid SER camera ID')
  const bytes = new Uint8Array(headerBytes)
  const header = new DataView(bytes.buffer)
  bytes.set(new TextEncoder().encode(signature))
  const flag = flagForLittle(options.endianConvention)
  for (const [i, value] of [
    cameraId,
    layouts[layout],
    little ? flag : 1 - flag,
    width,
    height,
    pixelDepth,
    frameCount,
  ].entries())
    header.setInt32(14 + i * 4, value, true)
  for (const [i, text] of [options.observer, options.instrument, options.telescope].entries()) {
    if (text === undefined) continue
    if (typeof text !== 'string' || !/^[ -~]{0,40}$/u.test(text))
      throw invalidInput('SER text fields require up to 40 printable ASCII characters')
    bytes.set(new TextEncoder().encode(text), 42 + i * 40)
  }
  header.setBigUint64(162, ticks(options.startLocal ?? 0n), true)
  header.setBigUint64(170, ticks(options.startUtc ?? 0n), true)
  if (timestamps) {
    if (!Array.isArray(timestamps) || !options.startLocal || timestamps.length !== frameCount)
      throw invalidInput('SER timestamps require a local start and one entry per frame')
    for (const timestamp of timestamps) ticks(timestamp)
  }
  return { size, bytes, little, frameBytes }
}

async function* chunks(options: SerWriteOptions, plan: ReturnType<typeof writePlan>) {
  const { frameCount, pixelDepth, timestamps, signal } = options
  yield plan.bytes
  let index = 0
  for await (const data of options.frames) {
    throwIfAborted(signal)
    if (++index > frameCount) throw invalidInput('Too many SER frames')
    if (
      (pixelDepth === 8 ? !(data instanceof Uint8Array) : !(data instanceof Uint16Array)) ||
      data.byteLength !== plan.frameBytes
    )
      throw invalidInput('SER frame type or length mismatch')
    if (data instanceof Uint8Array) yield Uint8Array.from(data)
    else {
      const bytes = new Uint8Array(plan.frameBytes)
      const view = new DataView(bytes.buffer)
      for (let i = 0; i < data.length; i++) view.setUint16(i * 2, data[i] ?? 0, plan.little)
      yield bytes
    }
  }
  if (index !== frameCount) throw invalidInput('Too few SER frames')
  if (timestamps) {
    for (let at = 0; at < frameCount; at += 4096) {
      throwIfAborted(signal)
      const count = Math.min(4096, frameCount - at)
      const bytes = new Uint8Array(count * 8)
      const view = new DataView(bytes.buffer)
      for (let i = 0; i < count; i++)
        view.setBigUint64(i * 8, ticks(timestamps[at + i] ?? 0n), true)
      yield bytes
    }
  }
}

/** Emit one frame at a time to an explicit sink. The frame count must be known. */
export const writeSer = async (options: SerWriteOptions, sink: ImageSink): Promise<void> => {
  const plan = writePlan(options)
  try {
    if (options.signal) sink[sinkSignal]?.(options.signal)
    for await (const bytes of chunks(options, plan)) {
      await sink.write(bytes)
      throwIfAborted(options.signal)
    }
    throwIfAborted(options.signal)
    await sink.close()
  } catch (error) {
    try {
      await sink.abort(error)
    } catch {
      /* Preserve the original failure. */
    }
    throw error
  }
}

/** Collect a complete astronomical SER file in memory. */
export const encodeSer = async (options: SerWriteOptions): Promise<Uint8Array<ArrayBuffer>> => {
  const plan = writePlan(options)
  if (plan.size > 0x7fffffff) throw limitExceeded('Use writeSer for output larger than 2 GiB')
  const bytes = new Uint8Array(plan.size)
  let offset = 0
  for await (const chunk of chunks(options, plan)) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  throwIfAborted(options.signal)
  return bytes
}

import { throwIfAborted } from '../abort.ts'
import type { AnimationEncodeRequest, ImageAnimationEncoder } from '../codec.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'
import { defaultImageLimits, validateAnimationPixels, validateImageDimensions } from '../limits.ts'
import type { ImageSink } from '../sink.ts'
import { AvifInterEncoder } from './av1-encode-inter.ts'
import {
  ascii,
  avifColorProperty,
  avifConfiguration,
  avifMetadata,
  box,
  bytes32,
  concatenate,
  createAvifFrameEncoder,
  type EncodedAvifFrame,
  fullBox,
  resolveAvifEncodeOptions,
} from './avif-encode.ts'
import { animationPlayCount } from './rgba-frame.ts'

const maximum32 = 0xffff_ffff
const fileType = box('ftyp', ascii('avis'), bytes32(0), ascii('avisavifmsf1iso8mif1miaf'))
const alphaType = ascii('urn:mpeg:mpegB:cicp:systems:auxiliary:alpha\0')
const dataReference = box(
  'dinf',
  fullBox('dref', concatenate([bytes32(1), fullBox('url ', new Uint8Array(0), 0, 1)])),
)

interface Sample {
  readonly offset: number
  readonly size: number
  readonly alphaOffset: number
  readonly alphaSize: number
  readonly durationMs: number
}

interface TrackDescriptions {
  readonly color: Uint8Array
  readonly alpha: Uint8Array | undefined
}

const gcd = (a: number, b: number): number => {
  while (b) [a, b] = [b, a % b]
  return a
}

// Recover the smallest timebase for a rational source delay (for example
// 1000 / 3 ms) from successive continued-fraction convergents.
const timescaleFor = (ms: number): number => {
  if (Number.isInteger(ms)) return 1000 / gcd(ms, 1000)
  const seconds = ms / 1000
  let value = seconds
  let previous = 1
  let scale = 0
  while (true) {
    const whole = Math.floor(value)
    const next = whole * scale + previous
    if (!Number.isSafeInteger(next) || next > maximum32) {
      throw unsupportedOperation('AVIF frame delay needs a timescale larger than 32 bits')
    }
    const ticks = seconds * next
    if (Math.abs(ticks - Math.round(ticks)) <= 4 * Number.EPSILON * ticks) return next
    previous = scale
    scale = next
    value = 1 / (value - whole)
  }
}

const sampleTiming = (samples: readonly Sample[], plays: number) => {
  let scale = 1
  for (const sample of samples) {
    const required = timescaleFor(sample.durationMs)
    scale = (scale / gcd(scale, required)) * required
    if (scale > maximum32) throw limitExceeded('AVIF animation timescale exceeds 32 bits')
  }
  const times = new Uint8Array(4 + samples.length * 8)
  const view = new DataView(times.buffer)
  let duration = 0
  let runs = 0
  let last = 0
  for (const sample of samples) {
    const ticks = Math.round((sample.durationMs * scale) / 1000)
    duration += ticks
    if (!ticks || duration > maximum32) throw limitExceeded('AVIF media duration exceeds 32 bits')
    if (last !== ticks) {
      runs++
      view.setUint32(runs * 8, ticks)
      last = ticks
    }
    const countAt = runs * 8 - 4
    view.setUint32(countAt, view.getUint32(countAt) + 1)
  }
  view.setUint32(0, runs)
  const movieDuration = plays ? BigInt(duration) * BigInt(plays) : 0xffff_ffff_ffff_ffffn
  const stts = fullBox('stts', times.subarray(0, 4 + runs * 8))
  return { scale, duration, movieDuration, stts }
}

const identity = (view: DataView, at: number): void => {
  view.setUint32(at, 0x10000)
  view.setUint32(at + 16, 0x10000)
  view.setUint32(at + 32, 0x4000_0000)
}

const descriptions = (
  request: AnimationEncodeRequest,
  frame: EncodedAvifFrame,
): TrackDescriptions => {
  const visual = new Uint8Array(78)
  const fields = new DataView(visual.buffer)
  fields.setUint16(6, 1) // self-contained data reference
  fields.setUint16(24, request.width)
  fields.setUint16(26, request.height)
  fields.setUint32(28, 72 << 16)
  fields.setUint32(32, 72 << 16)
  fields.setUint16(40, 1)
  fields.setUint16(74, 24)
  fields.setUint16(76, 0xffff)
  const { color, alpha, colorConfiguration: config, monochrome } = frame
  return {
    color: box(
      'av01',
      visual,
      avifConfiguration(config, color.level, monochrome),
      avifColorProperty(config, request.metadata),
    ),
    alpha: alpha
      ? box(
          'av01',
          visual,
          avifConfiguration(config, alpha.level, true),
          fullBox('auxi', alphaType),
        )
      : undefined,
  }
}

const movie = (
  request: AnimationEncodeRequest,
  samples: readonly Sample[],
  entries: TrackDescriptions,
  plays: number,
  interval: number,
): Uint8Array => {
  const { scale, duration, movieDuration, stts } = sampleTiming(samples, plays)
  // Version 1 uses 64-bit duration fields. Media time covers one play,
  // movie and track time include every repetition of the edit list.
  const header = new Uint8Array(108)
  const mvhd = new DataView(header.buffer)
  mvhd.setUint32(16, scale)
  mvhd.setBigUint64(20, movieDuration)
  mvhd.setUint32(28, 0x10000)
  mvhd.setUint16(32, 0x100)
  identity(mvhd, 44)
  mvhd.setUint32(104, entries.alpha ? 3 : 2)
  const mdhd = fullBox(
    'mdhd',
    concatenate([new Uint8Array(8), bytes32(scale), bytes32(duration), bytes32(0x55c40000)]),
  )
  const edits =
    plays === 1
      ? []
      : [
          box(
            'edts',
            fullBox(
              'elst',
              concatenate([bytes32(1), bytes32(duration), bytes32(0), bytes32(0x10000)]),
              0,
              1,
            ),
          ),
        ]
  // One sample per chunk. Omit stss when every sample is independent.
  const sync: Uint8Array[] = []
  if (interval > 1 && samples.length > 1) {
    const count = Math.ceil(samples.length / interval)
    const entries = new Uint8Array((count + 1) * 4)
    const view = new DataView(entries.buffer)
    view.setUint32(0, count)
    for (let i = 0; i < count; i++) view.setUint32(4 * (i + 1), 1 + i * interval)
    sync.push(fullBox('stss', entries))
  }
  const track = (entry: Uint8Array, alpha: boolean) => {
    const trackHeader = new Uint8Array(92)
    const tkhd = new DataView(trackHeader.buffer)
    tkhd.setUint32(16, alpha ? 2 : 1)
    tkhd.setBigUint64(24, movieDuration)
    identity(tkhd, 48)
    tkhd.setUint32(84, request.width * 65536)
    tkhd.setUint32(88, request.height * 65536)
    const handler = fullBox(
      'hdlr',
      concatenate([
        bytes32(0),
        ascii(alpha ? 'auxv' : 'pict'),
        new Uint8Array(12),
        ascii('PureJsImage\0'),
      ]),
    )
    const offsets = new Uint8Array(4 + 4 * samples.length)
    const sizes = new Uint8Array(8 + 4 * samples.length)
    const stco = new DataView(offsets.buffer)
    const stsz = new DataView(sizes.buffer)
    stco.setUint32(0, samples.length)
    stsz.setUint32(4, samples.length)
    for (const [index, sample] of samples.entries()) {
      stco.setUint32(4 + index * 4, alpha ? sample.alphaOffset : sample.offset)
      stsz.setUint32(8 + index * 4, alpha ? sample.alphaSize : sample.size)
    }
    const table = box(
      'stbl',
      fullBox('stsd', concatenate([bytes32(1), entry])),
      stts,
      ...sync,
      fullBox('stsc', concatenate([bytes32(1), bytes32(1), bytes32(1), bytes32(1)])),
      fullBox('stsz', sizes),
      fullBox('stco', offsets),
    )
    const media = box(
      'mdia',
      mdhd,
      handler,
      box('minf', fullBox('vmhd', new Uint8Array(8), 0, 1), dataReference, table),
    )
    const references = alpha ? [box('tref', box('auxl', bytes32(1)))] : []
    return box('trak', fullBox('tkhd', trackHeader, 1, 3), ...edits, ...references, media)
  }
  return box(
    'moov',
    fullBox('mvhd', header, 1),
    track(entries.color, false),
    ...(entries.alpha ? [track(entries.alpha, true)] : []),
  )
}

export const createAvifAnimationEncoder = async (
  sink: ImageSink,
  request: AnimationEncodeRequest,
): Promise<ImageAnimationEncoder> => {
  const { width, height, frameCount, signal, options, metadata } = request
  const limits = request.limits ?? defaultImageLimits
  const validateCount = (count: number) => {
    validateImageDimensions(width, height, count, limits)
    validateAnimationPixels(width, height, count, limits)
    // One mdat per sample plus ftyp, meta and moov within the reader's box limit.
    if (count > 99_997) throw limitExceeded('Too many AVIF animation samples')
  }
  validateCount(frameCount ?? 1)
  if (width > 65535 || height > 65535) throw limitExceeded('AVIF track dimensions exceed 16 bits')
  const loop =
    options && typeof options === 'object' && 'loop' in options ? options.loop : undefined
  if (
    loop !== undefined &&
    (typeof loop !== 'number' || !Number.isInteger(loop) || loop < 0 || loop > 65535)
  ) {
    throw invalidInput('AVIF loop must be an integer from 0 to 65535')
  }
  const interval =
    options &&
    typeof options === 'object' &&
    'keyFrameInterval' in options &&
    options.keyFrameInterval !== undefined
      ? options.keyFrameInterval
      : 1
  if (
    typeof interval !== 'number' ||
    !Number.isInteger(interval) ||
    interval < 1 ||
    interval > 65535
  )
    throw invalidInput('AVIF keyFrameInterval must be an integer from 1 to 65535')
  let prediction: AvifInterEncoder | undefined
  if (interval > 1) {
    const settings = resolveAvifEncodeOptions(options)
    if (!settings.lossless)
      throw unsupportedOperation('AVIF inter prediction requires lossless color')
    const alpha =
      (request.pixelFormat === 'rgba8' || request.pixelFormat === 'rgba16') &&
      settings.background === undefined
    prediction = new AvifInterEncoder(
      width,
      height,
      settings.bitDepth ?? 8,
      settings.lossless === 'rgb',
      alpha,
      limits.maxDecodedBytes,
    )
  }
  const plays = loop ?? animationPlayCount(request)
  if (plays > maximum32) throw limitExceeded('AVIF animation play count exceeds 32 bits')
  throwIfAborted(signal)
  const samples: Sample[] = []
  let entries: TrackDescriptions | undefined
  let position = 0
  let active = false
  let finished = false
  const write = async (data: Uint8Array) => {
    throwIfAborted(signal)
    await sink.write(data)
    position += data.length
  }

  // Write each sample as soon as its AV1 encoder finishes. The preview item
  // points at the first sample, and only sample tables survive until moov.
  const append = async (frame: EncodedAvifFrame, durationMs: number) => {
    const { color, alpha } = frame
    const first = !entries
    if (!entries) {
      entries = descriptions(request, frame)
      const meta = (offset: number) =>
        avifMetadata(
          width,
          height,
          offset,
          color,
          alpha,
          frame.monochrome,
          metadata,
          frame.colorConfiguration,
        )
      await write(fileType)
      await write(meta(position + meta(0).length + 8))
    } else if (Boolean(entries.alpha) !== Boolean(alpha))
      throw invalidInput('Inconsistent AVIF alpha tracks')
    const exif = first ? metadata?.exif : undefined
    const xmp = first ? metadata?.xmp : undefined
    const alphaOffset = position + 8 + color.bytes.length + (exif ? 4 + exif.length : 0)
    const end = alphaOffset + (alpha?.bytes.length ?? 0) + (xmp?.length ?? 0)
    if (end > maximum32) throw limitExceeded('AVIF animation data exceeds 32-bit chunk offsets')
    samples.push({
      offset: position + 8,
      size: color.bytes.length,
      alphaOffset,
      alphaSize: alpha?.bytes.length ?? 0,
      durationMs,
    })
    await write(concatenate([bytes32(end - position), ascii('mdat')]))
    await write(color.bytes)
    if (exif) {
      await write(bytes32(0))
      await write(exif)
    }
    if (alpha) await write(alpha.bytes)
    if (xmp) await write(xmp)
  }

  return {
    async frame({ durationMs }) {
      throwIfAborted(signal)
      if (finished || active || (frameCount !== undefined && samples.length >= frameCount))
        throw invalidInput('Unexpected AVIF animation frame')
      if (!Number.isFinite(durationMs) || durationMs < 0 || durationMs > maximum32 * 1000)
        throw invalidInput('Invalid AVIF frame duration')
      if (frameCount === undefined) validateCount(samples.length + 1)
      active = true
      const encoder = await createAvifFrameEncoder(
        request,
        'animation',
        prediction?.frame(samples.length % interval),
      )
      let closed = false
      return {
        async write(block) {
          if (closed || finished) throw invalidInput('AVIF frame is closed')
          await encoder.write(block)
        },
        async finish() {
          if (closed || finished) throw invalidInput('AVIF frame is closed')
          closed = true
          await append(await encoder.finishFrame(), durationMs || 1)
          active = false
        },
        async abort() {
          finished = true
          prediction = undefined
          await encoder.abort()
        },
      }
    },
    async finish() {
      throwIfAborted(signal)
      if (
        finished ||
        active ||
        !entries ||
        (frameCount !== undefined && samples.length !== frameCount)
      )
        throw invalidInput('Incomplete AVIF animation')
      finished = true
      prediction = undefined
      await write(movie(request, samples, entries, plays, interval))
    },
    async abort() {
      finished = true
      prediction = undefined
    },
  }
}

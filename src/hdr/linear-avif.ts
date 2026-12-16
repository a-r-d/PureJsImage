import { throwIfAborted } from '../abort.ts'
import type { ImageEncoder } from '../codec.ts'
import {
  createAvifEncoderWithColorConfiguration,
  resolveAvifEncodeOptions,
  validateAvifFrameSize,
} from '../codecs/avif-encode.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'
import { type ImageLimitOptions, resolveLimits, validateImageDimensions } from '../limits.ts'
import { type ImageSink, Uint8ArraySink } from '../sink.ts'
import type { GainMapDimensions } from './model.ts'
import type { GainMapRenderedBlock } from './open.ts'

type Primaries = 'srgb' | 'display-p3' | 'rec2020'

/** Display-linear D65 RGB. One unit represents referenceWhiteNits. Alpha is straight, from 0 to 1. */
export type HdrAvifInput = GainMapDimensions &
  (
    | {
        readonly data: Float32Array
        readonly pixelFormat: 'rgbf32' | 'rgbaf32'
        readonly primaries: Primaries
      }
    | { readonly blocks: AsyncIterable<GainMapRenderedBlock> | Iterable<GainMapRenderedBlock> }
  )

export interface HdrAvifEncodeOptions {
  /** BT.2100 transfer. Defaults to PQ. HLG uses a 1,000 nit reference display with system gamma 1.2. */
  readonly transfer?: 'pq' | 'hlg'
  /** Defaults to 203 cd/m². */
  readonly referenceWhiteNits?: number
  /** Defaults to 10. */
  readonly bitDepth?: 10 | 12
  /** Defaults to full-resolution chroma. */
  readonly chromaSubsampling?: '420' | '444'
  readonly quality?: number
  readonly effort?: 1 | 2
  /** Optional mastering measurements, in cd/m². */
  readonly contentLightLevel?: { readonly maxCLL: number; readonly maxFALL: number }
  readonly maxOutputBytes?: number
  readonly imageLimits?: ImageLimitOptions
  readonly signal?: AbortSignal
}

const lightLevels = (value: HdrAvifEncodeOptions['contentLightLevel']) => {
  if (value === undefined) return undefined
  if (
    !value ||
    !Number.isInteger(value.maxCLL) ||
    !Number.isInteger(value.maxFALL) ||
    value.maxFALL < 1 ||
    value.maxCLL < value.maxFALL ||
    value.maxCLL > 10000
  )
    throw invalidInput(
      'HDR AVIF requires integer light levels with 1 <= maxFALL <= maxCLL <= 10000',
    )
  const { maxCLL, maxFALL } = value
  return Uint8Array.of(maxCLL >>> 8, maxCLL, maxFALL >>> 8, maxFALL)
}

// Linear D65 primary conversion through XYZ, with no white-point adaptation.
const to2020 = {
  srgb: [
    0.627403896, 0.329283038, 0.043313066, 0.069097289, 0.919540395, 0.011362316, 0.016391439,
    0.088013308, 0.895595253,
  ],
  'display-p3': [
    0.753833035, 0.198597369, 0.047569596, 0.045743849, 0.94177722, 0.012478931, -0.00121034,
    0.017601717, 0.983608623,
  ],
  rec2020: [1, 0, 0, 0, 1, 0, 0, 0, 1],
} as const

// ST 2084 inverse EOTF. Input is normalized to 10,000 cd/m².
const pq = (value: number) => {
  const t = Math.min(1, value) ** (2610 / 16384)
  return Math.round(
    65535 * ((3424 / 4096 + (2413 / 128) * t) / (1 + (2392 / 128) * t)) ** (2523 / 32),
  )
}

const hlg = (value: number) =>
  Math.min(
    65535,
    Math.round(
      65535 *
        (value <= 1 / 12
          ? Math.sqrt(3 * value)
          : 0.17883277 * Math.log(12 * value - 0.28466892) + 0.55991073),
    ),
  )

function convertRow(
  data: Float32Array,
  offset: number,
  width: number,
  channels: 3 | 4,
  primaries: Primaries,
  scale: number,
  useHlg: boolean,
  maximum: number,
  output: DataView,
  target: number,
) {
  const [rr, rg, rb, gr, gg, gb, br, bg, bb] = to2020[primaries]
  for (let x = 0; x < width; x++, offset += channels, target += channels * 2) {
    const r = data[offset] ?? NaN,
      g = data[offset + 1] ?? NaN,
      b = data[offset + 2] ?? NaN
    if (!Number.isFinite(r + g + b)) throw invalidInput('HDR AVIF requires finite RGB samples')
    const red = Math.max(0, (rr * r + rg * g + rb * b) * scale)
    const green = Math.max(0, (gr * r + gg * g + gb * b) * scale)
    const blue = Math.max(0, (br * r + bg * g + bb * b) * scale)
    if (useHlg) {
      // Undo the reference display's OOTF using one shared luminance factor.
      const luminance = 0.2627 * red + 0.678 * green + 0.0593 * blue
      const inverse = luminance > 0 ? luminance ** (-1 / 6) : 0
      output.setUint16(target, hlg(red * inverse))
      output.setUint16(target + 2, hlg(green * inverse))
      output.setUint16(target + 4, hlg(blue * inverse))
    } else {
      output.setUint16(target, pq(red))
      output.setUint16(target + 2, pq(green))
      output.setUint16(target + 4, pq(blue))
    }
    if (channels === 4) {
      const a = data[offset + 3] ?? NaN
      if (!(a >= 0 && a <= 1)) throw invalidInput('HDR AVIF alpha must be between 0 and 1')
      output.setUint16(target + 6, Math.round((Math.round(a * maximum) * 65535) / maximum))
    }
  }
}

function* rasterBlocks(
  input: Extract<HdrAvifInput, { data: Float32Array }>,
): Generator<GainMapRenderedBlock> {
  const { data, width, height, primaries, pixelFormat } = input
  const stride = width * (pixelFormat === 'rgbf32' ? 3 : 4)
  if (!(data instanceof Float32Array) || data.length !== stride * height)
    throw invalidInput('HDR AVIF requires one packed Float32Array for the declared raster')
  yield {
    x: 0,
    y: 0,
    width,
    height,
    stride,
    pixelFormat,
    data,
    colorSemantics: {
      family: 'rgb',
      primaries,
      transfer: { kind: 'linear' },
      matrix: 'identity',
      range: 'full',
      alpha: pixelFormat === 'rgbf32' ? 'none' : 'straight',
      provenance: 'container-signaled',
    },
  }
}

export async function writeHdrAvif(
  sink: ImageSink,
  input: HdrAvifInput,
  options: HdrAvifEncodeOptions = {},
): Promise<void> {
  let encoder: ImageEncoder | undefined
  try {
    if (!options || typeof options !== 'object') throw invalidInput('Invalid HDR AVIF options')
    const {
      signal,
      transfer = 'pq',
      referenceWhiteNits = 203,
      bitDepth = 10,
      chromaSubsampling = '444',
      maxOutputBytes = 128 * 1024 * 1024,
    } = options
    throwIfAborted(signal)
    if (transfer !== 'pq' && transfer !== 'hlg')
      throw invalidInput('HDR AVIF transfer must be pq or hlg')
    if (bitDepth !== 10 && bitDepth !== 12)
      throw invalidInput('HDR AVIF bit depth must be 10 or 12')
    const peak = transfer === 'hlg' ? 1000 : 10000
    if (
      !Number.isFinite(referenceWhiteNits) ||
      referenceWhiteNits <= 0 ||
      referenceWhiteNits > peak
    )
      throw invalidInput('HDR AVIF reference white must be positive and at most the display peak')
    if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 1)
      throw invalidInput('Invalid HDR AVIF output byte limit')
    if (!input || typeof input !== 'object') throw invalidInput('HDR AVIF requires an input image')
    const encodeOptions = resolveAvifEncodeOptions({
      lossless: false,
      bitDepth,
      chromaSubsampling,
      quality: options.quality,
      effort: options.effort,
    })
    const { width, height } = input
    const limits = resolveLimits(options.imageLimits)
    validateAvifFrameSize(width, height)
    validateImageDimensions(width, height, 1, limits, 6)
    const cll = lightLevels(options.contentLightLevel)
    let remaining = maxOutputBytes
    const output: ImageSink = {
      async write(chunk) {
        throwIfAborted(signal)
        if (chunk.byteLength > remaining) throw limitExceeded('HDR AVIF exceeds maxOutputBytes')
        remaining -= chunk.byteLength
        await sink.write(chunk)
      },
      close: () => sink.close(),
      abort: (reason) => sink.abort(reason),
    }
    const blocks = 'blocks' in input ? input.blocks : rasterBlocks(input)
    if (
      !blocks ||
      (typeof blocks !== 'object' && typeof blocks !== 'function') ||
      (!(Symbol.iterator in blocks && typeof blocks[Symbol.iterator] === 'function') &&
        !(Symbol.asyncIterator in blocks && typeof blocks[Symbol.asyncIterator] === 'function'))
    )
      throw invalidInput('HDR AVIF requires iterable float rows')
    let y = 0
    let view: DataView | undefined
    let space: Primaries | undefined
    let format: GainMapRenderedBlock['pixelFormat'] | undefined
    for await (const block of blocks) {
      if (
        !block ||
        typeof block !== 'object' ||
        (block.release !== undefined && typeof block.release !== 'function')
      )
        throw invalidInput('Invalid HDR AVIF block')
      try {
        throwIfAborted(signal)
        const { colorSemantics: color, pixelFormat, data, stride } = block
        const channels = pixelFormat === 'rgbf32' ? 3 : 4
        if (
          (pixelFormat !== 'rgbf32' && pixelFormat !== 'rgbaf32') ||
          !color ||
          color.family !== 'rgb' ||
          color.matrix !== 'identity' ||
          color.transfer?.kind !== 'linear' ||
          color.range !== 'full' ||
          color.alpha !== (channels === 3 ? 'none' : 'straight') ||
          (color.primaries !== 'srgb' &&
            color.primaries !== 'display-p3' &&
            color.primaries !== 'rec2020')
        )
          throw unsupportedOperation(
            'HDR AVIF requires linear sRGB, Display P3 or Rec. 2020 with optional straight alpha',
          )
        if (
          block.x !== 0 ||
          block.y !== y ||
          block.width !== width ||
          !Number.isSafeInteger(block.height) ||
          block.height < 1 ||
          block.height > height - y ||
          !Number.isSafeInteger(stride) ||
          stride < width * channels ||
          !(data instanceof Float32Array) ||
          data.length < (block.height - 1) * stride + width * channels
        )
          throw invalidInput('HDR AVIF requires ordered full-width float rows')
        const target = channels === 3 ? 'rgb16' : 'rgba16'
        const rowBytes = width * channels * 2
        if (!encoder) {
          space = color.primaries
          format = pixelFormat
          const scratch = rowBytes * Math.min(16, height)
          if (scratch >= limits.maxDecodedBytes)
            throw limitExceeded('HDR AVIF row buffer exceeds maxDecodedBytes')
          encoder = await createAvifEncoderWithColorConfiguration(
            output,
            {
              width,
              height,
              pixelFormat: target,
              limits: { ...limits, maxDecodedBytes: limits.maxDecodedBytes - scratch },
              options: encodeOptions,
              ...(signal ? { signal } : {}),
            },
            {
              colorPrimaries: 9,
              transferCharacteristics: transfer === 'pq' ? 16 : 18,
              matrixCoefficients: 9,
              fullRange: true,
              ...(cll ? { contentLightLevel: cll } : {}),
            },
          )
          view = new DataView(new ArrayBuffer(scratch))
        }
        if (!view || space !== color.primaries || format !== pixelFormat)
          throw invalidInput('HDR AVIF blocks must have consistent color and format')
        for (let row = 0; row < block.height; row += 16) {
          throwIfAborted(signal)
          const rows = Math.min(16, block.height - row)
          for (let i = 0; i < rows; i++)
            convertRow(
              data,
              (row + i) * stride,
              width,
              channels,
              space,
              referenceWhiteNits / peak,
              transfer === 'hlg',
              (1 << bitDepth) - 1,
              view,
              i * rowBytes,
            )
          await encoder.write({
            x: 0,
            y,
            width,
            height: rows,
            stride: rowBytes,
            format: target,
            data: new Uint8Array(view.buffer, 0, rowBytes * rows),
          })
          y += rows
        }
      } finally {
        block.release?.()
      }
    }
    if (!encoder || y !== height) throw invalidInput('HDR AVIF input has missing rows')
    throwIfAborted(signal)
    await encoder.finish()
    throwIfAborted(signal)
    await sink.close()
  } catch (error) {
    await encoder?.abort?.(error)
    await sink.abort(error)
    throw error
  }
}

export async function encodeHdrAvif(
  input: HdrAvifInput,
  options: HdrAvifEncodeOptions = {},
): Promise<Uint8Array> {
  const sink = new Uint8ArraySink()
  await writeHdrAvif(sink, input, options)
  return sink.toUint8Array()
}

import { throwIfAborted } from '../abort.ts'
import type { PixelColorSemantics } from '../color.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'
import {
  type EncodeIsoGainMapMetadata,
  encodeIsoGainMapMetadata,
  exactIso,
  type IsoGainMapMetadata,
  parseIsoGainMapMetadata,
} from '../hdr/iso.ts'
import { decodeTransfer, gainMapLinearOutputSemantics, gainMultipliers } from '../hdr/math.ts'
import {
  type GainMapMetadata,
  gainMapDimensionsAreCompatible,
  normalizeGainMapMetadata,
} from '../hdr/model.ts'
import { resolveLimits } from '../limits.ts'
import { createResizeTransform } from '../resize.ts'
import {
  createImageSource,
  type ImageInput,
  type ImageSource,
  MemorySource,
  readExactly,
} from '../source.ts'
import { ascii } from './helpers.ts'
import { createJpegXlCodecDecoder } from './jpegxl-codec-decoder.ts'
import {
  type JpegXlBoxSummary,
  jpegXlContainerSignature,
  jpegXlRawSignature,
} from './jpegxl-container.ts'
import { invalidJpegXlInput } from './jpegxl-errors.ts'
import {
  type InspectJpegXlOptions,
  inspectJpegXl,
  type JpegXlInspection,
} from './jpegxl-inspect.ts'
import { resolveJpegXlLimits } from './jpegxl-limits.ts'

export interface JpegXlGainMap {
  /** Caller-owned raw JPEG XL image. Decode separately for the original gain samples. */
  readonly codestream: Uint8Array
  readonly metadata: IsoGainMapMetadata
  readonly width: number
  readonly height: number
}

export interface EmbedJpegXlGainMapOptions extends InspectJpegXlOptions {
  /** Defaults to an SDR base and a linear 0 to 2 stop gain with 1/64 offsets. */
  readonly metadata?: EncodeIsoGainMapMetadata | GainMapMetadata
  /** Maximum complete container size. Defaults to 128 MiB. */
  readonly maxOutputBytes?: number
}

const findGainMap = async (
  source: ImageSource,
  image: JpegXlInspection,
  options: Readonly<InspectJpegXlOptions>,
): Promise<JpegXlBoxSummary | undefined> => {
  let found: JpegXlBoxSummary | undefined
  for (const box of image.boxes) {
    if (box.type === 'brob' && box.payloadBytes >= 4) {
      const offset = box.offset + box.length - box.payloadBytes
      if (ascii(await readExactly(source, offset, 4, options), 0, 4) === 'jhgm')
        throw unsupportedOperation('Brotli-wrapped JPEG XL gain maps are unsupported')
    }
    if (box.type !== 'jhgm') continue
    if (found) throw invalidJpegXlInput('container repeats the jhgm gain map')
    found = box
  }
  return found
}

const validatePair = (base: JpegXlInspection, map: JpegXlInspection): void => {
  if (base.imageKind !== 'static' || map.imageKind !== 'static')
    throw unsupportedOperation('JPEG XL gain maps require still images')
  if (base.orientation !== map.orientation)
    throw unsupportedOperation('JPEG XL gain map orientation must match the base')
  if (!gainMapDimensionsAreCompatible(base, map))
    throw invalidJpegXlInput('gain map and base aspect ratios differ')
  if (map.extraChannels !== 0 || map.level === 10 || map.exponentBits !== 0 || map.bitDepth > 16)
    throw unsupportedOperation('JPEG XL gain maps require a gray or RGB Level 5 codestream')
}

const readBundle = async (
  source: ImageSource,
  base: JpegXlInspection,
  options: Readonly<InspectJpegXlOptions>,
) => {
  const box = await findGainMap(source, base, options)
  if (!box) return
  const limits = resolveJpegXlLimits(options.limits)
  const offset = box.offset + box.length - box.payloadBytes
  // Version, metadata length, metadata, color description length, alternative
  // compressed ICC length, then a raw codestream occupying the rest of the box.
  if (box.payloadBytes < 10) throw invalidJpegXlInput('jhgm box is truncated')
  const prefix = await readExactly(source, offset, 3, options)
  if (prefix[0] !== 0) throw unsupportedOperation('Unsupported JPEG XL jhgm version')
  const size = new DataView(prefix.buffer, prefix.byteOffset, 3).getUint16(1)
  if (size + 10 > box.payloadBytes) throw invalidJpegXlInput('jhgm metadata exceeds the box')
  if (base.resourceEstimates.metadataBytes + size + 8 > limits.maxMetadataBytes)
    throw limitExceeded('JPEG XL gain metadata exceeds maxMetadataBytes')
  const fields = await readExactly(source, offset + 3, size + 5, options)
  const view = new DataView(fields.buffer, fields.byteOffset, fields.byteLength)
  if (view.getUint8(size) !== 0 || view.getUint32(size + 1) !== 0)
    throw unsupportedOperation('JPEG XL gain maps with an alternate color profile are unsupported')
  const metadata = parseIsoGainMapMetadata(fields.subarray(0, size))
  const bytes = box.payloadBytes - size - 8
  if (bytes > limits.maxCodestreamBytes)
    throw limitExceeded('JPEG XL gain map exceeds maxCodestreamBytes')
  const raw = await readExactly(source, offset + 8 + size, bytes, options)
  if (raw[0] !== jpegXlRawSignature[0] || raw[1] !== jpegXlRawSignature[1])
    throw invalidJpegXlInput('jhgm requires a raw JPEG XL codestream')
  const codestream = Uint8Array.from(raw)
  const map = await inspectJpegXl(codestream, options)
  validatePair(base, map)
  return { codestream, metadata, map }
}

/**
 * Read a single version-0 jhgm box with ISO 21496-1 metadata. Returns undefined
 * when absent. Validates headers without decoding either image's pixels.
 * Alternate color profiles, animations and nested containers are unsupported.
 */
export const readJpegXlGainMap = async (
  input: ImageInput,
  options: Readonly<InspectJpegXlOptions> = {},
): Promise<JpegXlGainMap | undefined> => {
  const source = await createImageSource(input, resolveLimits(options.limits), options)
  const base = await inspectJpegXl(source, options)
  const bundle = await readBundle(source, base, options)
  if (!bundle) return
  const { codestream, metadata, map } = bundle
  return { codestream, metadata, width: map.width, height: map.height }
}

const gainMetadata = (
  base: JpegXlInspection,
  map: JpegXlInspection,
  metadata: EmbedJpegXlGainMapOptions['metadata'],
): Uint8Array => {
  if (!metadata) {
    const zero = { numerator: 0, denominator: 1 }
    const one = { numerator: 1, denominator: 1 }
    const two = { numerator: 2, denominator: 1 }
    const offset = { numerator: 1, denominator: 64 }
    return encodeIsoGainMapMetadata({
      baseRendition: 'sdr',
      channelCount: map.colorChannels,
      useBaseColorSpace: true,
      exact: {
        minimum: [zero, zero, zero],
        maximum: [two, two, two],
        gamma: [one, one, one],
        offsetSdr: [offset, offset, offset],
        offsetHdr: [offset, offset, offset],
        capacityMinimum: zero,
        capacityMaximum: two,
      },
    })
  }
  if ('exact' in metadata) return encodeIsoGainMapMetadata(metadata)
  const normalized = normalizeGainMapMetadata(metadata)
  if (
    normalized.orientation !== base.orientation ||
    normalized.baseDimensions.width !== base.width ||
    normalized.baseDimensions.height !== base.height ||
    normalized.gainMapDimensions.width !== map.width ||
    normalized.gainMapDimensions.height !== map.height
  )
    throw invalidInput('Gain-map metadata geometry does not match the JPEG XL images')
  if (normalized.baseColor.primaries !== normalized.alternateColor.primaries)
    throw unsupportedOperation('JPEG XL gain maps cannot preserve alternate primaries')
  return encodeIsoGainMapMetadata({ ...normalized, exact: exactIso(normalized) })
}

// A version-0 file type box declaring JPEG XL as both major and compatible brand.
const fileType = new TextEncoder().encode('\0\0\0\x14ftypjxl \0\0\0\0jxl ')

/**
 * Attach an encoded gray or RGB gain map to an encoded still image without
 * recompressing pixels. Raw and boxed inputs are accepted. Existing base boxes
 * are retained. Only the map's raw codestream is embedded. Rejects existing
 * gain maps, mismatched geometry and alternate profiles. Returns one new buffer.
 */
export const embedJpegXlGainMap = async (
  baseImage: Uint8Array,
  gainMap: Uint8Array,
  options: Readonly<EmbedJpegXlGainMapOptions> = {},
): Promise<Uint8Array> => {
  const maxOutput = options.maxOutputBytes ?? 134_217_728
  if (!Number.isSafeInteger(maxOutput) || maxOutput < 1)
    throw invalidInput('maxOutputBytes must be a positive safe integer')
  const limits = resolveJpegXlLimits(options.limits)
  const base = await inspectJpegXl(baseImage, options)
  const map = await inspectJpegXl(gainMap, options)
  validatePair(base, map)
  if (
    (await findGainMap(new MemorySource(baseImage), base, options)) ||
    (await findGainMap(new MemorySource(gainMap), map, options))
  )
    throw invalidJpegXlInput('cannot attach a second or nested gain map')
  const metadata = gainMetadata(base, map, options.metadata)
  if (base.resourceEstimates.metadataBytes + metadata.length + 8 > limits.maxMetadataBytes)
    throw limitExceeded('JPEG XL gain metadata exceeds maxMetadataBytes')
  const boxLength = 16 + metadata.length + map.codestreamBytes
  const raw = base.kind === 'raw-codestream'
  const prefix = jpegXlContainerSignature.length + fileType.length
  const length = baseImage.length + boxLength + (raw ? prefix + 8 : 0)
  if (length > maxOutput || boxLength > 0xffff_ffff || (raw && baseImage.length > 0xffff_fff7))
    throw limitExceeded('JPEG XL gain-map container exceeds output size limit')
  if ((raw ? 4 : base.boxes.length + 1) > limits.maxBoxes)
    throw limitExceeded('JPEG XL gain-map container exceeds maxBoxes')
  // Insert before image data so even a final zero-length (to EOF) box stays valid.
  const start = raw
    ? prefix
    : base.boxes.find((box) => box.type === 'jxlc' || box.type === 'jxlp')?.offset
  if (start === undefined) throw invalidJpegXlInput('missing base codestream')
  throwIfAborted(options.signal)
  const output = new Uint8Array(length)
  const view = new DataView(output.buffer)
  if (raw) {
    output.set(jpegXlContainerSignature)
    output.set(fileType, jpegXlContainerSignature.length)
  } else output.set(baseImage.subarray(0, start))
  view.setUint32(start, boxLength)
  view.setUint32(start + 4, 0x6a68676d) // jhgm
  view.setUint16(start + 9, metadata.length)
  output.set(metadata, start + 11)
  let position = start + 16 + metadata.length
  for (const segment of map.codestreamSegments) {
    output.set(gainMap.subarray(segment.offset, segment.offset + segment.length), position)
    position += segment.length
  }
  if (raw) {
    view.setUint32(position, baseImage.length + 8)
    view.setUint32(position + 4, 0x6a786c63) // jxlc
    output.set(baseImage, position + 8)
  } else output.set(baseImage.subarray(start), position)
  return output
}

export interface RenderJpegXlGainMapOptions extends InspectJpegXlOptions {
  /** Display peak relative to SDR white. Use 1 for SDR, 4 for two stops. */
  readonly displayBoost: number
}

export interface JpegXlGainMapRender {
  readonly width: number
  readonly height: number
  readonly format: 'rgbf32' | 'rgbaf32'
  readonly data: Float32Array
  readonly colorSemantics: PixelColorSemantics
  readonly metadata: GainMapMetadata
}

const renderMetadata = (
  base: JpegXlInspection,
  map: JpegXlInspection,
  iso: IsoGainMapMetadata,
): GainMapMetadata => {
  if (
    iso.baseRendition !== 'sdr' ||
    !iso.useBaseColorSpace ||
    base.orientation !== 1 ||
    base.bitDepth !== 8 ||
    base.exponentBits !== 0 ||
    (base.encodedColor !== 'srgb' && base.encodedColor !== 'gray') ||
    base.icc.present ||
    base.alpha === 'premultiplied' ||
    base.extraChannels > 1 ||
    base.extraChannelInfo.some((channel) => channel.type !== 0 || channel.bitDepth.bits !== 8) ||
    map.icc.present ||
    map.bitDepth !== 8 ||
    (map.encodedColor !== 'srgb' && map.encodedColor !== 'gray')
  )
    throw unsupportedOperation(
      'JPEG XL gain rendering requires an unrotated sRGB8 SDR base and 8-bit gray or RGB map using the base color space',
    )
  const color = {
    family: 'rgb',
    primaries: 'srgb',
    transfer: { kind: 'srgb' },
    matrix: 'identity',
    range: 'full',
    alpha: base.alpha,
    provenance: 'container-signaled',
  }
  return normalizeGainMapMetadata({
    ...iso,
    // RGB samples may use a single shared set of ISO parameters.
    channelCount: map.colorChannels === 3 ? 3 : iso.channelCount,
    container: 'jpegxl',
    baseDimensions: { width: base.width, height: base.height },
    gainMapDimensions: { width: map.width, height: map.height },
    baseColor: color,
    alternateColor: { ...color, transfer: { kind: 'linear' } },
    gainMapColor: {
      ...color,
      family: map.colorChannels === 1 ? 'gray' : 'rgb',
      primaries: 'unspecified',
      alpha: 'none',
      transfer: { kind: 'linear' },
    },
    representations: ['iso-21496-1'],
    selectedRepresentation: 'iso-21496-1',
    sourceCardinality: iso.channelCount === 1 ? 'scalar' : 'rgb',
    orientation: 1,
    exactIso: iso.exact,
  })
}

/**
 * Render an unrotated sRGB8 SDR base and an 8-bit gray/RGB map to relative
 * linear sRGB. Alpha stays straight. Values above 1 preserve HDR highlights.
 * Resizes gain rows bilinearly. The Float32 output takes 12 or 16 bytes per
 * pixel, charged against maxDecodedBytes before decoding each component.
 */
export const renderJpegXlGainMap = async (
  input: ImageInput,
  options: Readonly<RenderJpegXlGainMapOptions>,
): Promise<JpegXlGainMapRender> => {
  const limits = resolveLimits(options.limits)
  const source = await createImageSource(input, limits, options)
  const base = await inspectJpegXl(source, options)
  const bundle = await readBundle(source, base, options)
  if (!bundle) throw unsupportedOperation('JPEG XL image has no gain map')
  const { map, codestream } = bundle
  const metadata = renderMetadata(base, map, bundle.metadata)
  const multipliers = gainMultipliers(metadata, options.displayBoost)
  const { width, height } = base
  const channels = base.alpha === 'none' ? 3 : 4
  const samples = width * height * channels
  const available = limits.maxDecodedBytes - samples * 4
  if (
    !Number.isSafeInteger(samples) ||
    available <
      Math.max(base.resourceEstimates.nativeSampleBytes, map.resourceEstimates.nativeSampleBytes)
  )
    throw limitExceeded('JPEG XL gain rendering exceeds maxDecodedBytes')
  const decodeLimits = { ...limits, maxDecodedBytes: available }
  const data = new Float32Array(samples)
  const linear = new Float32Array(256)
  for (let i = 0; i < 256; i++) linear[i] = decodeTransfer(i / 255, metadata.baseColor.transfer)
  // Decode the two components sequentially. Keep the base in the destination
  // while the gain decoder and resizer produce the corresponding rows.
  const abort = options.signal ? { signal: options.signal } : {}
  const decoder = await createJpegXlCodecDecoder(source, decodeLimits, abort)
  const gray = decoder.pixelFormat === 'gray8' && channels === 3
  if (!gray && decoder.pixelFormat !== (channels === 3 ? 'rgb8' : 'rgba8'))
    throw unsupportedOperation('Unsupported JPEG XL gain base format')
  for await (const block of decoder.decode(abort)) {
    try {
      throwIfAborted(options.signal)
      for (let y = 0; y < block.height; y++) {
        let dest = ((block.y + y) * width + block.x) * channels
        let src = y * block.stride
        if (gray) {
          for (let x = 0; x < block.width; x++) {
            const value = linear[block.data[src++] ?? 0] ?? 0
            data[dest++] = value
            data[dest++] = value
            data[dest++] = value
          }
          continue
        }
        for (let x = 0; x < block.width; x++) {
          data[dest++] = linear[block.data[src++] ?? 0] ?? 0
          data[dest++] = linear[block.data[src++] ?? 0] ?? 0
          data[dest++] = linear[block.data[src++] ?? 0] ?? 0
          if (channels === 4) data[dest++] = (block.data[src++] ?? 0) / 255
        }
      }
    } finally {
      block.release?.()
    }
  }
  const gain = await createJpegXlCodecDecoder(new MemorySource(codestream), decodeLimits, abort)
  if (gain.pixelFormat !== 'gray8' && gain.pixelFormat !== 'rgb8')
    throw unsupportedOperation('Unsupported JPEG XL gain sample format')
  let rows = gain.decode(abort)
  if (gain.width !== width || gain.height !== height)
    rows = createResizeTransform(gain.width, gain.height, gain.pixelFormat, {
      width,
      height,
      fit: 'fill',
      kernel: 'bilinear',
    }).apply(rows)
  for await (const block of rows) {
    try {
      throwIfAborted(options.signal)
      const step = block.format === 'gray8' ? 1 : 3
      const increment = step === 1 ? 0 : 1
      for (let y = 0; y < block.height; y++) {
        let dest = ((block.y + y) * width + block.x) * channels
        let src = y * block.stride
        for (let x = 0; x < block.width; x++) {
          for (let c = 0; c < 3; c++) {
            const encoded = block.data[src + c * increment] ?? 0
            const boost = multipliers[c * 256 + encoded] ?? 1
            const value =
              ((data[dest + c] ?? 0) + (metadata.offsetSdr[c] ?? 0)) * boost -
              (metadata.offsetHdr[c] ?? 0)
            if (!Number.isFinite(Math.fround(value)))
              throw invalidJpegXlInput('gain map produces non-finite HDR samples')
            data[dest + c] = Math.max(0, value)
          }
          src += step
          dest += channels
        }
      }
    } finally {
      block.release?.()
    }
  }
  return {
    width,
    height,
    format: channels === 3 ? 'rgbf32' : 'rgbaf32',
    data,
    colorSemantics: gainMapLinearOutputSemantics(metadata),
    metadata,
  }
}

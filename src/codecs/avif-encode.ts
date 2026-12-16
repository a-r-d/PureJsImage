import { throwIfAborted, waitForPromise } from '../abort.ts'
import type { EncodeRequest, ImageEncoder, PreservedMetadata } from '../codec.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'
import { validateImageDimensions } from '../limits.ts'
import { iccColorSpace } from '../metadata.ts'
import {
  type AvifEncodeOptions,
  parseBackground,
  validateAvifLossless,
  validBackground,
} from '../pipeline.ts'
import type { PixelBlock, PixelFormat } from '../pixel.ts'
import type { AvifAlphaWorker, ImageRuntime } from '../runtime.ts'
import type { ImageSink } from '../sink.ts'
import { parseAv1SequenceHeader } from './av1.ts'
import { type EncoderCdfs, loadEncoderCdfs, quantizerContext } from './av1-coeff-encode.ts'
import type { Av1EncoderFilters } from './av1-encode-filter.ts'
import { type Av1EncodeBand, Av1LossyTile } from './av1-encode-intra.ts'
import { Av1LosslessTile, type Av1Planes, type SamplePlane } from './av1-encode-lossless.ts'
import { av1EncoderMatrixLevel, chromaQuantizerDelta } from './av1-encode-transform.ts'
import { type Av1FrameHeader, parseAv1Frame } from './av1-frame.ts'
import { parseRgbIccTransform } from './icc.ts'

const maximumTileWidth = 4096
const maximumTileArea = 4096 * 2304
const maximumFrameHeight = 1 << 16
export const validateAvifFrameSize = (width: number, height: number) => {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1)
    throw invalidInput('AVIF encoder requires positive integer dimensions')
  if (height > maximumFrameHeight) {
    throw unsupportedOperation(
      `Constrained AVIF encoding supports frames up to ${maximumFrameHeight}px high`,
    )
  }
  const paddedTileArea = Math.ceil(width / 64) * Math.ceil(height / 64) * 64 * 64
  if (width > maximumTileWidth || paddedTileArea > maximumTileArea) {
    throw unsupportedOperation(
      `Constrained AVIF encoding supports one tile up to ${maximumTileWidth}px wide and ${maximumTileArea} padded pixels`,
    )
  }
}

export class BitWriter {
  #bytes = new Uint8Array(32)
  #position = 0

  write(value: number, bits: number): void {
    if (!Number.isSafeInteger(bits) || bits < 0 || bits > 32) {
      throw invalidInput(`Invalid AV1 bit width: ${bits}`)
    }
    if (!Number.isSafeInteger(value) || value < 0 || value >= 2 ** bits) {
      throw invalidInput(`AV1 value does not fit in ${bits} bits`)
    }
    this.#ensure(this.#position + bits)
    for (let bit = bits - 1; bit >= 0; bit -= 1) {
      const position = this.#position
      if (((value / 2 ** bit) & 1) !== 0) {
        this.#bytes[position >>> 3] =
          (this.#bytes[position >>> 3] ?? 0) | (1 << (7 - (position & 7)))
      }
      this.#position += 1
    }
  }

  trailingBits(): void {
    this.write(1, 1)
    this.align()
  }

  align(): void {
    const remainder = this.#position & 7
    if (remainder !== 0) this.write(0, 8 - remainder)
  }

  finish(): Uint8Array {
    if ((this.#position & 7) !== 0) throw invalidInput('AV1 bit writer is not byte-aligned')
    return this.#bytes.slice(0, this.#position >>> 3)
  }

  #ensure(bits: number): void {
    const bytes = Math.ceil(bits / 8)
    if (bytes <= this.#bytes.length) return
    let length = this.#bytes.length
    while (length < bytes) length *= 2
    const grown = new Uint8Array(length)
    grown.set(this.#bytes)
    this.#bytes = grown
  }
}

export const bytes32 = (value: number): Uint8Array =>
  Uint8Array.of((value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255)
export const ascii = (value: string): Uint8Array =>
  Uint8Array.from(value, (character) => character.charCodeAt(0))

export const concatenate = (parts: readonly Uint8Array[]): Uint8Array => {
  let length = 0
  for (const part of parts) length += part.byteLength
  const output = new Uint8Array(length)
  let offset = 0
  for (const part of parts) {
    output.set(part, offset)
    offset += part.byteLength
  }
  return output
}

export const box = (type: string, ...payloads: readonly Uint8Array[]): Uint8Array => {
  let payloadLength = 0
  for (const payload of payloads) payloadLength += payload.byteLength
  const size = payloadLength + 8
  if (size > 0xffff_ffff) throw limitExceeded(`AVIF ${type} box exceeds 32-bit size`)
  return concatenate([bytes32(size), ascii(type), ...payloads])
}

export const fullBox = (type: string, payload: Uint8Array, version = 0, flags = 0): Uint8Array =>
  box(type, Uint8Array.of(version, (flags >>> 16) & 255, (flags >>> 8) & 255, flags & 255), payload)

const leb128 = (value: number): Uint8Array => {
  if (!Number.isSafeInteger(value) || value < 0 || value > 0xffff_ffff) {
    throw invalidInput('AV1 OBU length is invalid')
  }
  const bytes: number[] = []
  let remaining = value
  do {
    const next = remaining % 128
    remaining = Math.floor(remaining / 128)
    bytes.push(next | (remaining > 0 ? 0x80 : 0))
  } while (remaining > 0)
  return Uint8Array.from(bytes)
}

export const obu = (type: number, payload: Uint8Array): Uint8Array =>
  concatenate([Uint8Array.of((type << 3) | 2), leb128(payload.byteLength), payload])

const bitWidth = (value: number): number => Math.max(1, Math.ceil(Math.log2(value)))

export interface AvifInternalColorConfiguration {
  /** Four big-endian bytes shared by the AV1 HDR_CLL metadata OBU and HEIF clli. */
  readonly contentLightLevel?: Uint8Array
  readonly fullChroma?: boolean
  readonly bitDepth?: 8 | 10 | 12
  readonly colorPrimaries: number
  readonly transferCharacteristics: number
  readonly matrixCoefficients: number
  readonly fullRange: boolean
}

const defaultColorConfiguration = Object.freeze<AvifInternalColorConfiguration>({
  colorPrimaries: 1,
  transferCharacteristics: 13,
  matrixCoefficients: 1,
  fullRange: true,
})

const bt601ColorConfiguration = Object.freeze({
  ...defaultColorConfiguration,
  matrixCoefficients: 6,
})

const rgbColorConfiguration = Object.freeze({
  ...defaultColorConfiguration,
  matrixCoefficients: 0,
  fullChroma: true,
})

const av1Profile = (color: AvifInternalColorConfiguration, monochrome: boolean) =>
  color.bitDepth === 12 ? 2 : !monochrome && color.fullChroma ? 1 : 0

const sequenceHeader = (
  width: number,
  height: number,
  color: Readonly<AvifInternalColorConfiguration>,
  monochrome: boolean,
  cdefEnabled = false,
  level = 0,
  animation = false,
): Uint8Array => {
  const writer = new BitWriter()
  const widthBits = bitWidth(width)
  const heightBits = bitWidth(height)
  const profile = av1Profile(color, monochrome)
  writer.write(profile, 3)
  writer.write(Number(!animation), 1) // still_picture
  writer.write(Number(!animation), 1) // reduced_still_picture_header
  if (animation) {
    writer.write(0, 2) // timing comes from the track, no initial display delay
    writer.write(0, 5) // one operating point
    writer.write(0, 12) // operating_point_idc
  }
  writer.write(level, 5)
  if (animation && level > 7) writer.write(0, 1) // Main tier
  writer.write(widthBits - 1, 4)
  writer.write(heightBits - 1, 4)
  writer.write(width - 1, widthBits)
  writer.write(height - 1, heightBits)
  if (animation) writer.write(0, 1) // frame_id_numbers_present_flag
  writer.write(0, 3) // 64x64 superblocks, no filter intra or intra edge filter
  if (animation) {
    writer.write(0, 5) // disable inter tools and order hints
    writer.write(1, 1) // seq_choose_screen_content_tools
    writer.write(1, 1) // seq_choose_integer_mv
  }
  writer.write(0, 1) // enable_superres
  writer.write(Number(cdefEnabled), 1)
  writer.write(0, 1) // enable_restoration
  writer.write(Number((color.bitDepth ?? 8) > 8), 1) // high_bitdepth
  if (profile === 2) writer.write(1, 1) // twelve_bit
  if (profile !== 1) writer.write(Number(monochrome), 1)
  writer.write(Number(!monochrome), 1) // color_description_present_flag
  if (monochrome) {
    writer.write(1, 1) // Alpha uses the full sample range.
  } else {
    writer.write(color.colorPrimaries, 8)
    writer.write(color.transferCharacteristics, 8)
    writer.write(color.matrixCoefficients, 8)
    // BT.709 primaries, sRGB transfer and identity imply full-range 4:4:4.
    if (
      color.matrixCoefficients !== 0 ||
      color.colorPrimaries !== 1 ||
      color.transferCharacteristics !== 13
    ) {
      writer.write(color.fullRange ? 1 : 0, 1)
      if (profile === 2) {
        writer.write(Number(!color.fullChroma), 1) // subsampling_x
        if (!color.fullChroma) writer.write(1, 1) // subsampling_y
      }
      if (!color.fullChroma) writer.write(0, 2) // chroma_sample_position
    }
    writer.write(0, 1)
  }
  writer.write(0, 1) // film_grain_params_present
  writer.trailingBits()
  return writer.finish()
}

export interface EncodedAv1Item {
  readonly bytes: Uint8Array
  readonly level: number
}

// AV1 Annex A, single still picture. Level 31 covers unusually narrow, tall
// or incompressible pictures that cannot meet a named level.
const stillPictureLevel = (width: number, height: number, compressedBytes: number): number => {
  const area = width * height
  if (width < 16 || height < 16 || (compressedBytes - 128) * 0.8 > Math.floor((area * 15) / 8))
    return 31
  for (const [level, maxArea, maxWidth, maxHeight] of stillPictureLevels)
    if (area <= maxArea && width <= maxWidth && height <= maxHeight) return level
  return 31
}
const stillPictureLevels = [
  [0, 147456, 2048, 1152],
  [1, 278784, 2816, 1584],
  [4, 665856, 4352, 2448],
  [5, 1065024, 5504, 3096],
  [8, 2359296, 6144, 3456],
  [12, 8912896, 8192, 4352],
  [16, 35651584, 16384, 8704],
] as const

type AvifFrameMode = 'still' | 'animation' | 'grid'
type AvifOutput = ImageSink | AvifFrameMode

const finishAv1Item = (
  width: number,
  height: number,
  color: Readonly<AvifInternalColorConfiguration>,
  monochrome: boolean,
  frame: Uint8Array,
  mode: AvifFrameMode,
  cdef = false,
): EncodedAv1Item => {
  const frameObu = obu(6, frame)
  // A shared av1C must describe all samples in a track or cells in a grid.
  // The first compressed frame cannot bound the bitrate or size of the rest.
  const cll = monochrome ? undefined : color.contentLightLevel
  const light = cll ? obu(5, Uint8Array.of(1, ...cll, 0x80)) : undefined
  const level =
    mode === 'still' ? stillPictureLevel(width, height, frameObu.length + (light?.length ?? 0)) : 31
  const sequence = sequenceHeader(
    width,
    height,
    color,
    monochrome,
    cdef,
    level,
    mode === 'animation',
  )
  return { bytes: concatenate([obu(1, sequence), ...(light ? [light] : []), frameObu]), level }
}

export const writeQuantization = (
  writer: BitWriter,
  quantizer: number,
  monochrome: boolean,
  balanced = false,
): void => {
  writer.write(quantizer, 8) // base_q_idx
  writer.write(0, 1) // DeltaQYDc
  if (!monochrome) {
    const delta = chromaQuantizerDelta(quantizer, balanced)
    for (let i = 0; i < 2; i++) {
      writer.write(Number(delta !== 0), 1)
      if (delta) writer.write(delta & 127, 7)
    }
  }
  writer.write(Number(quantizer > 0), 1) // using_qmatrix
  if (quantizer) {
    writer.write(av1EncoderMatrixLevel(balanced), 4)
    writer.write(av1EncoderMatrixLevel(balanced), 4)
  }
}

const frameHeader = (
  width: number,
  height: number,
  monochrome: boolean,
  mode: AvifFrameMode | 'reference',
  quantizer = 0,
  balanced = false,
  filters?: Av1EncoderFilters,
  screenContent = false,
  adaptive = false,
): Uint8Array => {
  const writer = new BitWriter()
  const animation = mode === 'animation' || mode === 'reference'
  if (animation) writer.write(1, 4) // show_existing_frame=0, KEY_FRAME, show_frame=1
  writer.write(0, 1) // disable_cdf_update
  writer.write(Number(screenContent), 1)
  if (screenContent) writer.write(0, 1) // force_integer_mv
  if (animation) writer.write(0, 1) // frame_size_override_flag
  writer.write(0, 1) // render_and_frame_size_different
  if (screenContent) writer.write(0, 1) // allow_intrabc
  if (animation) writer.write(Number(mode !== 'reference'), 1) // disable_frame_end_update_cdf
  const superblockColumns = Math.ceil(width / 64)
  const superblockRows = Math.ceil(height / 64)
  writer.write(1, 1)
  if (superblockColumns > 1) writer.write(0, 1)
  if (superblockRows > 1) writer.write(0, 1)
  writeQuantization(writer, quantizer, monochrome, balanced)
  writer.write(0, 1) // segmentation_enabled
  if (quantizer) {
    writer.write(Number(adaptive), 1) // delta_q_present
    if (adaptive) {
      writer.write(2, 2) // delta_q_res: four quantizer indices
      writer.write(0, 1) // delta_lf_present
    }
    const level = filters?.level ?? 0
    writer.write(level, 6)
    writer.write(level, 6)
    if (level && !monochrome) {
      writer.write(level, 6)
      writer.write(level, 6)
    }
    writer.write(0, 4) // loop_filter_sharpness and loop_filter_delta_enabled
    // Sequence headers must agree even when a sample chooses zero strength.
    if (filters && (animation || filters.primary || filters.uvPrimary)) {
      writer.write(filters.damping - 3, 2)
      writer.write(0, 2) // cdef_bits
      writer.write(filters.primary, 4)
      writer.write(Math.min(filters.secondary, 3), 2)
      if (!monochrome) {
        writer.write(filters.uvPrimary, 4)
        writer.write(Math.min(filters.uvSecondary, 3), 2)
      }
    }
    writer.write(0, 1) // TX_MODE_LARGEST
  }
  writer.write(Number(quantizer !== 0), 1) // reduced_tx_set
  writer.align()
  return writer.finish()
}

const readQuality = (value: unknown, name: string): number | undefined => {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 100)
    throw invalidInput(`AVIF ${name} must be an integer from 1 to 100`)
  return value
}

const quantizerForQuality = (quality: number, balanced = false): number => {
  const distance = 100 - quality
  // The flatter 4:2:0 matrix needs larger base steps to stay near the
  // previous photo sizes. Taper the slope above indices 60 and 120,
  // where AV1's AC quantizer table starts growing more quickly.
  const index = balanced
    ? Math.min(6 * distance, 30 + 3 * distance, 75 + 1.5 * distance)
    : distance * 2.4
  return Math.max(1, Math.round(index))
}

export const resolveAvifEncodeOptions = (value: unknown): Readonly<AvifEncodeOptions> => {
  if (value === undefined) return {}
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw invalidInput('AVIF encoder options must be an object')
  }
  const background = 'background' in value ? value.background : undefined
  validBackground(background)
  const quality = readQuality('quality' in value ? value.quality : undefined, 'quality')
  const alpha = readQuality('alpha' in value ? value.alpha : undefined, 'alpha quality')
  const effort = 'effort' in value ? value.effort : undefined
  if (effort !== undefined && effort !== 1 && effort !== 2)
    throw invalidInput('AVIF effort must be 1 or 2')
  const lossless = 'lossless' in value ? value.lossless : undefined
  if (lossless !== undefined && lossless !== 'rgb' && typeof lossless !== 'boolean')
    throw invalidInput('AVIF lossless must be a boolean or rgb')
  const chromaSubsampling = 'chromaSubsampling' in value ? value.chromaSubsampling : undefined
  if (chromaSubsampling !== undefined && chromaSubsampling !== '420' && chromaSubsampling !== '444')
    throw invalidInput('AVIF chromaSubsampling must be 420 or 444')
  const bitDepth = 'bitDepth' in value ? value.bitDepth : undefined
  if (bitDepth !== undefined && bitDepth !== 8 && bitDepth !== 10 && bitDepth !== 12)
    throw invalidInput('AVIF bitDepth must be 8, 10 or 12')
  const options: AvifEncodeOptions = {
    ...(bitDepth === undefined ? {} : { bitDepth }),
    ...(chromaSubsampling === undefined ? {} : { chromaSubsampling }),
    ...(alpha === undefined ? {} : { alpha }),
    ...(effort === undefined ? {} : { effort }),
    ...(background === undefined ? {} : { background }),
    ...(quality === undefined ? {} : { quality }),
    ...(lossless === undefined ? {} : { lossless }),
  }
  validateAvifLossless(options)
  return options
}

const channelsFor = (format: PixelFormat, highDepth: boolean): 1 | 3 | 4 => {
  if (highDepth) {
    if (format === 'gray16') return 1
    if (format === 'rgb16') return 3
    if (format === 'rgba16') return 4
  }
  if (format === 'gray8') return 1
  if (format === 'rgb8') return 3
  if (format === 'rgba8') return 4
  throw unsupportedOperation(`AVIF encoding does not support ${format} pixels`)
}

export const avifColorProperty = (
  color: AvifInternalColorConfiguration,
  metadata?: Readonly<PreservedMetadata>,
): Uint8Array =>
  metadata?.icc
    ? box('colr', ascii('prof'), metadata.icc)
    : box(
        'colr',
        concatenate([
          ascii('nclx'),
          Uint8Array.of(
            color.colorPrimaries >>> 8,
            color.colorPrimaries,
            color.transferCharacteristics >>> 8,
            color.transferCharacteristics,
            color.matrixCoefficients >>> 8,
            color.matrixCoefficients,
            color.fullRange ? 0x80 : 0,
          ),
        ]),
      )

export const avifConfiguration = (
  color: AvifInternalColorConfiguration,
  level: number,
  mono: boolean,
): Uint8Array => {
  const depth = color.bitDepth ?? 8
  const depthFlags = depth === 12 ? 0x60 : depth === 10 ? 0x40 : 0
  const chromaFlags = mono ? 0x1c : color.fullChroma ? 0 : 0x0c
  return box(
    'av1C',
    Uint8Array.of(0x81, level | (av1Profile(color, mono) << 5), depthFlags | chromaFlags, 0),
  )
}

export const avifMetadata = (
  width: number,
  height: number,
  itemOffset: number,
  primary: EncodedAv1Item,
  alpha: EncodedAv1Item | undefined,
  monochrome: boolean,
  metadata: Readonly<PreservedMetadata> | undefined,
  color: Readonly<AvifInternalColorConfiguration>,
): Uint8Array => {
  const itemLength = primary.bytes.length,
    alphaLength = alpha?.bytes.length ?? 0
  const handler = fullBox(
    'hdlr',
    concatenate([
      bytes32(0),
      ascii('pict'),
      new Uint8Array(12),
      ascii('PureJsImage'),
      Uint8Array.of(0),
    ]),
  )
  const primaryItem = fullBox('pitm', Uint8Array.of(0, 1))
  const itemInfoEntry = (id: number, type: string, name: string, flags = 0) =>
    fullBox(
      'infe',
      concatenate([Uint8Array.of(0, id, 0, 0), ascii(type), ascii(name), Uint8Array.of(0)]),
      2,
      flags,
    )
  const items = [itemInfoEntry(1, 'av01', 'Color')]
  const references: Uint8Array[] = []
  if (metadata?.exif) {
    items.push(itemInfoEntry(2, 'Exif', 'Exif'))
    references.push(box('cdsc', Uint8Array.of(0, 2, 0, 1, 0, 1)))
  }
  if (alphaLength) {
    items.push(itemInfoEntry(3, 'av01', 'Alpha', 1)) // Hidden auxiliary item
    references.push(box('auxl', Uint8Array.of(0, 3, 0, 1, 0, 1)))
  }
  if (metadata?.xmp) {
    // A MIME entry carries the content type after its null-terminated name.
    items.push(itemInfoEntry(4, 'mime', 'XMP\0application/rdf+xml\0', 1))
    references.push(box('cdsc', Uint8Array.of(0, 4, 0, 1, 0, 1)))
  }
  const itemInfo = fullBox('iinf', concatenate([Uint8Array.of(0, items.length), ...items]))
  const itemLocation = (itemId: number, offset: number, length: number): Uint8Array =>
    concatenate([Uint8Array.of(0, itemId, 0, 0, 0, 1), bytes32(offset), bytes32(length)])
  const exifPayloadLength = metadata?.exif ? metadata.exif.byteLength + 4 : 0
  const alphaOffset = itemOffset + itemLength + exifPayloadLength
  const location = fullBox(
    'iloc',
    concatenate([
      Uint8Array.of(0x44, 0, 0, items.length),
      itemLocation(1, itemOffset, itemLength),
      ...(exifPayloadLength === 0
        ? []
        : [itemLocation(2, itemOffset + itemLength, exifPayloadLength)]),
      ...(alphaLength ? [itemLocation(3, alphaOffset, alphaLength)] : []),
      ...(metadata?.xmp
        ? [itemLocation(4, alphaOffset + alphaLength, metadata.xmp.byteLength)]
        : []),
    ]),
  )
  const depth = color.bitDepth ?? 8
  const cll = color.contentLightLevel
  const properties = box(
    'iprp',
    box(
      'ipco',
      fullBox('ispe', concatenate([bytes32(width), bytes32(height)])),
      fullBox('pixi', monochrome ? Uint8Array.of(1, depth) : Uint8Array.of(3, depth, depth, depth)),
      avifConfiguration(color, primary.level, monochrome),
      avifColorProperty(color, metadata),
      ...(alphaLength
        ? [
            fullBox('pixi', Uint8Array.of(1, depth)),
            avifConfiguration(color, alpha?.level ?? 0, true),
            fullBox('auxC', ascii('urn:mpeg:mpegB:cicp:systems:auxiliary:alpha\0')),
          ]
        : []),
      ...(cll ? [box('clli', cll)] : []),
    ),
    fullBox(
      'ipma',
      concatenate([
        bytes32(alphaLength ? 2 : 1),
        cll
          ? Uint8Array.of(0, 1, 5, 1, 2, 0x83, 4, alphaLength ? 8 : 5)
          : Uint8Array.of(0, 1, 4, 1, 2, 0x83, 4),
        // The auxiliary shares ispe (1) and has its own pixi, av1C and auxC (5–7).
        ...(alphaLength ? [Uint8Array.of(0, 3, 4, 1, 5, 0x86, 0x87)] : []),
      ]),
    ),
  )
  return fullBox(
    'meta',
    concatenate([
      handler,
      primaryItem,
      location,
      itemInfo,
      properties,
      ...(references.length ? [fullBox('iref', concatenate(references))] : []),
    ]),
  )
}

const baselineFileType = box(
  'ftyp',
  concatenate([
    ascii('avif'),
    bytes32(0),
    ascii('avif'),
    ascii('mif1'),
    ascii('miaf'),
    ascii('MA1B'),
  ]),
)

const generalFileType = box(
  'ftyp',
  ascii('avif'),
  bytes32(0),
  ascii('avif'),
  ascii('mif1'),
  ascii('miaf'),
)

const padLastRow = (plane: SamplePlane, stride: number, rows: number, count: number): void => {
  const end = rows * stride
  for (let i = 0; i < count; i++) plane.copyWithin(end + i * stride, end - stride, end)
}

// Interleaved 16-bit inputs use big-endian samples. For an 8-bit input,
// repeating its byte expands it to the same 0..65535 range.
const readSample16 = (source: Uint8Array, offset: number, low: number): number =>
  ((source[offset] ?? 0) << 8) | (source[offset + low] ?? 0)

export interface EncodedAvifFrame {
  readonly color: EncodedAv1Item
  readonly alpha: EncodedAv1Item | undefined
  readonly colorConfiguration: AvifInternalColorConfiguration
  readonly monochrome: boolean
}

export interface AvifFrameEncoder {
  write(block: PixelBlock): Promise<void>
  finishFrame(): Promise<EncodedAvifFrame>
  abort(reason?: unknown): Promise<void>
}

export interface AvifLosslessTile {
  encodeBand(top: number, rows: number): void
  finish(): Uint8Array
  readonly frameType?: 'reference' | 'inter'
}

export type CreateAvifLosslessTile = (
  planes: Av1Planes,
  defaults: EncoderCdfs,
  midpoint: number,
  predict: boolean,
) => AvifLosslessTile

type AnimationTile = {
  encodeBand(band: Av1EncodeBand, top: number, rows: number): void
} & (
  | { readonly frameType: 'reference'; readonly key: Av1LossyTile }
  | { readonly frameType: 'inter'; finish(): Uint8Array }
)

export interface AvifInterFrame {
  readonly makeLossless: CreateAvifLosslessTile
  readonly isKey: boolean
  makeLossy(
    header: Av1FrameHeader,
    defaults: EncoderCdfs,
    mono: boolean,
    key: Av1LossyTile | undefined,
  ): AnimationTile
}

type LossyTile = Av1LossyTile | AnimationTile

const createLosslessTile: CreateAvifLosslessTile = (planes, defaults, midpoint, predict) =>
  new Av1LosslessTile(planes, defaults, midpoint, predict)

// Full-range non-constant-luminance matrices. The chroma divisors are
// 2 * (1 - Kb) and 2 * (1 - Kr), respectively.
const bt601 = { kr: 0.299, kg: 0.587, kb: 0.114, cb: 1.772, cr: 1.402 }
const bt709 = { kr: 0.2126, kg: 0.7152, kb: 0.0722, cb: 1.8556, cr: 1.5748 }
const bt2020 = { kr: 0.2627, kg: 0.678, kb: 0.0593, cb: 1.8814, cr: 1.4746 }

class AvifEncoder implements ImageEncoder, AvifFrameEncoder {
  readonly #matrix: typeof bt709
  readonly #output: AvifOutput
  readonly #width: number
  readonly #height: number
  readonly #format: PixelFormat
  readonly #channels: 1 | 3 | 4
  readonly #background: readonly [number, number, number, number] | undefined
  readonly #maxDecodedBytes: number
  #alpha: SamplePlane | undefined
  readonly #maximum: number
  readonly #inputBytes: number
  readonly #lossyBand: Av1EncodeBand | undefined
  readonly #alphaQuantizer: number
  #alphaTile: LossyTile | undefined
  #alphaBand: Av1EncodeBand | undefined
  readonly #createAlphaTile: (() => LossyTile) | undefined
  readonly #signal: AbortSignal | undefined
  readonly #planes: Av1Planes
  readonly #chromaSumU: Float64Array
  readonly #chromaSumV: Float64Array
  readonly #metadata: Readonly<PreservedMetadata> | undefined
  readonly #color: Readonly<AvifInternalColorConfiguration>
  readonly #chromaCounts: Uint8Array
  #receivedRows = 0
  readonly #lossy: LossyTile | undefined
  readonly #makeTile: CreateAvifLosslessTile
  readonly #lossless: AvifLosslessTile | undefined
  #exactAlpha: AvifLosslessTile | undefined
  readonly #parallel: ImageRuntime | undefined
  #alphaWorker: AvifAlphaWorker | undefined
  readonly #quantizer: number
  readonly #paddedHeight: number
  #bandTop = 0
  #chromaRows = 0
  #finished = false

  constructor(
    output: AvifOutput,
    request: EncodeRequest,
    options: Readonly<AvifEncodeOptions>,
    quantizer: number,
    balanced: boolean,
    defaults: EncoderCdfs,
    alphaDefaults: EncoderCdfs | undefined,
    color: Readonly<AvifInternalColorConfiguration> = defaultColorConfiguration,
    prediction?: AvifInterFrame,
  ) {
    this.#makeTile = prediction?.makeLossless ?? createLosslessTile
    this.#matrix =
      color.matrixCoefficients === 9 ? bt2020 : color.matrixCoefficients === 6 ? bt601 : bt709
    this.#output = output
    this.#width = request.width
    this.#height = request.height
    this.#format = request.pixelFormat
    const depth = options.bitDepth ?? 8
    this.#maximum = (1 << depth) - 1
    this.#channels = channelsFor(request.pixelFormat, depth > 8)
    this.#inputBytes = request.pixelFormat.endsWith('16') ? 2 : 1
    this.#background =
      options.background === undefined ? undefined : parseBackground(options.background)
    if (this.#background && this.#background[3] !== 255)
      throw invalidInput('AVIF opaque output requires a solid #RRGGBB or #RRGGBBFF background')
    this.#maxDecodedBytes = request.limits?.maxDecodedBytes ?? Infinity
    if (typeof output !== 'string' && request.threads && request.threads > 1)
      this.#parallel = request.runtime
    this.#signal = request.signal
    this.#metadata = request.metadata
    const rgb = options.lossless === 'rgb'
    if (
      rgb &&
      color !== defaultColorConfiguration &&
      (color.matrixCoefficients !== 0 || !color.fullRange)
    )
      throw invalidInput('Pixel-lossless AVIF requires the identity color matrix')
    // Include the TIFF offset and ICC profile type in the 16 MiB payload limits.
    if (request.metadata?.exif && request.metadata.exif.byteLength + 4 > 16 * 1024 * 1024) {
      throw invalidInput('Preserved AVIF EXIF data exceeds 16 MiB')
    }
    const xmp = request.metadata?.xmp
    if (
      xmp !== undefined &&
      (!(xmp instanceof Uint8Array) || !xmp.byteLength || xmp.byteLength > 16 * 1024 * 1024)
    )
      throw invalidInput('Preserved AVIF XMP must contain 1 byte to 16 MiB')
    if (request.metadata?.icc) {
      if (request.metadata.icc.byteLength + 4 > 16 * 1024 * 1024) {
        throw invalidInput('Preserved AVIF ICC profile exceeds 16 MiB')
      }
      if (iccColorSpace(request.metadata.icc) !== 'rgb') {
        throw invalidInput('Preserved ICC profile does not describe AVIF RGB output')
      }
      parseRgbIccTransform(request.metadata.icc)
    }
    validateAvifFrameSize(request.width, request.height)
    if (request.limits) validateImageDimensions(request.width, request.height, 1, request.limits, 1)
    const yStride = Math.ceil(request.width / 8) * 8
    const yHeight = Math.ceil(request.height / 8) * 8
    this.#paddedHeight = yHeight
    const lossy = !options.lossless
    const monochrome = lossy && this.#channels === 1
    const yuv444 = lossy && !monochrome && options.chromaSubsampling === '444'
    this.#color = {
      ...(rgb && color === defaultColorConfiguration ? rgbColorConfiguration : color),
      fullChroma: rgb || yuv444,
      bitDepth: depth,
    }
    const chromaStride = monochrome ? 0 : this.#color.fullChroma ? yStride : yStride >> 1
    const chromaHeight = monochrome ? 0 : yHeight >> 1
    this.#quantizer = quantizer
    // Keep the decoded-byte admission limit even for banded encoders.
    const workingBytes = yStride * yHeight * (depth > 8 ? 6 : monochrome ? 2 : 3)
    if (request.limits && workingBytes > request.limits.maxDecodedBytes) {
      throw limitExceeded(
        `AVIF encoder working set is ${workingBytes} bytes; maxDecodedBytes is ${request.limits.maxDecodedBytes}`,
      )
    }
    const createTile = (q: number, mono: boolean, cdfs: EncoderCdfs): LossyTile => {
      const seq = sequenceHeader(request.width, request.height, this.#color, mono)
      const frame = frameHeader(request.width, request.height, mono, 'still', q, balanced && !mono)
      const header = parseAv1Frame(
        parseAv1SequenceHeader(seq),
        concatenate([frame, Uint8Array.of(0)]),
      ).header
      if (prediction && !prediction.isKey)
        return prediction.makeLossy(header, cdfs, mono, undefined)
      const tile = new Av1LossyTile(
        header,
        options.effort === 2,
        cdfs,
        yuv444 && !mono ? 0 : 1,
        depth,
        balanced && !mono,
      )
      return prediction ? prediction.makeLossy(header, cdfs, mono, tile) : tile
    }
    if (lossy) this.#lossy = createTile(quantizer, monochrome, defaults)
    this.#alphaQuantizer =
      alphaDefaults && options.alpha !== undefined ? quantizerForQuality(options.alpha) : 0
    if (alphaDefaults)
      this.#createAlphaTile = () => createTile(this.#alphaQuantizer, true, alphaDefaults)
    const Plane = depth > 8 ? Uint16Array : Uint8Array
    if (lossy) {
      const storageRows = Math.min(64, yHeight) + 1
      const uvRows = yuv444 ? storageRows : Math.min(32, chromaHeight) + 1
      this.#lossyBand = {
        y: new Plane(yStride * storageRows),
        u: new Plane(chromaStride * uvRows),
        v: new Plane(chromaStride * uvRows),
        yStride,
        chromaStride,
      }
      this.#planes = { ...this.#lossyBand, yHeight: storageRows, chromaHeight: uvRows }
    } else {
      const storageRows = Math.min(rgb ? 68 : 72, yHeight)
      const uvRows = rgb ? storageRows : storageRows >> 1
      this.#planes = {
        y: new Plane(yStride * storageRows),
        u: new Plane(chromaStride * uvRows),
        v: new Plane(chromaStride * uvRows),
        yStride,
        chromaStride,
        yHeight: storageRows,
        chromaHeight: uvRows,
      }
      this.#lossless = this.#makeTile(this.#planes, defaults, 1 << (depth - 1), rgb)
    }
    this.#chromaSumU = new Float64Array(this.#color.fullChroma ? 0 : chromaStride)
    this.#chromaSumV = new Float64Array(this.#color.fullChroma ? 0 : chromaStride)
    this.#chromaCounts = new Uint8Array(this.#color.fullChroma ? 0 : chromaStride)
    // Alpha tracks and grids need a sample even for fully opaque frames or cells.
    if (typeof output === 'string' && this.#channels === 4 && !this.#background)
      this.#initializeAlpha()
  }

  async write(block: PixelBlock): Promise<void> {
    if (this.#finished) throw new Error('Cannot write to a finished AVIF encoder')
    throwIfAborted(this.#signal)
    if (
      block.x !== 0 ||
      block.y !== this.#receivedRows ||
      block.width !== this.#width ||
      !Number.isSafeInteger(block.height) ||
      block.height < 1 ||
      block.y + block.height > this.#height ||
      block.format !== this.#format
    ) {
      throw invalidInput('AVIF encoder requires ordered, full-width pixel blocks')
    }
    const rowBytes = this.#width * this.#channels * this.#inputBytes
    if (
      !Number.isSafeInteger(block.stride) ||
      block.stride < rowBytes ||
      block.data.byteLength < block.stride * (block.height - 1) + rowBytes
    ) {
      throw invalidInput('AVIF encoder pixel block data is truncated')
    }
    for (let localRow = 0; localRow < block.height; localRow += 1) {
      if (this.#maximum > 255) {
        if (this.#lossless && this.#color.fullChroma)
          this.#appendHighRgb(block.data, localRow * block.stride)
        else if (this.#color.fullChroma) this.#appendHigh444(block.data, localRow * block.stride)
        else this.#appendHighYuv(block.data, localRow * block.stride)
      } else if (this.#lossless && this.#color.fullChroma)
        this.#appendRgb(block.data, localRow * block.stride)
      else if (this.#color.fullChroma) this.#append444(block.data, localRow * block.stride)
      else this.#appendRow(block.data, localRow * block.stride)
      if (this.#alpha && !this.#alphaTile && !this.#exactAlpha)
        await this.#startExactAlpha(this.#alpha)
      this.#receivedRows += 1
      if (this.#receivedRows - this.#bandTop === 64) this.#finishBand()
    }
  }

  async finishFrame(): Promise<EncodedAvifFrame> {
    if (this.#finished) throw new Error('AVIF encoder is already finished')
    this.#finished = true
    throwIfAborted(this.#signal)
    if (this.#receivedRows !== this.#height) {
      throw invalidInput(`AVIF encoder received ${this.#receivedRows} of ${this.#height} rows`)
    }
    if (!this.#color.fullChroma && (this.#height & 1) === 1 && this.#planes.chromaStride)
      this.#flushChromaRow()
    if (this.#bandTop < this.#height) this.#finishBand()
    const mode = typeof this.#output === 'string' ? this.#output : 'still'
    let av1: EncodedAv1Item
    if (this.#lossless) av1 = this.#finishLosslessItem(this.#lossless, false, mode)
    else if (this.#lossy)
      av1 = this.#finishLossyItem(
        this.#lossy,
        this.#quantizer,
        this.#planes.chromaStride === 0,
        mode,
      )
    else throw invalidInput('AVIF encoder has no color item')
    let encodedAlpha: Uint8Array | undefined
    if (this.#alphaWorker) {
      try {
        encodedAlpha = await waitForPromise(this.#alphaWorker.finish(this.#signal), this.#signal)
      } finally {
        await this.#alphaWorker.close()
        this.#alphaWorker = undefined
      }
    }
    const alpha = this.#alphaTile
      ? this.#finishLossyItem(this.#alphaTile, this.#alphaQuantizer, true, mode)
      : this.#exactAlpha
        ? this.#finishLosslessItem(this.#exactAlpha, true, mode, encodedAlpha)
        : undefined
    return {
      color: av1,
      alpha,
      colorConfiguration: this.#color,
      monochrome: this.#planes.chromaStride === 0,
    }
  }

  async finish(): Promise<void> {
    const sink = this.#output
    if (typeof sink === 'string') throw invalidInput('AVIF frame encoder requires a container')
    const { color: av1, alpha, monochrome } = await this.finishFrame()
    const fileType =
      this.#color.bitDepth !== 12 &&
      !this.#color.fullChroma &&
      Math.max(av1.level, alpha?.level ?? 0) <= 13
        ? baselineFileType
        : generalFileType
    const alphaLength = alpha?.bytes.length ?? 0
    const exifPayload = this.#metadata?.exif
      ? concatenate([bytes32(0), this.#metadata.exif])
      : undefined
    const provisionalMetadata = avifMetadata(
      this.#width,
      this.#height,
      0,
      av1,
      alpha,
      monochrome,
      this.#metadata,
      this.#color,
    )
    const itemOffset = fileType.byteLength + provisionalMetadata.byteLength + 8
    const metadata = avifMetadata(
      this.#width,
      this.#height,
      itemOffset,
      av1,
      alpha,
      monochrome,
      this.#metadata,
      this.#color,
    )
    const xmp = this.#metadata?.xmp
    const mediaDataLength =
      8 + av1.bytes.length + alphaLength + (exifPayload?.byteLength ?? 0) + (xmp?.byteLength ?? 0)
    await sink.write(fileType)
    await sink.write(metadata)
    await sink.write(bytes32(mediaDataLength))
    await sink.write(ascii('mdat'))
    await sink.write(av1.bytes)
    if (exifPayload) await sink.write(exifPayload)
    if (alpha) await sink.write(alpha.bytes)
    if (xmp) await sink.write(xmp)
  }

  async abort(): Promise<void> {
    this.#finished = true
    await this.#alphaWorker?.close()
    this.#alphaWorker = undefined
  }

  #finishLosslessItem(
    tile: AvifLosslessTile,
    monochrome: boolean,
    mode: AvifFrameMode,
    encoded?: Uint8Array,
  ): EncodedAv1Item {
    if (tile.frameType === 'inter') return { bytes: tile.finish(), level: 31 }
    const header = frameHeader(this.#width, this.#height, monochrome, tile.frameType ?? mode)
    return finishAv1Item(
      this.#width,
      this.#height,
      this.#color,
      monochrome,
      concatenate([header, encoded ?? tile.finish()]),
      mode,
    )
  }

  #finishLossyItem(
    source: LossyTile,
    quantizer: number,
    monochrome: boolean,
    mode: AvifFrameMode,
  ): EncodedAv1Item {
    // Inter-linked keys use their exact reconstructed bands as references.
    // Postfilters would change those pixels after band buffers are reused.
    const reference = 'frameType' in source
    if (reference && source.frameType === 'inter') return { bytes: source.finish(), level: 31 }
    const tile = reference ? source.key : source
    const filters = reference ? undefined : tile.filters.select()
    const header = frameHeader(
      this.#width,
      this.#height,
      monochrome,
      reference ? 'reference' : mode,
      quantizer,
      tile.balanced,
      filters,
      tile.screenContent,
      tile.adaptiveQuantization,
    )
    return finishAv1Item(
      this.#width,
      this.#height,
      this.#color,
      monochrome,
      concatenate([header, tile.finish()]),
      mode,
      !!filters && (mode === 'animation' || Boolean(filters.primary || filters.uvPrimary)),
    )
  }

  #appendHighRgb(source: Uint8Array, offset: number): void {
    const { y, u, v, yStride } = this.#planes
    const start = this.#exactRowOffset()
    const end = start + this.#width
    const bytes = this.#inputBytes
    const low = bytes - 1
    const step = this.#channels === 1 ? 0 : bytes
    const scale = this.#maximum / 65535
    for (let i = start; i < end; i++, offset += this.#channels * bytes) {
      y[i] = Math.round(readSample16(source, offset + step, low) * scale)
      u[i] = Math.round(readSample16(source, offset + 2 * step, low) * scale)
      v[i] = Math.round(readSample16(source, offset, low) * scale)
    }
    if (this.#channels === 4) {
      let a = offset - this.#width * 4 * bytes + 3 * bytes
      for (let i = start; i < end; i++, a += 4 * bytes) {
        const alpha = Math.round(readSample16(source, a, low) * scale)
        if (alpha !== this.#maximum) this.#writeAlpha(i, alpha)
      }
    }
    y.fill(y[end - 1] ?? 0, end, start + yStride)
    u.fill(u[end - 1] ?? 0, end, start + yStride)
    v.fill(v[end - 1] ?? 0, end, start + yStride)
    this.#alpha?.fill(this.#alpha[end - 1] ?? this.#maximum, end, start + yStride)
  }

  #appendHighYuv(source: Uint8Array, offset: number): void {
    const { y, yStride } = this.#planes
    const start =
      (this.#receivedRows - this.#bandTop + (this.#lossy ? 1 : this.#bandTop ? 8 : 0)) * yStride
    const alphaOffset = this.#alphaQuantizer ? start : this.#exactRowOffset()
    const bytes = this.#inputBytes
    const low = bytes - 1
    const step = this.#channels === 1 ? 0 : bytes
    const scale = this.#maximum / 65535
    if (!this.#planes.chromaStride) {
      for (let x = 0; x < this.#width; x++, offset += bytes)
        y[start + x] = Math.round(readSample16(source, offset, low) * scale)
      y.fill(y[start + this.#width - 1] ?? 0, start + this.#width, start + yStride)
      return
    }
    const midpoint = (this.#maximum + 1) >> 1
    const { kr, kg, kb, cb, cr } = this.#matrix
    for (let x = 0; x < this.#width; x++, offset += this.#channels * bytes) {
      let red = readSample16(source, offset, low)
      let green = readSample16(source, offset + step, low)
      let blue = readSample16(source, offset + 2 * step, low)
      if (this.#channels === 4) {
        const alpha = readSample16(source, offset + 3 * bytes, low)
        if (this.#background) {
          const inverse = (65535 - alpha) * 257
          red = (red * alpha + this.#background[0] * inverse) / 65535
          green = (green * alpha + this.#background[1] * inverse) / 65535
          blue = (blue * alpha + this.#background[2] * inverse) / 65535
        } else {
          const sample = Math.round(alpha * scale)
          if (sample !== this.#maximum) this.#writeAlpha(alphaOffset + x, sample)
        }
      }
      const luma = kr * red + kg * green + kb * blue
      y[start + x] = Math.round(luma * scale)
      const chroma = x >> 1
      this.#chromaSumU[chroma] =
        (this.#chromaSumU[chroma] ?? 0) + midpoint + ((blue - luma) * scale) / cb
      this.#chromaSumV[chroma] =
        (this.#chromaSumV[chroma] ?? 0) + midpoint + ((red - luma) * scale) / cr
      this.#chromaCounts[chroma] = (this.#chromaCounts[chroma] ?? 0) + 1
    }
    y.fill(y[start + this.#width - 1] ?? 0, start + this.#width, start + yStride)
    this.#alpha?.fill(
      this.#alpha[alphaOffset + this.#width - 1] ?? this.#maximum,
      alphaOffset + this.#width,
      alphaOffset + yStride,
    )
    if ((this.#receivedRows & 1) === 1) this.#flushChromaRow()
  }

  #appendHigh444(source: Uint8Array, offset: number): void {
    const { y, u, v, yStride } = this.#planes
    const start = (this.#receivedRows - this.#bandTop + 1) * yStride
    const alphaOffset = this.#alphaQuantizer ? start : this.#exactRowOffset()
    const bytes = this.#inputBytes
    const low = bytes - 1
    const scale = this.#maximum / 65535
    const midpoint = (this.#maximum + 1) >> 1
    const { kr, kg, kb, cb, cr } = this.#matrix
    for (let x = 0; x < this.#width; x++, offset += this.#channels * bytes) {
      let red = readSample16(source, offset, low)
      let green = readSample16(source, offset + bytes, low)
      let blue = readSample16(source, offset + 2 * bytes, low)
      if (this.#channels === 4) {
        const alpha = readSample16(source, offset + 3 * bytes, low)
        if (this.#background) {
          const inverse = (65535 - alpha) * 257
          red = (red * alpha + this.#background[0] * inverse) / 65535
          green = (green * alpha + this.#background[1] * inverse) / 65535
          blue = (blue * alpha + this.#background[2] * inverse) / 65535
        } else {
          const sample = Math.round(alpha * scale)
          if (sample !== this.#maximum) this.#writeAlpha(alphaOffset + x, sample)
        }
      }
      const luma = kr * red + kg * green + kb * blue
      y[start + x] = Math.round(luma * scale)
      u[start + x] = Math.min(this.#maximum, Math.round(midpoint + ((blue - luma) * scale) / cb))
      v[start + x] = Math.min(this.#maximum, Math.round(midpoint + ((red - luma) * scale) / cr))
    }
    const end = start + this.#width
    y.fill(y[end - 1] ?? 0, end, start + yStride)
    u.fill(u[end - 1] ?? 0, end, start + yStride)
    v.fill(v[end - 1] ?? 0, end, start + yStride)
    this.#alpha?.fill(
      this.#alpha[alphaOffset + this.#width - 1] ?? this.#maximum,
      alphaOffset + this.#width,
      alphaOffset + yStride,
    )
  }

  #appendRow(source: Uint8Array, sourceOffset: number): void {
    const yOffset =
      (this.#receivedRows - this.#bandTop + (this.#lossy ? 1 : this.#bandTop ? 8 : 0)) *
      this.#planes.yStride
    if (this.#planes.chromaStride === 0) {
      this.#planes.y.set(source.subarray(sourceOffset, sourceOffset + this.#width), yOffset)
      this.#planes.y.fill(
        this.#planes.y[yOffset + this.#width - 1] ?? 0,
        yOffset + this.#width,
        yOffset + this.#planes.yStride,
      )
      return
    }
    const { kr, kg, kb, cb, cr } = this.#matrix
    const alphaOffset = this.#alphaQuantizer ? yOffset : this.#exactRowOffset()
    for (let x = 0; x < this.#width; x += 1) {
      const pixel = sourceOffset + x * this.#channels
      let red: number
      let green: number
      let blue: number
      if (this.#format === 'gray8') {
        red = source[pixel] ?? 0
        green = red
        blue = red
      } else {
        red = source[pixel] ?? 0
        green = source[pixel + 1] ?? 0
        blue = source[pixel + 2] ?? 0
        if (this.#format === 'rgba8') {
          const alpha = source[pixel + 3] ?? 0
          if (this.#background) {
            const inverse = 255 - alpha
            red = Math.round((red * alpha + this.#background[0] * inverse) / 255)
            green = Math.round((green * alpha + this.#background[1] * inverse) / 255)
            blue = Math.round((blue * alpha + this.#background[2] * inverse) / 255)
          } else if (alpha !== 255) {
            this.#writeAlpha(alphaOffset + x, alpha)
          }
        }
      }
      const luma = kr * red + kg * green + kb * blue
      this.#planes.y[yOffset + x] = Math.max(0, Math.min(255, Math.round(luma)))
      const chroma = x >> 1
      this.#chromaSumU[chroma] = (this.#chromaSumU[chroma] ?? 0) + 128 + (blue - luma) / cb
      this.#chromaSumV[chroma] = (this.#chromaSumV[chroma] ?? 0) + 128 + (red - luma) / cr
      this.#chromaCounts[chroma] = (this.#chromaCounts[chroma] ?? 0) + 1
    }
    this.#alpha?.fill(
      this.#alpha[alphaOffset + this.#width - 1] ?? 255,
      alphaOffset + this.#width,
      alphaOffset + this.#planes.yStride,
    )
    const last = this.#planes.y[yOffset + this.#width - 1] ?? 0
    this.#planes.y.fill(last, yOffset + this.#width, yOffset + this.#planes.yStride)
    if ((this.#receivedRows & 1) === 1) this.#flushChromaRow()
  }

  #append444(source: Uint8Array, offset: number): void {
    const { y, u, v, yStride } = this.#planes
    const start = (this.#receivedRows - this.#bandTop + 1) * yStride
    const alphaStart = this.#alphaQuantizer ? start : this.#exactRowOffset()
    const end = start + this.#width
    for (let i = start; i < end; i++, offset += this.#channels) {
      let red = source[offset] ?? 0
      let green = source[offset + 1] ?? 0
      let blue = source[offset + 2] ?? 0
      if (this.#channels === 4) {
        const alpha = source[offset + 3] ?? 0
        if (this.#background) {
          const inverse = 255 - alpha
          red = Math.round((red * alpha + this.#background[0] * inverse) / 255)
          green = Math.round((green * alpha + this.#background[1] * inverse) / 255)
          blue = Math.round((blue * alpha + this.#background[2] * inverse) / 255)
        } else if (alpha !== 255) this.#writeAlpha(alphaStart + i - start, alpha)
      }
      const luma = 0.2126 * red + 0.7152 * green + 0.0722 * blue
      y[i] = Math.round(luma)
      u[i] = Math.min(255, Math.round(128 + (blue - luma) / 1.8556))
      v[i] = Math.min(255, Math.round(128 + (red - luma) / 1.5748))
    }
    y.fill(y[end - 1] ?? 0, end, start + yStride)
    u.fill(u[end - 1] ?? 0, end, start + yStride)
    v.fill(v[end - 1] ?? 0, end, start + yStride)
    this.#alpha?.fill(
      this.#alpha[alphaStart + this.#width - 1] ?? 255,
      alphaStart + this.#width,
      alphaStart + yStride,
    )
  }

  #appendRgb(source: Uint8Array, offset: number): void {
    const { y, u, v, yStride } = this.#planes
    const start = this.#exactRowOffset()
    const end = start + this.#width
    const step = this.#channels === 1 ? 0 : 1
    for (let i = start; i < end; i++, offset += this.#channels) {
      // AV1's identity matrix stores the components in G, B, R order.
      y[i] = source[offset + step] ?? 0
      u[i] = source[offset + 2 * step] ?? 0
      v[i] = source[offset] ?? 0
    }
    if (this.#channels === 4) {
      let a = offset - this.#width * 4 + 3
      for (let i = start; i < end; i++, a += 4) {
        const alpha = source[a] ?? 0
        if (alpha !== 255) this.#writeAlpha(i, alpha)
      }
    }
    y.fill(y[end - 1] ?? 0, end, start + yStride)
    u.fill(u[end - 1] ?? 0, end, start + yStride)
    v.fill(v[end - 1] ?? 0, end, start + yStride)
    this.#alpha?.fill(this.#alpha[end - 1] ?? 255, end, start + yStride)
  }

  #exactRowOffset(): number {
    return (this.#receivedRows - this.#bandTop + (this.#bandTop ? 4 : 0)) * this.#planes.yStride
  }

  #finishBand(): void {
    const rows = this.#receivedRows - this.#bandTop
    const padded = Math.ceil(rows / 8) * 8
    if (this.#lossyBand) this.#finishLossyBand(this.#lossyBand, padded)
    const { y, u, v, yStride, chromaStride } = this.#planes
    if (padded > rows) {
      if (this.#lossless) {
        const rgb = this.#color.fullChroma
        const end = rows + (this.#bandTop ? (rgb ? 4 : 8) : 0)
        padLastRow(y, yStride, end, padded - rows)
        const uvEnd = rgb ? end : (end + 1) >> 1
        const uvPadding = rgb ? padded - rows : (padded - rows) >> 1
        padLastRow(u, chromaStride, uvEnd, uvPadding)
        padLastRow(v, chromaStride, uvEnd, uvPadding)
      }
      if (this.#alpha && this.#exactAlpha)
        padLastRow(this.#alpha, yStride, rows + (this.#bandTop ? 4 : 0), padded - rows)
    }
    this.#lossless?.encodeBand(this.#bandTop, padded)
    if (this.#exactAlpha) {
      const tile = this.#alphaWorker ?? this.#exactAlpha
      tile.encodeBand(this.#bandTop, padded)
      this.#alpha?.fill(this.#maximum, 4 * yStride)
    }
    this.#bandTop += rows
  }

  async #startExactAlpha(alpha: SamplePlane): Promise<void> {
    const yStride = this.#planes.yStride
    const midpoint = (this.#maximum + 1) >> 1
    const predict = this.#lossless !== undefined && !!this.#color.fullChroma
    this.#exactAlpha = this.#makeTile(
      {
        y: alpha,
        u: new Uint8Array(0),
        v: new Uint8Array(0),
        yStride,
        yHeight: alpha.length / yStride,
        chromaStride: 0,
        chromaHeight: 0,
      },
      await loadEncoderCdfs(0),
      midpoint,
      predict,
    )
    const bytes = this.#paddedHeight * yStride * alpha.BYTES_PER_ELEMENT
    if (
      this.#parallel?.createAvifAlphaWorker &&
      this.#width * this.#height >= 2_000_000 &&
      bytes <= 16 * 1024 * 1024 &&
      5 * bytes <= this.#maxDecodedBytes
    ) {
      try {
        this.#alphaWorker = await this.#parallel.createAvifAlphaWorker(
          { yStride, paddedHeight: this.#paddedHeight, midpoint, predict },
          alpha,
          this.#exactAlpha,
        )
      } catch {
        // No input was consumed by a worker. The local tile is ready.
      }
    }
    if (!this.#bandTop) return
    // Save the first nonopaque row while replaying earlier opaque bands.
    const offset = this.#exactRowOffset()
    const first = alpha.slice(offset, offset + yStride)
    alpha.fill(this.#maximum, offset, offset + yStride)
    const tile = this.#alphaWorker ?? this.#exactAlpha
    for (let top = 0; top < this.#bandTop; top += 64) tile.encodeBand(top, 64)
    alpha.set(first, offset)
  }

  #writeAlpha(offset: number, value: number): void {
    const alpha = this.#alpha ?? this.#initializeAlpha()
    alpha[offset] = value
  }

  #initializeAlpha(): SamplePlane {
    // Reserve four samples per padded pixel when encoding alpha.
    // The new plane starts opaque because all preceding samples were opaque.
    const planeBytes = this.#planes.yStride * this.#paddedHeight
    const workingBytes = planeBytes * (this.#maximum > 255 ? 8 : 4)
    if (workingBytes > this.#maxDecodedBytes) {
      throw limitExceeded(
        `AVIF alpha encoder working set is ${workingBytes} bytes; maxDecodedBytes is ${this.#maxDecodedBytes}`,
      )
    }
    const stride = this.#planes.yStride
    const Plane = this.#maximum > 255 ? Uint16Array : Uint8Array
    if (this.#createAlphaTile) {
      this.#alpha = new Plane(this.#planes.y.length).fill(this.#maximum)
      this.#alphaBand = {
        y: this.#alpha,
        u: new Uint8Array(0),
        v: new Uint8Array(0),
        yStride: stride,
        chromaStride: 0,
      }
      this.#alphaTile = this.#createAlphaTile()
      // Earlier bands were opaque. Recreate them with the same bounded
      // buffer when the first nonopaque sample arrives late in the frame.
      for (let top = 0; top < this.#bandTop; top += 64) this.#encodeAlphaBand(top, 64)
    } else {
      this.#alpha = new Plane(stride * Math.min(68, this.#paddedHeight)).fill(this.#maximum)
    }
    return this.#alpha
  }

  #encodeAlphaBand(top: number, rows: number): void {
    const band = this.#alphaBand
    if (!band || !this.#alphaTile) return
    this.#alphaTile.encodeBand(band, top, rows)
    band.y.copyWithin(0, rows * band.yStride, (rows + 1) * band.yStride)
    band.y.fill(this.#maximum, band.yStride)
  }

  #flushChromaRow(): void {
    const offset =
      (this.#chromaRows - (this.#bandTop >> 1) + (this.#lossy ? 1 : this.#bandTop ? 4 : 0)) *
      this.#planes.chromaStride
    const width = Math.ceil(this.#width / 2)
    for (let x = 0; x < width; x += 1) {
      const count = this.#chromaCounts[x] ?? 0
      if (count === 0) throw invalidInput('AVIF chroma accumulator is empty')
      this.#planes.u[offset + x] = Math.max(
        0,
        Math.min(this.#maximum, Math.round((this.#chromaSumU[x] ?? 0) / count)),
      )
      this.#planes.v[offset + x] = Math.max(
        0,
        Math.min(this.#maximum, Math.round((this.#chromaSumV[x] ?? 0) / count)),
      )
    }
    const lastU = this.#planes.u[offset + width - 1] ?? 128
    const lastV = this.#planes.v[offset + width - 1] ?? 128
    this.#planes.u.fill(lastU, offset + width, offset + this.#planes.chromaStride)
    this.#planes.v.fill(lastV, offset + width, offset + this.#planes.chromaStride)
    this.#chromaSumU.fill(0)
    this.#chromaSumV.fill(0)
    this.#chromaCounts.fill(0)
    this.#chromaRows += 1
  }

  #finishLossyBand(planes: Av1EncodeBand, rows: number): void {
    const valid = Math.min(this.#height - this.#bandTop, rows)
    const pad = (data: SamplePlane, stride: number, count: number, padded: number): void => {
      for (let row = count + 1; row <= padded; row++)
        data.copyWithin(row * stride, count * stride, (count + 1) * stride)
    }
    pad(planes.y, planes.yStride, valid, rows)
    const uvRows = this.#color.fullChroma ? rows : rows >> 1
    if (planes.chromaStride) {
      const uvValid = this.#color.fullChroma ? valid : (valid + 1) >> 1
      pad(planes.u, planes.chromaStride, uvValid, uvRows)
      pad(planes.v, planes.chromaStride, uvValid, uvRows)
    }
    if (this.#alphaBand) {
      pad(this.#alphaBand.y, planes.yStride, valid, rows)
      this.#encodeAlphaBand(this.#bandTop, rows)
    }
    this.#lossy?.encodeBand(planes, this.#bandTop, rows)
    planes.y.copyWithin(0, rows * planes.yStride, (rows + 1) * planes.yStride)
    const chromaEnd = uvRows * planes.chromaStride
    planes.u.copyWithin(0, chromaEnd, chromaEnd + planes.chromaStride)
    planes.v.copyWithin(0, chromaEnd, chromaEnd + planes.chromaStride)
  }
}

const createEncoder = async (
  output: AvifOutput,
  request: EncodeRequest,
  options: Readonly<AvifEncodeOptions>,
  color: Readonly<AvifInternalColorConfiguration> = defaultColorConfiguration,
  prediction?: AvifInterFrame,
): Promise<AvifEncoder> => {
  const lossy420 =
    !options.lossless &&
    (options.bitDepth ?? 8) === 8 &&
    options.chromaSubsampling !== '444' &&
    (request.pixelFormat === 'rgb8' || request.pixelFormat === 'rgba8')
  const balanced = lossy420 && (!prediction || prediction.isKey)
  const q = options.lossless ? 0 : quantizerForQuality(options.quality ?? 72, balanced)
  const alphaDefaults =
    q &&
    options.alpha !== undefined &&
    (request.pixelFormat === 'rgba8' || request.pixelFormat === 'rgba16') &&
    options.background === undefined
      ? await loadEncoderCdfs(quantizerContext(quantizerForQuality(options.alpha)))
      : undefined
  return new AvifEncoder(
    output,
    request,
    options,
    q,
    balanced,
    await loadEncoderCdfs(quantizerContext(q)),
    alphaDefaults,
    lossy420 && color === defaultColorConfiguration ? bt601ColorConfiguration : color,
    prediction,
  )
}

/** Writes a single sample without a still-image container. */
export const createAvifFrameEncoder = async (
  request: EncodeRequest,
  mode: AvifFrameMode = 'animation',
  prediction?: AvifInterFrame,
  color: Readonly<AvifInternalColorConfiguration> = defaultColorConfiguration,
): Promise<AvifFrameEncoder> =>
  createEncoder(mode, request, resolveAvifEncodeOptions(request.options), color, prediction)

export const createAvifEncoder = async (
  sink: ImageSink,
  request: EncodeRequest,
): Promise<ImageEncoder> => createEncoder(sink, request, resolveAvifEncodeOptions(request.options))

export const createAvifEncoderWithColorConfiguration = async (
  sink: ImageSink,
  request: EncodeRequest,
  color: Readonly<AvifInternalColorConfiguration>,
): Promise<ImageEncoder> =>
  createEncoder(
    sink,
    request,
    { lossless: true, ...resolveAvifEncodeOptions(request.options) },
    Object.freeze({ ...color }),
  )

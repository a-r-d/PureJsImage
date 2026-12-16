import { throwIfAborted } from '../abort.ts'
import {
  type AvifInternalColorConfiguration,
  ascii,
  avifColorProperty,
  avifConfiguration,
  box,
  concatenate,
  createAvifFrameEncoder,
  type EncodedAvifFrame,
  fullBox,
} from '../codecs/avif-encode.ts'
import type { PixelColorSemantics } from '../color.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'
import type { EvidenceContext } from '../evidence.ts'
import type { ImageSink } from '../sink.ts'
import { encodeAvifToneMap } from '../gain-map-iso.ts'
import type { HdrMaterializationBudget, MaterializationReservation } from './materialization.ts'
import { gainMapLinearOutputSemantics } from './math.ts'
import {
  type GainMapRaster8,
  type GainMapTransformedRasters,
  gainMapMaterializationBudget,
} from './transform.ts'

export interface GainMapAvifEncodeOptions {
  readonly maxOutputBytes?: number
  readonly maxMaterializedBytes?: number
  readonly signal?: AbortSignal
  readonly evidence?: EvidenceContext
}

const bytes32 = (value: number): Uint8Array => {
  if (!Number.isSafeInteger(value) || value < 0 || value > 0xffff_ffff) {
    throw limitExceeded('Gain-map AVIF value exceeds 32 bits')
  }
  return Uint8Array.of(value >>> 24, value >>> 16, value >>> 8, value)
}

type CodedItem = EncodedAvifFrame & { readonly reservation: MaterializationReservation }

const encodeItem = async (
  raster: GainMapRaster8,
  signal: AbortSignal | undefined,
  budget: HdrMaterializationBudget,
  maximum: number,
  color: AvifInternalColorConfiguration,
): Promise<CodedItem> => {
  const pixelFormat = raster.channels === 1 ? 'gray8' : raster.channels === 3 ? 'rgb8' : 'rgba8'
  const encoder = await createAvifFrameEncoder(
    {
      width: raster.width,
      height: raster.height,
      pixelFormat,
      options: { lossless: raster.channels === 1 ? true : 'rgb' },
      ...(signal === undefined ? {} : { signal }),
    },
    'still',
    undefined,
    color,
  )
  try {
    await encoder.write({
      x: 0,
      y: 0,
      width: raster.width,
      height: raster.height,
      stride: raster.width * raster.channels,
      format: pixelFormat,
      data: raster.data,
    })
    const frame = await encoder.finishFrame()
    const bytes = frame.color.bytes.byteLength + (frame.alpha?.bytes.byteLength ?? 0)
    return { ...frame, reservation: budget.reserve(bytes, maximum, 'encoded-artifact') }
  } catch (error) {
    await encoder.abort(error)
    throw error
  }
}

const colorConfiguration = (color: PixelColorSemantics): AvifInternalColorConfiguration => {
  const transfer = color.transfer.kind
  const transferCharacteristics =
    transfer === 'srgb'
      ? 13
      : transfer === 'linear'
        ? 8
        : transfer === 'pq'
          ? 16
          : transfer === 'hlg'
            ? 18
            : undefined
  if (transferCharacteristics === undefined) {
    throw unsupportedOperation('Gain-map AVIF output requires sRGB, linear, PQ or HLG transfer')
  }
  return {
    colorPrimaries: color.primaries === 'display-p3' ? 12 : 1,
    transferCharacteristics,
    matrixCoefficients: 0,
    fullRange: true,
  }
}

const validateRasters = ({ base, gainMap, metadata }: GainMapTransformedRasters): void => {
  if (metadata.orientation !== 1) {
    throw unsupportedOperation(
      'Gain-map AVIF output requires autoOrient() when source orientation is pending',
    )
  }
  gainMapLinearOutputSemantics(metadata)
  if (metadata.baseColor.alpha !== 'none' && metadata.baseColor.alpha !== 'straight') {
    throw unsupportedOperation('Gain-map AVIF output requires straight alpha')
  }
  if (
    base.channels !== (metadata.baseColor.alpha === 'none' ? 3 : 4) ||
    gainMap.channels !== metadata.channelCount ||
    base.width !== metadata.baseDimensions.width ||
    base.height !== metadata.baseDimensions.height ||
    gainMap.width !== metadata.gainMapDimensions.width ||
    gainMap.height !== metadata.gainMapDimensions.height ||
    base.data.byteLength !== base.width * base.height * base.channels ||
    gainMap.data.byteLength !== gainMap.width * gainMap.height * gainMap.channels
  ) {
    throw invalidInput('Gain-map AVIF raster dimensions and channels must match the metadata')
  }
}

const itemInfo = (id: number, type: string, name: string): Uint8Array =>
  fullBox(
    'infe',
    concatenate([Uint8Array.of(id >>> 8, id, 0, 0), ascii(type), ascii(name), Uint8Array.of(0)]),
    2,
  )

const itemLocation = (id: number, offset: number, length: number): Uint8Array =>
  concatenate([Uint8Array.of(id >>> 8, id, 0, 0, 0, 1), bytes32(offset), bytes32(length)])

const ispe = (width: number, height: number): Uint8Array =>
  fullBox('ispe', concatenate([bytes32(width), bytes32(height)]))

const pixi = (channels: number): Uint8Array =>
  fullBox('pixi', Uint8Array.of(channels, ...Array.from({ length: channels }, () => 8)))

const association = (itemId: number, properties: readonly number[]): Uint8Array =>
  Uint8Array.of(itemId >>> 8, itemId, properties.length, ...properties)

const metadataBox = (
  rasters: GainMapTransformedRasters,
  mediaStart: number,
  alternate: AvifInternalColorConfiguration,
  base: CodedItem,
  gainMap: CodedItem,
  toneMap: Uint8Array,
): Uint8Array => {
  const { alpha } = base
  const count = alpha ? 4 : 3
  const gainStart = mediaStart + base.color.bytes.byteLength
  const toneStart = gainStart + gainMap.color.bytes.byteLength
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
  const primary = fullBox('pitm', Uint8Array.of(0, 1))
  const info = fullBox(
    'iinf',
    concatenate([
      Uint8Array.of(0, count),
      itemInfo(1, 'av01', 'Base'),
      itemInfo(2, 'av01', 'GainMap'),
      itemInfo(3, 'tmap', 'ToneMap'),
      ...(alpha ? [itemInfo(4, 'av01', 'Alpha')] : []),
    ]),
  )
  const locations = fullBox(
    'iloc',
    concatenate([
      Uint8Array.of(0x44, 0, 0, count),
      itemLocation(1, mediaStart, base.color.bytes.byteLength),
      itemLocation(2, gainStart, gainMap.color.bytes.byteLength),
      itemLocation(3, toneStart, toneMap.byteLength),
      ...(alpha ? [itemLocation(4, toneStart + toneMap.byteLength, alpha.bytes.byteLength)] : []),
    ]),
  )
  const properties = box(
    'iprp',
    box(
      'ipco',
      ispe(rasters.base.width, rasters.base.height),
      pixi(3),
      avifConfiguration(base.colorConfiguration, base.color.level, base.monochrome),
      avifColorProperty(base.colorConfiguration),
      ispe(rasters.gainMap.width, rasters.gainMap.height),
      pixi(3),
      avifConfiguration(gainMap.colorConfiguration, gainMap.color.level, gainMap.monochrome),
      avifColorProperty(gainMap.colorConfiguration),
      ispe(rasters.base.width, rasters.base.height),
      avifColorProperty(alternate),
      ...(alpha
        ? [
            pixi(1),
            avifConfiguration(base.colorConfiguration, alpha.level, true),
            fullBox('auxC', ascii('urn:mpeg:mpegB:cicp:systems:auxiliary:alpha\0')),
          ]
        : []),
    ),
    fullBox(
      'ipma',
      concatenate([
        bytes32(count),
        association(1, [1, 2, 0x83, 4]),
        association(2, [5, 6, 0x87, 8]),
        association(3, [9, 10]),
        ...(alpha ? [association(4, [1, 11, 0x8c, 0x8d])] : []),
      ]),
    ),
  )
  const references = fullBox(
    'iref',
    concatenate([
      box('dimg', Uint8Array.of(0, 3, 0, 2, 0, 1, 0, 2)),
      ...(alpha ? [box('auxl', Uint8Array.of(0, 4, 0, 1, 0, 1))] : []),
    ]),
  )
  const groups = box(
    'grpl',
    fullBox('altr', concatenate([bytes32(1), bytes32(2), bytes32(3), bytes32(1)])),
  )
  return fullBox(
    'meta',
    concatenate([handler, primary, locations, info, properties, references, groups]),
  )
}

const encodeGainMapAvif = async <T>(
  rasters: GainMapTransformedRasters,
  options: Readonly<GainMapAvifEncodeOptions>,
  emit: (
    chunks: readonly Uint8Array[],
    outputBytes: number,
    budget: HdrMaterializationBudget,
    maximum: number,
  ) => Promise<T>,
): Promise<T> => {
  const containerEvidence = options.evidence?.child('AVIF container assembly')
  containerEvidence?.operation({ operationId: 'hdr-avif-container', phase: 'start' })
  throwIfAborted(options.signal)
  const outputMaximum = options.maxOutputBytes ?? 256 * 1024 * 1024
  if (!Number.isSafeInteger(outputMaximum) || outputMaximum < 1) {
    throw invalidInput('Gain-map AVIF maxOutputBytes must be a positive safe integer')
  }
  validateRasters(rasters)
  const toneMap = encodeAvifToneMap(rasters.metadata)
  const alternate = colorConfiguration(rasters.metadata.alternateColor)
  const maximum = options.maxMaterializedBytes ?? 256 * 1024 * 1024
  const budget = gainMapMaterializationBudget(rasters, maximum)
  const effectiveMaximum = Math.min(maximum, budget.maximum)
  const codedEvidence = options.evidence?.child('AVIF coded-item assembly')
  codedEvidence?.operation({ operationId: 'hdr-avif-coded-items', phase: 'start' })
  const base = await encodeItem(
    rasters.base,
    options.signal,
    budget,
    effectiveMaximum,
    colorConfiguration(rasters.metadata.baseColor),
  )
  let gainMap: CodedItem
  try {
    gainMap = await encodeItem(rasters.gainMap, options.signal, budget, effectiveMaximum, {
      colorPrimaries: 2,
      transferCharacteristics: 2,
      matrixCoefficients: rasters.gainMap.channels === 1 ? 1 : 0,
      fullRange: true,
    })
  } catch (error) {
    base.reservation.release()
    throw error
  }
  try {
    codedEvidence?.operation({ operationId: 'hdr-avif-coded-items', phase: 'complete' })
    const gainMapFileType = box('ftyp', ascii('avif'), bytes32(0), ascii('avifmif1miaftmap'))
    const provisional = metadataBox(rasters, 0, alternate, base, gainMap, toneMap)
    const mediaStart = gainMapFileType.byteLength + provisional.byteLength + 8
    const metadata = metadataBox(rasters, mediaStart, alternate, base, gainMap, toneMap)
    const media = [base.color.bytes, gainMap.color.bytes, toneMap]
    if (base.alpha) media.push(base.alpha.bytes)
    const mediaBytes = media.reduce((sum, bytes) => sum + bytes.byteLength, 0)
    const outputBytes = mediaStart + mediaBytes
    if (outputBytes > outputMaximum) {
      throw limitExceeded('Gain-map AVIF output exceeds maxOutputBytes')
    }
    throwIfAborted(options.signal)
    const chunks = [gainMapFileType, metadata, bytes32(8 + mediaBytes), ascii('mdat'), ...media]
    const result = await emit(chunks, outputBytes, budget, effectiveMaximum)
    containerEvidence?.operation({ operationId: 'hdr-avif-container', phase: 'complete' })
    return result
  } finally {
    base.reservation.release()
    gainMap.reservation.release()
  }
}

export const writeGainMapAvif = async (
  sink: ImageSink,
  rasters: GainMapTransformedRasters,
  options: Readonly<GainMapAvifEncodeOptions> = {},
): Promise<void> => {
  try {
    await encodeGainMapAvif(rasters, options, async (chunks) => {
      for (const chunk of chunks) {
        throwIfAborted(options.signal)
        await sink.write(chunk)
      }
      await sink.close()
    })
  } catch (error) {
    await sink.abort(error)
    throw error
  }
}

export const assembleGainMapAvif = async (
  rasters: GainMapTransformedRasters,
  options: Readonly<GainMapAvifEncodeOptions> = {},
): Promise<Uint8Array> =>
  encodeGainMapAvif(rasters, options, async (chunks, bytes, budget, maximum) => {
    const output = budget.reserve(bytes, maximum, 'final-output')
    try {
      return concatenate(chunks)
    } finally {
      output.release()
    }
  })

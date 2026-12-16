import { limitExceeded, unsupportedOperation } from '../errors.ts'
import { parseIsoGainMapMetadata } from '../gain-map-iso.ts'
import { gainMapDimensionsAreCompatible } from '../gain-map-math.ts'
import { type ImageSource, readExactly } from '../source.ts'
import { ascii } from './helpers.ts'
import { type JpegXlBoxSummary, jpegXlRawSignature } from './jpegxl-container.ts'
import { invalidJpegXlInput } from './jpegxl-errors.ts'
import {
  type InspectJpegXlOptions,
  inspectJpegXl,
  type JpegXlInspection,
} from './jpegxl-inspect.ts'
import { resolveJpegXlLimits } from './jpegxl-limits.ts'

export const findGainMap = async (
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

export const validatePair = (base: JpegXlInspection, map: JpegXlInspection): void => {
  if (base.imageKind !== 'static' || map.imageKind !== 'static')
    throw unsupportedOperation('JPEG XL gain maps require still images')
  if (base.orientation !== map.orientation)
    throw unsupportedOperation('JPEG XL gain map orientation must match the base')
  if (!gainMapDimensionsAreCompatible(base, map))
    throw invalidJpegXlInput('gain map and base aspect ratios differ')
  if (map.extraChannels !== 0 || map.level === 10 || map.exponentBits !== 0 || map.bitDepth > 16)
    throw unsupportedOperation('JPEG XL gain maps require a gray or RGB Level 5 codestream')
}

export const readBundle = async (
  source: ImageSource,
  base: JpegXlInspection,
  options: Readonly<InspectJpegXlOptions>,
  maxBytes = Number.MAX_SAFE_INTEGER,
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
  if (box.payloadBytes > maxBytes) throw limitExceeded('JPEG XL gain map exceeds maxWorkingBytes')
  const header = new Uint8Array(8 + size)
  new DataView(header.buffer).setUint16(1, size)
  header.set(fields, 3)
  const raw = await readExactly(source, offset + 8 + size, bytes, options)
  if (raw[0] !== jpegXlRawSignature[0] || raw[1] !== jpegXlRawSignature[1])
    throw invalidJpegXlInput('jhgm requires a raw JPEG XL codestream')
  const codestream = Uint8Array.from(raw)
  const map = await inspectJpegXl(codestream, options)
  validatePair(base, map)
  return { codestream, metadata, map, header }
}

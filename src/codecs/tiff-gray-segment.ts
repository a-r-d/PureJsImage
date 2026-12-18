import { invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'
import type { ImageLimits } from '../limits.ts'
import type { TiffDocumentOptions } from '../tiff/types.ts'
import { decodeJpeg2000NativeGrayFrame } from './jpeg2000-native.ts'

// Return native codes in little-endian order, without a display color conversion.
export async function decodeTiffGraySegment(
  encoded: Uint8Array,
  jpegXl: boolean,
  width: number,
  height: number,
  depth: number,
  limits: ImageLimits,
  openSequence: TiffDocumentOptions['openJpegXlSequence'],
): Promise<Uint8Array> {
  const pixels = width * height
  if (pixels > 16_777_216 || pixels * 16 > limits.maxDecodedBytes)
    throw limitExceeded('TIFF grayscale codestream exceeds the segment working limit')
  const bounded = { ...limits, maxWidth: width, maxHeight: height, maxPixels: pixels, maxFrames: 1 }
  if (!jpegXl) {
    // Reject irreversible or quantized coding before any packet or tile work.
    const frame = decodeJpeg2000NativeGrayFrame(encoded, {
      ...bounded,
      requireBitPreserving: 'TIFF JPEG 2000 requires complete reversible coding',
    })
    if (
      frame.width !== width ||
      frame.height !== height ||
      frame.precision !== depth ||
      frame.signed
    )
      throw invalidInput('JPEG 2000 sample layout disagrees with the TIFF segment')
    return frame.samplesLittleEndian
  }
  if (!openSequence)
    throw unsupportedOperation('TIFF JPEG XL requires openJpegXlSequence from purejsimage/jpegxl')
  const sequence = await openSequence(encoded, { limits: bounded, maxDecodedPixels: pixels })
  try {
    // Reject animation, patches and display transforms before reconstructing planes.
    let checked = false
    for await (const h of sequence.headers()) {
      if (
        checked ||
        h.isPreview ||
        h.animation ||
        !h.isLast ||
        h.frameType !== 'regular' ||
        h.encoding !== 'modular' ||
        h.colorTransform !== 'none' ||
        h.upsampling !== 1 ||
        h.frameFlags !== 0 ||
        h.gaborish ||
        h.epfIterations ||
        h.orientation !== 1 ||
        h.frameOriginX !== 0 ||
        h.frameOriginY !== 0 ||
        h.channelCount !== 1 ||
        h.colorChannels !== 1 ||
        h.sampleFormat !== 'unsigned-integer'
      )
        throw unsupportedOperation('TIFF JPEG XL requires a single unfiltered Modular gray frame')
      if (
        h.bitDepth !== depth ||
        h.width !== width ||
        h.height !== height ||
        h.frameWidth !== width ||
        h.frameHeight !== height
      )
        throw invalidInput('JPEG XL sample layout disagrees with the TIFF segment')
      checked = true
    }
    if (!checked) throw invalidInput('Missing TIFF JPEG XL header')
    for await (const layer of sequence.layers()) {
      const samples = layer.planes[0]
      if (
        layer.domain !== 'modular' ||
        !(samples instanceof Int32Array) ||
        samples.length !== pixels
      )
        throw invalidInput('Invalid TIFF JPEG XL plane')
      if (depth === 8) {
        const bytes = new Uint8Array(pixels)
        for (let i = 0; i < pixels; i++) {
          const v = samples[i] ?? -1
          if (v < 0 || v > 255) throw invalidInput('JPEG XL sample outside TIFF range')
          bytes[i] = v
        }
        return bytes
      }
      const bytes = new Uint8Array(pixels * 2)
      for (let i = 0, offset = 0; i < pixels; i++, offset += 2) {
        const v = samples[i] ?? -1
        if (v < 0 || v > 65_535) throw invalidInput('JPEG XL sample outside TIFF range')
        bytes[offset] = v
        bytes[offset + 1] = v >>> 8
      }
      return bytes
    }
    throw invalidInput('Missing TIFF JPEG XL plane')
  } finally {
    await sequence.close()
  }
}

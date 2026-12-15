import type { NodeAPI, NodeDef, NodeMessage } from 'node-red'
import { createImageLibrary, ImageError, MemorySource } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { pngCodec } from 'purejsimage/codecs/png'
import { webpCodec } from 'purejsimage/codecs/webp'
import { encodeToSize } from 'purejsimage/encode-to-size'
import { averageColor } from 'purejsimage/statistics'
import { defaults, wholeNumber } from './settings.ts'

const images = createImageLibrary([jpegCodec, pngCodec, webpCodec])
const actions = ['metadata', 'validate', 'transform', 'compress'] as const
type Action = (typeof actions)[number]
type Settings = NodeDef & Partial<Record<keyof typeof defaults, unknown>>
const mpf = Buffer.from('MPF\0')

function numberSetting(settings: Settings, key: keyof typeof defaults, min = 1, max?: number) {
  const value = wholeNumber(settings[key] ?? defaults[key], min, max)
  if (value === undefined) {
    const range = max ? `between ${min} and ${max}` : `of at least ${min}`
    throw new ImageError('INVALID_INPUT', `${key} must be a whole number ${range}`)
  }
  return value
}

async function run(action: Action, settings: Settings, message: NodeMessage) {
  const { payload } = message
  if (!Buffer.isBuffer(payload)) {
    throw new ImageError('INVALID_INPUT', 'Expected an image Buffer in msg.payload')
  }
  const limits = {
    maxInputBytes: numberSetting(settings, 'maxInputBytes'),
    maxPixels: numberSetting(settings, 'maxPixels'),
    maxFrames: 1,
  }
  const inputBytes = payload.byteLength
  const image = await images.open(payload, { limits, tolerantDecoding: false })
  const metadata = await image.metadata()
  if ((metadata.frames ?? 1) > limits.maxFrames) {
    throw new ImageError('LIMIT_EXCEEDED', 'Expected a single image frame')
  }
  if (metadata.format === 'jpeg') {
    // An MPF directory can be present even when its image count is unreadable.
    const { inspectHdrJpegHeader } = await import('purejsimage/hdr')
    const { applicationSegments } = await inspectHdrJpegHeader(new MemorySource(payload))
    for (const { marker, payload: segment } of applicationSegments) {
      if (marker === 0xe2 && mpf.equals(segment.subarray(0, mpf.length))) {
        throw new ImageError('LIMIT_EXCEEDED', 'Multi-picture JPEG files are unsupported')
      }
    }
  }
  if (action === 'metadata' || action === 'validate') {
    const { width, height, format, mimeType, hasAlpha, orientation } = metadata
    const info = {
      width,
      height,
      format,
      mimeType,
      hasAlpha,
      orientation: orientation ?? 1,
      bytes: inputBytes,
    }
    // averageColor consumes all rows and releases each block without collecting a bitmap.
    message.image =
      action === 'validate'
        ? { ...info, validated: true, averageColor: await averageColor(image.to8Bit()) }
        : info
    return
  }

  let photo = image.autoOrient()
  const fit = action === 'compress' ? 'inside' : (settings.fit ?? defaults.fit)
  if (fit === 'inside' || fit === 'cover') {
    photo = photo.resize({
      width: numberSetting(settings, 'maxWidth'),
      height: numberSetting(settings, 'maxHeight'),
      fit,
      withoutEnlargement: 'clamp',
    })
  } else if (fit !== 'original') {
    throw new ImageError('INVALID_INPUT', 'Expected inside, cover or original for fit')
  }

  const format = settings.format ?? defaults.format
  if (format !== 'jpeg' && format !== 'webp' && !(format === 'png' && action === 'transform')) {
    throw new ImageError('INVALID_INPUT', 'Choose an available output format')
  }
  const quality =
    action === 'transform' && format !== 'png'
      ? numberSetting(settings, 'quality', 1, 100)
      : defaults.quality
  const output =
    format === 'png'
      ? photo.png()
      : format === 'webp'
        ? photo.webp({ quality })
        : photo.jpeg({ quality, background: '#ffffff' })
  const mimeType = output.outputMimeType
  if (action === 'compress') {
    const maxBytes = numberSetting(settings, 'maxBytes')
    const fallbackWidth = numberSetting(settings, 'fallbackWidth', 0)
    const { data, ...info } = await encodeToSize(output, {
      maxBytes,
      minQuality: numberSetting(settings, 'minQuality', 1, quality),
      ...(fallbackWidth && { fallbackWidth }),
    })
    message.payload = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
    message.image = { ...info, mimeType, inputBytes, maxBytes }
  } else {
    const { data, info } = await output.toBuffer({ resolveWithObject: true })
    message.payload = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
    message.image = {
      width: info.width,
      height: info.height,
      format,
      mimeType,
      inputBytes,
      bytes: data.byteLength,
      ...(format !== 'png' && { quality }),
    }
  }
}

export default function register(RED: NodeAPI) {
  for (const action of actions) {
    RED.nodes.registerType(`purejsimage-${action}`, function (settings: Settings) {
      RED.nodes.createNode(this, settings)
      this.on('input', async (message, send, done) => {
        try {
          await run(action, settings, message)
          send(message)
        } catch (error) {
          const reason =
            error instanceof ImageError
              ? `${error.code}: ${error.message}`
              : 'PROCESSING_FAILED: Could not process the image'
          done(new Error(reason))
          return
        }
        done()
      })
    })
  }
}

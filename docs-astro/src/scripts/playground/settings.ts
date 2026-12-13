export const samplePath = '/fixtures/exif/orientation-1.jpg'

export interface Settings {
  width: number
  height: number
  fit: 'cover' | 'contain' | 'inside' | 'fill'
  format: 'jpeg' | 'png'
  quality: number
  x: number
  y: number
}

export const defaults: Settings = {
  width: 240,
  height: 240,
  fit: 'cover',
  format: 'jpeg',
  quality: 82,
  x: 50,
  y: 50,
}

export const limits = {
  maxInputBytes: 12_000_000,
  maxPixels: 16_000_000,
  maxWidth: 8192,
  maxHeight: 8192,
  maxFrames: 1,
}

function integer(value: unknown, name: string, min: number, max: number) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be a whole number from ${min} to ${max}.`)
  }
  return value
}

export function settingsFrom(value: unknown): Settings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Use a JSON object for the settings.')
  }
  if (Object.keys(value).some((key) => !Object.hasOwn(defaults, key))) {
    throw new Error('Only width, height, fit, format, quality, x and y are allowed.')
  }
  const { width, height, fit, format, quality, x, y } = { ...defaults, ...value }
  if (fit !== 'cover' && fit !== 'contain' && fit !== 'inside' && fit !== 'fill') {
    throw new Error('Choose cover, contain, inside or fill for fit.')
  }
  if (format !== 'jpeg' && format !== 'png') throw new Error('Choose jpeg or png for format.')
  return {
    width: integer(width, 'Width', 1, 2048),
    height: integer(height, 'Height', 1, 2048),
    fit,
    format,
    quality: integer(quality, 'Quality', 1, 100),
    x: integer(x, 'X', 0, 100),
    y: integer(y, 'Y', 0, 100),
  }
}

export function settingsFromHash(hash: string) {
  if (hash.length > 180) throw new Error('This settings link is too long.')
  const options = new URLSearchParams(hash.slice(1))
  const values: Record<string, unknown> = {}
  for (const [key, item] of options) {
    if (!Object.hasOwn(defaults, key) || Object.hasOwn(values, key))
      throw new Error('Check this link for unknown or repeated settings.')
    values[key] = /^\d+$/u.test(item) ? Number(item) : item
  }
  return settingsFrom(values)
}

export function settingsLink(settings: Settings) {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(settings)) params.set(key, String(value))
  return new URL(`/playground/#${params}`, location.origin).href
}

export function sourceCode(options: Settings, useSample: boolean) {
  const { width, height, fit, format, quality, x, y } = options
  const source = useSample
    ? `const input = await (await fetch(
  'https://purejsimage.com${samplePath}'
)).blob()`
    : `const picker = document.createElement('input')
picker.type = 'file'
picker.accept = 'image/jpeg,image/png'
document.body.append(picker)
const input = await new Promise(resolve => {
  picker.onchange = () => resolve(picker.files[0])
})
picker.remove()`
  const position = fit === 'cover' ? `\n  position: { x: ${x / 100}, y: ${y / 100} },` : ''
  const encode = format === 'png' ? 'png()' : `jpeg({ quality: ${quality} })`
  return `import { createImageLibrary } from 'purejsimage/browser'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { pngCodec } from 'purejsimage/codecs/png'

${source}

const images = createImageLibrary([jpegCodec, pngCodec])
const limits = ${JSON.stringify(limits, null, 2)}
const image = await images.open(input, { limits })
const resized = image.autoOrient().resize({
  width: ${width},
  height: ${height},
  fit: '${fit}',${position}
})
const blob = await resized.${encode}.toBlob()

const preview = new Image()
preview.src = URL.createObjectURL(blob)
await preview.decode()
document.body.append(preview)
URL.revokeObjectURL(preview.src)`
}

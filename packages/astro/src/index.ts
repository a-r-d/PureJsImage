import type { LocalImageService } from 'astro'
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const library = createImageLibrary([jpegCodec])

// Keep the public declarations independent of Astro's optional integrations.
interface Photo {
  src: string
  width: number
  height: number
  format: string
}

interface RequestOptions {
  src: string | Photo
  [key: string]: unknown
}

export interface JpegServiceOptions {
  readonly images: readonly Photo[]
  readonly widths?: readonly number[]
  readonly quality?: number
  readonly maxHeight?: number
  readonly maxInputBytes?: number
  readonly maxPixels?: number
  /** Change when upgrading the encoder or changing how thumbnails are made. */
  readonly cacheVersion?: string
}

function positive(value: number, name: string) {
  if (!Number.isSafeInteger(value) || value < 1)
    throw new RangeError(`${name} must be a positive integer`)
  return value
}

/** Use as Astro's runtime image service for local JPEG imports on Node.js. */
export function jpegService({
  images,
  widths = [160, 320],
  quality = 80,
  maxHeight = 960,
  maxInputBytes = 12_000_000,
  maxPixels = 24_000_000,
  cacheVersion = '1',
}: JpegServiceOptions) {
  if (!Array.isArray(images) || !images.length) throw new Error('Import at least one JPEG')
  if (!Array.isArray(widths) || !widths.length) throw new Error('Supply at least one width')
  if (positive(quality, 'quality') > 100) throw new RangeError('quality must be at most 100')
  if (typeof cacheVersion !== 'string' || !/^[\w.-]{1,64}$/.test(cacheVersion))
    throw new Error('Invalid cacheVersion')
  positive(maxHeight, 'maxHeight')
  const limits = {
    maxInputBytes: positive(maxInputBytes, 'maxInputBytes'),
    maxPixels: positive(maxPixels, 'maxPixels'),
  }
  const sizes = new Set(widths.map((width) => positive(width, 'width')))
  const sources = new Map<string, { width: number; height: number }>()
  for (const { src, width, height, format } of images) {
    if (
      typeof src !== 'string' ||
      !/^\/_astro\/[\w.-]+\.jpe?g$/i.test(src) ||
      (format !== 'jpg' && format !== 'jpeg')
    )
      throw new Error('Expected a local JPEG import under /_astro/')
    if (positive(width, 'width') * positive(height, 'height') > limits.maxPixels)
      throw new RangeError('JPEG exceeds maxPixels')
    if (sources.has(src)) throw new Error(`Duplicate JPEG import: ${src}`)
    sources.set(src, { width, height })
  }

  function variant(src: string, width: unknown) {
    const source = sources.get(src)
    if (!source || typeof width !== 'number' || !sizes.has(width) || width > source.width) return
    // Match Astro's order of operations at half-pixel boundaries.
    const height = Math.round(width / (source.width / source.height))
    if (height < 1 || height > maxHeight || height > source.height) return
    return { src, width, height, format: 'jpeg', quality } as const
  }

  function query({ src, width, height }: { src: string; width: number; height: number }) {
    return `?${new URLSearchParams({
      href: src,
      w: String(width),
      h: String(height),
      q: String(quality),
      v: cacheVersion,
    })}`
  }

  return {
    getHTMLAttributes({ src, format, quality, layout, ...attributes }: RequestOptions) {
      return attributes
    },
    getRemoteSize() {
      throw new Error('Only local JPEG imports are supported')
    },
    getURL(options: RequestOptions, config: { endpoint: { route: string } }) {
      const target =
        typeof options.src === 'string' ? undefined : variant(options.src.src, options.width)
      if (
        !target ||
        options.height !== target.height ||
        (options.format !== undefined && options.format !== 'jpeg') ||
        (options.quality !== undefined && options.quality !== quality) ||
        options.fit ||
        options.position ||
        options.background ||
        options.widths ||
        options.densities
      )
        throw new Error('Expected a configured JPEG and width with its original aspect ratio')
      return config.endpoint.route + query(target)
    },
    parseURL(url: URL) {
      const target = variant(url.searchParams.get('href') ?? '', Number(url.searchParams.get('w')))
      // Exact comparison rejects extra fields, duplicate keys and noncanonical numbers.
      return target && url.search === query(target) ? target : undefined
    },
    async transform(input: Uint8Array, options: { src: string; [key: string]: unknown }) {
      const source = sources.get(options.src)
      const target = variant(options.src, options.width)
      if (
        !source ||
        !target ||
        options.height !== target.height ||
        options.format !== target.format ||
        options.quality !== quality
      )
        throw new Error('Unknown JPEG variant')
      const image = await library.open(input, { limits, tolerantDecoding: false })
      const oriented = image.autoOrient()
      const { width, height } = await oriented.metadata()
      if (width !== source.width || height !== source.height)
        throw new Error('JPEG dimensions differ from the imported image')
      const data = await oriented
        .resize({ width: target.width, height: target.height, fit: 'fill' })
        .jpeg({ quality })
        .toBuffer()
      return { data, format: 'jpeg' }
    },
  } satisfies LocalImageService
}

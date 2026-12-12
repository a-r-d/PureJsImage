import type { LocalImageService } from 'astro'
import { baseService } from 'astro/assets'
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import photo from './photo.jpg'

const images = createImageLibrary([jpegCodec])
const limits = { maxInputBytes: 12_000_000, maxPixels: 24_000_000 }
const widths = [160, 320]

function variant(width: unknown) {
  if (typeof width !== 'number' || !widths.includes(width)) return
  if (width > photo.width || !photo.src.startsWith('/_astro/')) return
  // Use Astro's exact rounding order, including half-pixel cases.
  const height = Math.round(width / (photo.width / photo.height))
  if (height < 1 || height > photo.height || height > 960) return
  return { src: photo.src, width, height, format: 'jpeg', quality: 80 }
}

// Change the version when changing the output. Astro caches this URL for a year.
function query(width: number) {
  return `?${new URLSearchParams({ href: photo.src, w: String(width), v: '1' })}`
}

const service: LocalImageService = {
  getHTMLAttributes: baseService.getHTMLAttributes,
  getRemoteSize() {
    throw new Error('Only the imported JPEG is supported')
  },
  getURL(options, config) {
    const target = variant(options.width)
    if (
      !target ||
      typeof options.src === 'string' ||
      options.src.src !== target.src ||
      options.height !== target.height ||
      options.format !== target.format ||
      options.quality !== target.quality ||
      options.fit ||
      options.position ||
      options.background ||
      options.widths ||
      options.densities
    ) {
      throw new Error('Use the imported photo at width 160 or 320, format jpeg and quality 80')
    }
    return config.endpoint.route + query(target.width)
  },
  parseURL(url) {
    // Only return the imported local path. Never pass a request URL to Astro's loader.
    for (const width of widths) {
      if (url.search === query(width)) return variant(width)
    }
    return undefined
  },
  async transform(input, options) {
    const target = variant(options.width)
    if (!target || options.src !== target.src) throw new Error('Unknown thumbnail')
    const image = await images.open(input, { limits, tolerantDecoding: false })
    const oriented = image.autoOrient()
    const { width, height } = await oriented.metadata()
    if (width !== photo.width || height !== photo.height) throw new Error('Unexpected JPEG size')

    // Both dimensions already fit the source. Avoid a second aspect-ratio calculation.
    const data = await oriented
      .resize({ width: target.width, height: target.height, fit: 'fill' })
      .jpeg({ quality: target.quality })
      .toBuffer()
    return { data, format: 'jpeg' }
  },
}

export default service

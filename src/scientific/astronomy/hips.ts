import { type AbortOptions, throwIfAborted, waitForPromise } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { openFits } from '../formats/fits.ts'
import { astroPlane } from './frame.ts'
import { healpixCount, nestedCoordinates } from './healpix-geometry.ts'
import { type SphericalViewOptions, skyGridIndices } from './healpix-map.ts'
import type { SkyGrid } from './reproject.ts'

export type HipsFormat = 'jpeg' | 'png' | 'fits'
export interface HipsProperties {
  readonly order: number
  readonly minOrder: number
  readonly tileWidth: number
  readonly frame: 'ICRS' | 'Galactic'
  readonly formats: readonly HipsFormat[]
  /** Original key/value pairs in file order, including repeatable metadata. */
  readonly entries: readonly (readonly [string, string])[]
}

const supported = (format: string): format is HipsFormat =>
  format === 'jpeg' || format === 'png' || format === 'fits'

/** Read the fields needed to locate and interpret IVOA HiPS 1.4 image tiles. */
export function parseHipsProperties(text: string): HipsProperties {
  if (typeof text !== 'string') throw invalidInput('Expected HiPS properties text')
  if (text.length > 65536) throw limitExceeded('HiPS properties exceed 64 KiB')
  const entries: (readonly [string, string])[] = []
  for (const row of text.split(/\r?\n/u)) {
    const line = row.trim()
    if (!line || line.startsWith('#')) continue
    const separator = line.indexOf('=')
    if (separator <= 0) throw invalidInput('Invalid HiPS property')
    const key = line.slice(0, separator).trim()
    const value = line.slice(separator + 1).trim()
    entries.push(Object.freeze([key, value] as const))
  }
  const field = (key: string, fallback?: string) => {
    const matches = entries.filter((pair) => pair[0] === key)
    if (matches.length > 1) throw invalidInput(`Repeated HiPS property ${key}`)
    const value = matches[0]?.[1] ?? fallback
    if (!value) throw invalidInput(`Missing HiPS property ${key}`)
    return value
  }
  const integer = (key: string, fallback?: string) => {
    const s = field(key, fallback)
    if (!/^\d{1,5}$/u.test(s)) throw invalidInput(`Invalid HiPS property ${key}`)
    return Number(s)
  }
  if (field('hips_version') !== '1.4' || field('dataproduct_type') !== 'image')
    throw unsupportedOperation('Expected an image survey using HiPS 1.4')
  const order = integer('hips_order')
  const minOrder = integer('hips_order_min', '0')
  const tileWidth = integer('hips_tile_width', '512')
  if (
    minOrder > order ||
    tileWidth < 1 ||
    tileWidth > 2048 ||
    (tileWidth & (tileWidth - 1)) !== 0 ||
    order + Math.log2(tileWidth) > 24
  )
    throw unsupportedOperation('Unsupported HiPS resolution or tile width')
  const frame = field('hips_frame')
  if (frame !== 'equatorial' && frame !== 'galactic')
    throw unsupportedOperation('Expected equatorial or Galactic HiPS')
  const formats = field('hips_tile_format').split(/\s+/u).filter(supported)
  if (!formats.length) throw unsupportedOperation('No FITS, JPEG or PNG HiPS tiles')
  return Object.freeze({
    order,
    minOrder,
    tileWidth,
    frame: frame === 'equatorial' ? 'ICRS' : 'Galactic',
    formats: Object.freeze(formats),
    entries: Object.freeze(entries),
  })
}

/** Select the coarsest available order with a nominal cell size at most the requested angle. */
export function selectHipsOrder(properties: HipsProperties, pixelScaleDegrees: number) {
  if (!Number.isFinite(pixelScaleDegrees) || pixelScaleDegrees <= 0)
    throw invalidInput('Invalid HiPS pixel scale')
  const base = (Math.sqrt(Math.PI / 3) * 180) / Math.PI / properties.tileWidth
  return Math.max(
    properties.minOrder,
    Math.min(properties.order, Math.ceil(Math.log2(base / pixelScaleDegrees))),
  )
}

export function hipsTilePath(order: number, pixel: number, format: HipsFormat): string {
  if (
    !Number.isInteger(order) ||
    order < 0 ||
    order > 24 ||
    !Number.isSafeInteger(pixel) ||
    pixel < 0 ||
    pixel >= healpixCount(2 ** order) ||
    !supported(format)
  )
    throw invalidInput('Invalid HiPS tile address')
  const directory = 10000 * Math.floor(pixel / 10000)
  return `Norder${order}/Dir${directory}/Npix${pixel}.${format === 'jpeg' ? 'jpg' : format}`
}

export interface HipsSurvey {
  readonly properties: HipsProperties
  /** Returns undefined for a missing tile (HTTP 404). */
  tile(
    order: number,
    pixel: number,
    format: HipsFormat,
    signal?: AbortSignal,
  ): Promise<Uint8Array | undefined>
}

export interface HipsOpenOptions extends AbortOptions {
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>
  /** Maximum response body per tile after HTTP content decoding. Default 16 MiB. */
  readonly maxTileBytes?: number
}

async function download(
  url: string,
  request: NonNullable<HipsOpenOptions['fetch']>,
  limit: number,
  signal?: AbortSignal,
) {
  throwIfAborted(signal)
  const response = await request(url, {
    redirect: 'error',
    credentials: 'omit',
    ...(signal ? { signal } : {}),
  })
  if (!response.ok || !response.body) {
    void response.body?.cancel().catch(() => undefined)
    if (response.status === 404) return undefined
    throw invalidInput(`HiPS request failed (HTTP ${response.status})`)
  }
  const reader = response.body.getReader()
  let result = new Uint8Array(0)
  let length = 0
  let complete = false
  try {
    if (Number(response.headers.get('Content-Length')) > limit)
      throw limitExceeded('HiPS response exceeds byte limit')
    while (true) {
      throwIfAborted(signal)
      const part = await waitForPromise(reader.read(), signal)
      if (part.done) break
      const size = length + part.value.byteLength
      if (size > limit) throw limitExceeded('HiPS response exceeds byte limit')
      if (size > result.length) {
        const grown = new Uint8Array(Math.min(limit, Math.max(size, 2 * result.length)))
        grown.set(result)
        result = grown
      }
      result.set(part.value, length)
      length = size
    }
    complete = true
    if (length === 0) throw invalidInput('Empty HiPS response')
    return result.subarray(0, length)
  } finally {
    if (complete) reader.releaseLock()
    else void reader.cancel(signal?.reason).catch(() => undefined)
  }
}

/** Access a trusted survey base URL. Properties cannot redirect subsequent tile reads. */
export async function openHips(
  url: string | URL,
  options: HipsOpenOptions = {},
): Promise<HipsSurvey> {
  const base = new URL(url)
  if (
    (base.protocol !== 'https:' && base.protocol !== 'http:') ||
    base.username ||
    base.password ||
    base.search ||
    base.hash
  )
    throw invalidInput('Expected a HiPS HTTP(S) directory URL')
  if (!base.pathname.endsWith('/')) base.pathname += '/'
  const request = options.fetch ?? globalThis.fetch
  const limit = options.maxTileBytes ?? 16 * 1024 * 1024
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 0x7fffffff)
    throw invalidInput('Invalid HiPS byte limit')
  if (typeof request !== 'function') throw unsupportedOperation('HiPS requires fetch')
  const bytes = await download(new URL('properties', base).href, request, 65536, options.signal)
  if (!bytes) throw invalidInput('Missing HiPS properties')
  const properties = parseHipsProperties(new TextDecoder().decode(bytes))
  return Object.freeze({
    properties,
    async tile(order: number, pixel: number, format: HipsFormat, signal?: AbortSignal) {
      if (
        order < properties.minOrder ||
        order > properties.order ||
        !properties.formats.includes(format)
      )
        throw unsupportedOperation('Tile format or order unavailable in this HiPS')
      const path = hipsTilePath(order, pixel, format)
      return download(new URL(path, base).href, request, limit, signal)
    },
  })
}

interface HipsViewOptions extends SphericalViewOptions {
  /** Deepest tile order. */
  readonly order: number
  /** Start at this order and yield successively finer views. Defaults to order. */
  readonly fromOrder?: number
  /** Total tile requests, including gaps. Defaults to 256. */
  readonly maxTiles?: number
}

export interface HipsColorOptions extends HipsViewOptions {
  readonly format: 'jpeg' | 'png'
  /** Decode to packed RGBA8. Configure the registered codecs for at most tileWidth squared pixels. */
  readonly decode: (
    bytes: Uint8Array,
    signal?: AbortSignal,
  ) => Promise<{
    readonly width: number
    readonly height: number
    readonly data: Uint8Array | Uint8ClampedArray
  }>
}
export interface HipsFitsOptions extends HipsViewOptions {
  readonly format: 'fits'
}

interface HipsView {
  readonly width: number
  readonly height: number
  readonly order: number
  readonly tilesRead: number
  readonly mask: Uint8Array
}

export interface HipsColorView extends HipsView {
  readonly format: 'jpeg' | 'png'
  readonly data: Uint8Array
}
export interface HipsFitsView extends HipsView {
  readonly format: 'fits'
  readonly data: Float64Array
}

async function fitsTile(bytes: Uint8Array, width: number, signal?: AbortSignal) {
  const doc = await openFits(bytes, {
    maxWidth: width,
    maxHeight: width,
    maxPixels: width ** 2,
    maxDecodedBytes: 16 * width ** 2 + 65536,
    ...(signal ? { signal } : {}),
  })
  const image = await doc.openImage(0)
  const plane = astroPlane(image)
  if (image.hdu.dimensions.length !== 2 || plane.width !== width || plane.height !== width)
    throw invalidInput('Unexpected HiPS FITS tile dimensions')
  return plane.read({ x: 0, y: 0, width, height: width }, signal)
}

export function projectHips(
  survey: HipsSurvey,
  target: SkyGrid,
  options: HipsColorOptions,
): AsyncGenerator<HipsColorView>
export function projectHips(
  survey: HipsSurvey,
  target: SkyGrid,
  options: HipsFitsOptions,
): AsyncGenerator<HipsFitsView>
/** Yield one nearest-cell view per requested order. Each tile is read once per view. */
export async function* projectHips(
  survey: HipsSurvey,
  target: SkyGrid,
  options: HipsColorOptions | HipsFitsOptions,
): AsyncGenerator<HipsColorView | HipsFitsView> {
  const { order, fromOrder = order, maxTiles = 256, signal } = options
  const { tileWidth, frame } = survey.properties
  if (
    !Number.isSafeInteger(order) ||
    !Number.isSafeInteger(fromOrder) ||
    order > survey.properties.order ||
    fromOrder < survey.properties.minOrder ||
    fromOrder > order ||
    !survey.properties.formats.includes(options.format)
  )
    throw invalidInput('Invalid HiPS order range or format')
  if (!Number.isSafeInteger(maxTiles) || maxTiles < 1) throw invalidInput('Invalid HiPS tile limit')
  if (options.format !== 'fits' && typeof options.decode !== 'function')
    throw invalidInput('Provide a bounded RGBA decoder for color tiles')
  const ids = skyGridIndices(target, tileWidth * 2 ** order, frame, 'NESTED', options)
  const next = new Int32Array(ids.length)
  const size = tileWidth ** 2
  const { width, height } = target
  let requests = 0
  for (let level = fromOrder; level <= order; level++) {
    throwIfAborted(signal)
    const divisor = 4 ** (order - level)
    // Singly linked output pixel lists use one Int32 per sample, even for a sparse view.
    const groups = new Map<number, number>()
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i] ?? -1
      if (id < 0) continue
      const tile = Math.floor(id / (divisor * size))
      next[i] = groups.get(tile) ?? -1
      groups.set(tile, i)
      if (requests + groups.size > maxTiles) throw limitExceeded('HiPS view exceeds maxTiles')
    }
    const mask = new Uint8Array(ids.length)
    const output: HipsColorView | HipsFitsView =
      options.format === 'fits'
        ? {
            format: 'fits',
            width,
            height,
            order: level,
            data: new Float64Array(ids.length).fill(NaN),
            mask,
            tilesRead: 0,
          }
        : {
            format: options.format,
            width,
            height,
            order: level,
            data: new Uint8Array(ids.length * 4),
            mask,
            tilesRead: 0,
          }
    let tilesRead = 0
    for (const [tile, first] of groups) {
      throwIfAborted(signal)
      requests++
      const bytes = await survey.tile(level, tile, options.format, signal)
      throwIfAborted(signal)
      if (!bytes) continue
      tilesRead++
      const decoded =
        options.format === 'fits'
          ? await fitsTile(bytes, tileWidth, signal)
          : await options.decode(bytes, signal)
      throwIfAborted(signal)
      if (
        decoded.width !== tileWidth ||
        decoded.height !== tileWidth ||
        decoded.data.length !== size * (options.format === 'fits' ? 1 : 4)
      )
        throw invalidInput('Unexpected HiPS tile dimensions')
      for (let i = first; i >= 0; i = next[i] ?? -1) {
        const local = Math.floor((ids[i] ?? 0) / divisor) % size
        const { x, y } = nestedCoordinates(local)
        // HiPS 1.4 figure 4. Nested x goes south to east (image rows)
        // and y goes south to west (columns). FITS rows run bottom up.
        if (output.format === 'fits') {
          const offset = (tileWidth - 1 - x) * tileWidth + y
          const value = decoded.data[offset] ?? NaN
          if (Number.isFinite(value) && (!('mask' in decoded) || decoded.mask?.[offset] !== 0)) {
            mask[i] = 1
            output.data[i] = value
          }
        } else {
          const offset = 4 * (x * tileWidth + y)
          for (let c = 0; c < 4; c++) output.data[i * 4 + c] = decoded.data[offset + c] ?? 0
          if (output.data[i * 4 + 3]) mask[i] = 1
        }
      }
    }
    yield { ...output, tilesRead }
  }
}

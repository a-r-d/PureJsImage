import { combineAbortSignals, throwIfAborted, waitForPromise } from '../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'
import { HttpRangeSource, type HttpRangeSourceOptions } from '../sources/http-range.ts'

export interface StacSearch {
  /** Absolute HTTPS URL of the Item Search endpoint, including /search. */
  readonly endpoint: string
  readonly collections: readonly string[]
  /** Longitude, latitude in degrees. West > east crosses the antimeridian. */
  readonly bbox: readonly [number, number, number, number]
  readonly datetime?: string
  readonly limit?: number
  readonly signal?: AbortSignal
  readonly fetch?: typeof fetch
}
export interface StacAsset {
  readonly href: string
  readonly type?: string
  /** Original extension fields, including raster:bands. Treat these as unverified metadata. */
  readonly fields: Readonly<Record<string, unknown>>
}
export interface StacItem {
  readonly id: string
  readonly collection: string
  readonly properties: Readonly<Record<string, unknown>>
  readonly assets: ReadonlyMap<string, StacAsset>
}

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
const strings = (v: unknown): v is string =>
  typeof v === 'string' && v.trim().length > 0 && v.length <= 512

function https(url: string) {
  if (typeof url !== 'string' || !URL.canParse(url))
    throw invalidInput('Expected absolute STAC URL')
  const parsed = new URL(url)
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.hash)
    throw invalidInput('Expected HTTPS without credentials or fragment')
  return parsed
}

// A response URL that names another object means the transport followed a redirect.
// An empty URL is allowed because constructed responses have none.
function sameObject(responseUrl: string, requested: URL): boolean {
  if (responseUrl === '') return true
  if (!URL.canParse(responseUrl)) return false
  const actual = new URL(responseUrl)
  return actual.origin === requested.origin && actual.pathname === requested.pathname
}

// Custom transports may ignore AbortSignal or `redirect: 'error'`. Release a late or
// redirected response even if the caller has already stopped waiting for it.
function stacFetch(client: typeof fetch, input: RequestInfo | URL, init: RequestInit = {}) {
  const signal = init.signal ?? undefined
  throwIfAborted(signal)
  const requested = new URL(
    typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
  )
  const request = client(input, { ...init, credentials: 'omit', redirect: 'error' }).then(
    (response) => {
      if (signal?.aborted) {
        void response.body?.cancel().catch(() => undefined)
        signal.throwIfAborted()
      }
      if (response.redirected || !sameObject(response.url, requested)) {
        void response.body?.cancel().catch(() => undefined)
        throw invalidInput('STAC response was redirected')
      }
      return response
    },
  )
  return waitForPromise(request, signal)
}

// Cap the decoded stream too. Content-Length can be absent or describe compressed bytes.
const maxBytes = 4 * 1024 * 1024
async function readPage(response: Response, signal?: AbortSignal): Promise<unknown> {
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > maxBytes) {
    void response.body?.cancel().catch(() => undefined)
    if (!response.ok || !response.body)
      throw invalidInput(`STAC search failed (HTTP ${response.status})`)
    throw limitExceeded('STAC page exceeds 4 MiB')
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0,
    json = ''
  try {
    while (true) {
      throwIfAborted(signal)
      const next = await waitForPromise(reader.read(), signal)
      if (next.done) break
      bytes += next.value.length
      if (bytes > maxBytes) throw limitExceeded('STAC page exceeds 4 MiB')
      json += decoder.decode(next.value, { stream: true })
    }
    json += decoder.decode()
  } catch (error) {
    void reader.cancel().catch(() => undefined)
    throwIfAborted(signal)
    if (error instanceof TypeError) throw invalidInput('Unreadable STAC response')
    throw error
  } finally {
    reader.releaseLock()
  }
  try {
    return JSON.parse(json)
  } catch {
    throw invalidInput('Invalid STAC JSON')
  }
}

function parseItem(feature: unknown, collections: readonly string[]): StacItem {
  if (
    !record(feature) ||
    feature.type !== 'Feature' ||
    !strings(feature.stac_version) ||
    !feature.stac_version.startsWith('1.') ||
    !strings(feature.id) ||
    !strings(feature.collection) ||
    !collections.includes(feature.collection) ||
    !record(feature.properties) ||
    !record(feature.assets)
  )
    throw invalidInput('Invalid STAC 1.x item or unexpected collection')
  const assets = new Map<string, StacAsset>()
  for (const [name, fields] of Object.entries(feature.assets)) {
    if (
      !strings(name) ||
      !record(fields) ||
      typeof fields.href !== 'string' ||
      !fields.href.trim() ||
      (fields.type !== undefined && typeof fields.type !== 'string')
    )
      throw invalidInput('Invalid STAC asset')
    assets.set(name, { href: fields.href, ...(fields.type ? { type: fields.type } : {}), fields })
  }
  return { id: feature.id, collection: feature.collection, properties: feature.properties, assets }
}

/** Fetch one bounded STAC Item Search page. No links or assets are fetched automatically. */
export async function searchStacItems(query: StacSearch): Promise<readonly StacItem[]> {
  const { endpoint, collections, bbox, datetime, limit = 10, signal } = query
  throwIfAborted(signal)
  const url = https(endpoint)
  if (
    !Array.isArray(collections) ||
    !collections.length ||
    collections.length > 32 ||
    collections.some((c) => !strings(c) || c.includes(',')) ||
    !Array.isArray(bbox) ||
    bbox.length !== 4 ||
    !bbox.every(Number.isFinite) ||
    Math.abs(bbox[0]) > 180 ||
    Math.abs(bbox[2]) > 180 ||
    bbox[1] < -90 ||
    bbox[3] > 90 ||
    bbox[1] > bbox[3] ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100 ||
    (datetime !== undefined && !strings(datetime))
  )
    throw invalidInput('Invalid STAC search bounds, collections, time or limit')
  url.searchParams.set('collections', collections.join(','))
  url.searchParams.set('bbox', bbox.join(','))
  url.searchParams.set('limit', String(limit))
  if (datetime !== undefined) url.searchParams.set('datetime', datetime)
  const client = query.fetch ?? globalThis.fetch
  const response = await stacFetch(client, url.href, {
    ...(signal ? { signal } : {}),
  })
  const page = await readPage(response, signal)
  if (
    !record(page) ||
    page.type !== 'FeatureCollection' ||
    !Array.isArray(page.features) ||
    page.features.length > limit
  )
    throw invalidInput('Expected a bounded STAC FeatureCollection')
  return page.features.map((item: unknown) => parseItem(item, collections))
}

export interface StacAssetOptions
  extends Pick<
    HttpRangeSourceOptions,
    | 'blockBytes'
    | 'maxCacheBytes'
    | 'openSignal'
    | 'lifetimeSignal'
    | 'fetch'
    | 'allowHeadSizeFallback'
  > {
  /** Explicitly trusted asset origins. Never derive this list from a returned item. */
  readonly allowedOrigins: readonly string[]
  /** Optional URL signer. Must preserve the origin and path. */
  readonly sign?: (href: string) => Promise<string>
}

/** Probe just the selected asset. Require a 206 response on every read. */
export async function openStacAsset(
  item: StacItem,
  key: string,
  options: StacAssetOptions,
): Promise<HttpRangeSource> {
  const asset = item.assets.get(key)
  if (!asset) throw unsupportedOperation('Missing STAC asset')
  const url = https(asset.href)
  const {
    allowedOrigins,
    sign,
    fetch: client = globalThis.fetch,
    blockBytes,
    maxCacheBytes,
    openSignal,
    lifetimeSignal,
    allowHeadSizeFallback,
  } = options
  if (!Array.isArray(allowedOrigins) || !allowedOrigins.includes(url.origin))
    throw invalidInput('Untrusted STAC asset origin')
  throwIfAborted(openSignal)
  throwIfAborted(lifetimeSignal)
  const target = sign
    ? https(await waitForPromise(sign(url.href), combineAbortSignals(openSignal, lifetimeSignal)))
    : url
  if (target.origin !== url.origin || target.pathname !== url.pathname)
    throw invalidInput('Signed asset location changed')
  const size = asset.fields['file:size']
  if (size !== undefined && (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 1))
    throw invalidInput('Invalid STAC file size')
  const source = await HttpRangeSource.open(target, {
    ...(blockBytes !== undefined ? { blockBytes } : {}),
    ...(maxCacheBytes !== undefined ? { maxCacheBytes } : {}),
    ...(openSignal ? { openSignal } : {}),
    ...(lifetimeSignal ? { lifetimeSignal } : {}),
    ...(allowHeadSizeFallback ? { allowHeadSizeFallback } : {}),
    // Identity, evidence and errors use the unsigned asset URL so signed tokens stay private.
    identityUrl: url,
    fetch: (input, init) => stacFetch(client, input, init),
  })
  if (size !== undefined && source.size !== size)
    throw invalidInput('STAC size disagrees with range response')
  return source
}

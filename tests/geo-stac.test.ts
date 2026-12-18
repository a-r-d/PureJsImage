import { expect, it } from 'vitest'
import { openStacAsset, type StacSearch, searchStacItems } from '../src/geo/browser.ts'

const origin = 'https://cogs.example'
const feature = {
  type: 'Feature',
  stac_version: '1.0.0',
  id: 'a',
  collection: 's2',
  properties: { datetime: '2024-06-27T00:00:00Z' },
  assets: {
    red: { href: `${origin}/red.tif`, 'file:size': 6 },
    other: { href: 's3://bucket/key' },
  },
}
const page = { type: 'FeatureCollection', features: [feature] }
const query: StacSearch = {
  endpoint: 'https://example.com/v1/search',
  collections: ['s2'],
  bbox: [-123, 37, -122, 38],
  datetime: '2024-06-27T00:00:00Z/..',
  limit: 1,
  fetch: async () => Response.json(page),
}
async function selected() {
  const [item] = await searchStacItems(query)
  if (!item) throw Error('missing item')
  return item
}
it('discovers one page without fetching assets, then reads just the selected ranges', async () => {
  const calls: string[] = []
  const request: typeof fetch = async (input, options) => {
    const url = new URL(String(input))
    expect(options).toMatchObject({ redirect: 'error', credentials: 'omit' })
    if (url.origin !== origin) {
      expect(Object.fromEntries(url.searchParams)).toEqual({
        collections: 's2',
        bbox: '-123,37,-122,38',
        limit: '1',
        datetime: query.datetime,
      })
      return Response.json(page)
    }
    expect(url.search).toBe('?signed=1')
    const range = new Headers(options?.headers).get('range') ?? ''
    calls.push(range)
    return new Response(new Uint8Array(range === 'bytes=0-0' ? [1] : [3, 4]), {
      status: 206,
      headers: { 'content-range': range === 'bytes=0-0' ? 'bytes 0-0/6' : 'bytes 2-3/6' },
    })
  }
  const [item] = await searchStacItems({ ...query, fetch: request })
  if (!item) throw Error()
  expect(calls).toEqual([])
  const source = await openStacAsset(item, 'red', {
    allowedOrigins: [origin],
    fetch: request,
    blockBytes: 2,
    sign: async (u) => `${u}?signed=1`,
  })
  expect(await source.read(3, 1)).toEqual(new Uint8Array([4]))
  expect(calls).toEqual(['bytes=0-0', 'bytes=2-3'])
  expect(source.stats.bytesFetched).toBe(3)
})
it('bounds item search and refuses malformed, oversized or unrelated responses', async () => {
  for (const override of [
    { limit: 101 },
    { bbox: [0, -91, 1, 45] as const },
    { collections: ['a,b'] },
    { endpoint: 'http://example.com' },
  ])
    await expect(searchStacItems({ ...query, ...override })).rejects.toThrow()
  for (const response of [
    Response.json({ ...page, features: [feature, feature] }),
    Response.json({ ...page, features: [{ ...feature, collection: 'other' }] }),
    new Response('{'),
    new Response('1'.repeat(4194305)),
    new Response('', { status: 503 }),
  ]) {
    await expect(searchStacItems({ ...query, fetch: async () => response })).rejects.toThrow()
  }
  const ac = new AbortController()
  const pending = searchStacItems({
    ...query,
    signal: ac.signal,
    fetch: async () => new Response(new ReadableStream()),
  })
  ac.abort()
  await expect(pending).rejects.toThrow()
})
it('requires explicit asset trust, matching sizes and partial responses', async () => {
  const item = await selected()
  const options = { allowedOrigins: [origin], fetch: async () => new Response('x') }
  await expect(openStacAsset(item, 'missing', options)).rejects.toThrow(/Missing/)
  await expect(openStacAsset(item, 'other', options)).rejects.toThrow(/HTTPS/)
  await expect(openStacAsset(item, 'red', { ...options, allowedOrigins: [] })).rejects.toThrow(
    /origin/,
  )
  await expect(
    openStacAsset(item, 'red', { ...options, sign: async () => `${origin}/other` }),
  ).rejects.toThrow(/changed/)
  await expect(openStacAsset(item, 'red', options)).rejects.toThrow()
  await expect(
    openStacAsset(item, 'red', {
      ...options,
      fetch: async () =>
        new Response('x', { status: 206, headers: { 'content-range': 'bytes 0-0/9' } }),
    }),
  ).rejects.toThrow(/size/)
})

it.each(['openSignal', 'lifetimeSignal'] as const)(
  'cancels a pending asset signature via %s before issuing a range request',
  async (kind) => {
    const item = await selected()
    const ac = new AbortController()
    let fetched = false
    const signing = Promise.withResolvers<string>()
    const reason = new Error('user cancelled')
    const outcome = openStacAsset(item, 'red', {
      allowedOrigins: [origin],
      [kind]: ac.signal,
      sign: () => signing.promise,
      fetch: async () => {
        fetched = true
        return new Response('x')
      },
    }).catch((error: unknown) => error)
    ac.abort(reason)
    // A signer can outlive the operation. Cancellation must settle first.
    const first = await Promise.race([
      outcome,
      new Promise((resolve) => setImmediate(() => resolve('pending'))),
    ])
    signing.resolve(`${origin}/red.tif`)
    await outcome
    expect(first).toBe(reason)
    expect(fetched).toBe(false)
  },
)

it('stops waiting for an injected search transport that ignores cancellation', async () => {
  const ac = new AbortController()
  const response = Promise.withResolvers<Response>()
  const result = searchStacItems({
    ...query,
    signal: ac.signal,
    fetch: () => response.promise,
  }).catch((error: unknown) => error)
  ac.abort()
  const first = await Promise.race([
    result,
    new Promise((resolve) => setImmediate(() => resolve('pending'))),
  ])
  const late = Response.json(page)
  response.resolve(late)
  await result
  expect(first).toBe(ac.signal.reason)
  expect(late.bodyUsed).toBe(true)
})

it('cancels an in-flight range probe and releases a late response', async () => {
  const item = await selected()
  const ac = new AbortController()
  const response = Promise.withResolvers<Response>()
  const result = openStacAsset(item, 'red', {
    allowedOrigins: [origin],
    openSignal: ac.signal,
    fetch: () => response.promise,
  }).catch((error: unknown) => error)
  ac.abort()
  const first = await Promise.race([
    result,
    new Promise((resolve) => setImmediate(() => resolve('pending'))),
  ])
  const late = new Response('x', { status: 206, headers: { 'content-range': 'bytes 0-0/6' } })
  response.resolve(late)
  await result
  expect(first).toBe(ac.signal.reason)
  expect(late.bodyUsed).toBe(true)
})

import { Deck, type Layer, OrthographicView, type OrthographicViewState } from '@deck.gl/core'
import type { TileLayerProps } from '@deck.gl/geo-layers'
import { MultiscaleImageLayer } from '@vivjs/layers'
import { loadOmeZarrFromStore } from '@vivjs/loaders'
import { combineAbortSignals } from '../../src/abort.ts'
import { createVirtualOmeZarrStore } from '../../src/scientific/index.ts'
import { cziReader } from '../../src/scientific/readers/czi.ts'
import { nd2Reader } from '../../src/scientific/readers/nd2.ts'
import { BlobSource, type ImageSource } from '../../src/source.ts'

const input = document.querySelector('input')
const status = document.querySelector('output')
const canvas = document.querySelector('canvas')
const pan = document.querySelector<HTMLButtonElement>('#pan')
const cancel = document.querySelector<HTMLButtonElement>('#cancel')
if (!input || !status || !canvas || !pan || !cancel)
  throw new Error('Missing virtual viewer elements')
const metric = (id: string) => {
  const field = document.getElementById(id)
  if (!field) throw new Error('Missing viewer metric')
  return field
}
const firstView = metric('first-view')
const peak = metric('peak-cache')
const latency = metric('warm-pan')
const cancelled = metric('cancelled')
let active: AbortController | undefined

const show = async (file: File, signal: AbortSignal) => {
  const started = performance.now()
  let bytes = 0
  let cancelledReads = 0
  const blob = new BlobSource(file)
  const source: ImageSource = {
    size: file.size,
    async read(offset, length, options) {
      const readSignal = options?.signal ?? signal
      try {
        const data = await blob.read(offset, length, { signal: readSignal })
        bytes += data.byteLength
        return data
      } catch (error) {
        if (readSignal.aborted && active?.signal === signal)
          cancelled.textContent = String(++cancelledReads)
        throw error
      }
    },
  }
  const reader = file.name.toLowerCase().endsWith('.nd2') ? nd2Reader : cziReader
  const doc = await reader.open({ primary: { name: file.name, id: 'image', source }, signal })
  if (signal.aborted) {
    await doc.close?.()
    return
  }
  signal.addEventListener('abort', () => void doc.close?.(), { once: true })
  const summary = doc.datasets[0]
  if (!summary) throw new Error('No image found')
  const image = await doc.openDataset(summary.id, { signal })
  const fixedIndices = image.descriptor.axes
    .filter((axis) => axis.id !== 'x' && axis.id !== 'y')
    .map((axis) => ({ axisId: axis.id, index: 0 }))
  const store = createVirtualOmeZarrStore(image, { fixedIndices })
  // Viv 0.22 does not pass its tile signal through Zarrita's store options.
  // A single-channel tile here covers exactly one chunk of the XY array.
  const signals = new Map<string, AbortSignal>()
  const { data } = await loadOmeZarrFromStore({
    get(key: string) {
      return store.get(key, { signal: combineAbortSignals(signal, signals.get(key)) })
    },
  })
  const first = data[0]
  if (!first) throw new Error('No Viv image source')
  const [height, width] = first.shape
  if (!height || !width || width === 3 || width === 4)
    throw new Error('Viv 0.22 treats widths of 3 or 4 as interleaved channels. Use a wider image.')
  const selection = {}
  const tile = await first.getTile({
    x: Math.floor(width / (2 * first.tileSize)),
    y: Math.floor(height / (2 * first.tileSize)),
    selection,
    signal,
  })
  signal.throwIfAborted()
  let min = Infinity,
    max = -Infinity
  for (const value of tile.data)
    if (Number.isFinite(value)) {
      min = Math.min(min, value)
      max = Math.max(max, value)
    }
  if (!Number.isFinite(min)) throw new Error('No finite samples in the first tile')
  const loader = data.map((source) => ({
    dtype: source.dtype,
    tileSize: source.tileSize,
    shape: source.shape,
    labels: source.labels,
    meta: {},
    getRaster: source.getRaster.bind(source),
    async getTile(request: Parameters<typeof source.getTile>[0]) {
      const key = `/0/${request.y}.${request.x}`
      const token = request.signal ?? signal
      signals.set(key, token)
      try {
        return await source.getTile(request)
      } finally {
        if (signals.get(key) === token) signals.delete(key)
      }
    },
    onTileError: source.onTileError.bind(source),
  }))

  // Track tile payloads between Deck's load and eviction callbacks. The table
  // stores sizes only, so reporting does not keep decoded arrays alive.
  const cached = new Map<string, number>()
  let resident = 0
  let highWater = 0
  const cacheHooks: Pick<
    TileLayerProps<{ data: readonly ArrayBufferView[] }>,
    'onTileLoad' | 'onTileUnload'
  > = {
    onTileLoad({ id, content }) {
      if (!content || signal.aborted) return
      const size = content.data.reduce((total, channel) => total + channel.byteLength, 0)
      resident += size - (cached.get(id) ?? 0)
      cached.set(id, size)
      highWater = Math.max(highWater, resident)
      peak.textContent = `${highWater} B`
    },
    onTileUnload({ id }) {
      resident -= cached.get(id) ?? 0
      cached.delete(id)
    },
  }
  const range: [number, number] = [min, max === min ? min + 1 : max]
  const grayscale = {
    colors: [[255, 255, 255]],
    contrastLimits: [range],
    channelsVisible: [true],
  }
  const layer: Layer = new MultiscaleImageLayer({
    id: 'microscope',
    loader,
    selections: [selection],
    dtype: first.dtype,
    ...grayscale,
    ...cacheHooks,
    // Viv otherwise asks for a full-resolution background raster on this one-level store.
    excludeBackground: true,
    maxRequests: 2,
  })

  const zoom = Math.max(
    0,
    Math.log2(Math.min(canvas.clientWidth / width, canvas.clientHeight / height)),
  )
  const view = (shift: number): OrthographicViewState => ({
    target: [width / 2 + shift / 2 ** zoom, height / 2, 0],
    zoom,
    minZoom: 0,
  })
  let stage: 'first' | 'idle' | 'away' | 'return' = 'first'
  let panStart = 0
  let panBytes = 0
  const deck = new Deck({
    canvas,
    controller: true,
    views: new OrthographicView({ id: 'plane' }),
    width: '100%',
    height: '100%',
    initialViewState: view(0),
    layers: [layer],
    onError(error) {
      if (!signal.aborted) status.value = error.message
    },
    onAfterRender() {
      if (signal.aborted || !cached.size || !layer.isLoaded) return
      if (stage === 'first') {
        firstView.textContent = `${bytes} B · ${(performance.now() - started).toFixed(1)} ms`
        canvas.style.visibility = 'visible'
        stage = 'idle'
        pan.disabled = false
      } else if (stage === 'away') {
        stage = 'idle'
        requestAnimationFrame(() => {
          if (signal.aborted) return
          stage = 'return'
          panBytes = bytes
          panStart = performance.now()
          deck.setProps({ initialViewState: view(0) })
        })
      } else if (stage === 'return') {
        const elapsed = performance.now() - panStart
        latency.textContent = bytes === panBytes ? `${elapsed.toFixed(1)} ms` : 'Cache miss'
        stage = 'idle'
        pan.disabled = false
      }
      status.value = `${doc.format} · ${width} × ${height} · first tile ${min} to ${max} · ${bytes} bytes read`
    },
  })
  pan.onclick = () => {
    stage = 'away'
    pan.disabled = true
    latency.textContent = 'Measuring…'
    deck.setProps({ initialViewState: view(32) })
  }
  signal.addEventListener(
    'abort',
    () => {
      pan.onclick = null
      deck.finalize()
    },
    { once: true },
  )
}

cancel.onclick = () => {
  active?.abort()
  canvas.style.visibility = 'hidden'
  input.value = ''
  pan.disabled = true
  cancel.disabled = true
  status.value = 'Cancelled. Choose a file to begin again.'
}
input.addEventListener('change', () => {
  const file = input.files?.[0]
  if (!file) return
  active?.abort()
  const controller = new AbortController()
  active = controller
  canvas.style.visibility = 'hidden'
  pan.disabled = true
  cancel.disabled = false
  status.value = 'Opening the first plane…'
  firstView.textContent = peak.textContent = latency.textContent = '—'
  cancelled.textContent = '0'
  void show(file, controller.signal).catch((error: unknown) => {
    if (controller.signal.aborted) return
    controller.abort()
    input.value = ''
    cancel.disabled = true
    status.value = error instanceof Error ? error.message : 'Could not open the file'
  })
})

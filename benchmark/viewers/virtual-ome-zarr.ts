import { Deck, OrthographicView } from '@deck.gl/core'
import { MultiscaleImageLayer } from '@vivjs/layers'
import { loadOmeZarrFromStore } from '@vivjs/loaders'
import { BlobSource, type ImageSource } from '../../src/source.ts'
import { createVirtualOmeZarrStore, type ScientificDocument } from '../../src/scientific/index.ts'
import { nd2Reader } from '../../src/scientific/readers/nd2.ts'
import { cziReader } from '../../src/scientific/readers/czi.ts'

const input = document.querySelector('input')
const status = document.querySelector('output')
const canvas = document.querySelector('canvas')
if (!input || !status || !canvas) throw new Error('Missing virtual viewer elements')
let deck: Deck<OrthographicView> | undefined
let opened: ScientificDocument | undefined

const show = async (file: File, canvas: HTMLCanvasElement, status: HTMLOutputElement) => {
  deck?.finalize()
  await opened?.close?.()
  const started = performance.now()
  let bytes = 0
  const blob = new BlobSource(file)
  const source: ImageSource = {
    size: file.size,
    async read(offset, length, options) {
      const data = await blob.read(offset, length, options)
      bytes += data.byteLength
      return data
    },
  }
  const reader = file.name.toLowerCase().endsWith('.nd2') ? nd2Reader : cziReader
  const doc = await reader.open({ primary: { name: file.name, id: 'image', source } })
  opened = doc
  const summary = doc.datasets[0]
  if (!summary) throw new Error('No image found')
  const image = await doc.openDataset(summary.id)
  const fixedIndices = image.descriptor.axes
    .filter((axis) => axis.id !== 'x' && axis.id !== 'y')
    .map((axis) => ({ axisId: axis.id, index: 0 }))
  const store = createVirtualOmeZarrStore(image, { fixedIndices })
  const { data } = await loadOmeZarrFromStore(store)
  const first = data[0]
  if (!first) throw new Error('No Viv image source')
  const [height, width] = first.shape
  if (!height || !width || width === 3 || width === 4)
    throw new Error('Viv 0.22 treats widths of 3 or 4 as interleaved channels. Use a wider image.')
  const selection = {}
  const tile = await first.getTile({ x: 0, y: 0, selection })
  let min = Infinity,
    max = -Infinity
  for (const value of tile.data)
    if (Number.isFinite(value)) {
      min = Math.min(min, value)
      max = Math.max(max, value)
    }
  if (!Number.isFinite(min)) throw new Error('No finite samples in the first tile')
  const firstRead = performance.now() - started
  const firstBytes = bytes
  const loader = data.map((source) => ({
    dtype: source.dtype,
    tileSize: source.tileSize,
    shape: source.shape,
    labels: source.labels,
    meta: {},
    getRaster: source.getRaster.bind(source),
    getTile: source.getTile.bind(source),
    onTileError: source.onTileError.bind(source),
  }))
  const range: [number, number] = [min, max === min ? min + 1 : max]
  const grayscale = {
    colors: [[255, 255, 255]],
    contrastLimits: [range],
    channelsVisible: [true],
  }
  const layer = new MultiscaleImageLayer({
    id: 'microscope',
    loader,
    selections: [selection],
    dtype: first.dtype,
    ...grayscale,
    maxRequests: 2,
  })
  deck = new Deck({
    canvas,
    controller: true,
    views: new OrthographicView({ id: 'plane' }),
    width: 720,
    height: 480,
    initialViewState: {
      target: [width / 2, height / 2, 0],
      zoom: Math.log2(Math.min(720 / width, 480 / height)),
    },
    layers: [layer],
    onError(error) {
      status.value = error.message
    },
    onAfterRender() {
      status.value = `${doc.format} · ${width} × ${height} · first tile ${min} to ${max} in ${firstRead.toFixed(1)} ms · ${firstBytes} bytes to first tile · ${bytes} bytes read`
    },
  })
}

input.addEventListener('change', () => {
  const file = input.files?.[0]
  if (!file) return
  input.disabled = true
  status.value = 'Opening the first plane…'
  void show(file, canvas, status)
    .catch((error: unknown) => {
      status.value = error instanceof Error ? error.message : 'Could not open the file'
    })
    .finally(() => {
      input.disabled = false
    })
})

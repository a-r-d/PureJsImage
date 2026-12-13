import { createImageLibrary } from '../../../src/browser.ts'
import { jpegCodec } from '../../../src/codec-entries/jpeg.ts'
import {
  type HipsSurvey,
  openHips,
  projectHips,
  selectHipsOrder,
} from '../../../src/scientific/astronomy/hips.ts'
import { type CelestialWcs, createCelestialWcs } from '../../../src/scientific/astronomy/wcs.ts'

const base = 'https://alasky.cds.unistra.fr/DSS/DSSColor'
const fields = new Map([
  ['orion', { lon: 83.82208, lat: -5.39111, span: 1.5 }],
  ['whirlpool', { lon: 202.469575, lat: 47.195258, span: 0.4 }],
  ['pleiades', { lon: 56.75, lat: 24.1167, span: 3 }],
  ['andromeda', { lon: 10.684708, lat: 41.26875, span: 4 }],
])
function control<T extends HTMLElement = HTMLElement>(id: string) {
  const node = document.querySelector<T>(`#survey-${id}`)
  if (!node) throw new Error(`Missing sky survey control ${id}`)
  return node
}
const canvas = control<HTMLCanvasElement>('canvas')
const { width, height } = canvas
const buttons = control('fields').querySelectorAll('button')
const zoomIn = control<HTMLButtonElement>('in')
const zoomOut = control<HTMLButtonElement>('out')
const retry = control<HTMLButtonElement>('retry')
const statusText = control('status')
const library = createImageLibrary([jpegCodec])
const limits = {
  maxInputBytes: 4 * 1024 * 1024,
  maxWidth: 512,
  maxHeight: 512,
  maxPixels: 512 ** 2,
  maxFrames: 1,
  maxDecodedBytes: 16 * 1024 * 1024,
}

async function decode(bytes: Uint8Array, signal?: AbortSignal) {
  const image = await library.open(bytes, { limits, ...(signal ? { signal } : {}) })
  return image.toImageData()
}

let active: AbortController | undefined
let survey: HipsSurvey | undefined
let position = { lon: 0, lat: 0 }
let span = 1.5
let selected = 'orion'
let projection: CelestialWcs | undefined
const maximum = 48
const minimum = 0.1

function choose(name: string) {
  const field = fields.get(name)
  if (!field) return
  selected = name
  position = field
  span = field.span
  for (const button of buttons) button.setAttribute('aria-pressed', String(button.value === name))
  void draw()
}

async function draw() {
  active?.abort()
  active = new AbortController()
  const { signal } = active
  zoomIn.disabled = span <= minimum
  zoomOut.disabled = span >= maximum
  retry.hidden = true
  canvas.setAttribute('aria-busy', 'true')
  statusText.textContent = 'Finding survey tiles…'
  const { lon, lat } = position
  const scale = (2 * Math.tan((span * Math.PI) / 360) * 180) / Math.PI / width
  const cards = Object.entries({
    CTYPE1: 'RA---TAN',
    CTYPE2: 'DEC--TAN',
    CRPIX1: (width + 1) / 2,
    CRPIX2: (height + 1) / 2,
    CRVAL1: lon,
    CRVAL2: lat,
    CDELT1: -scale,
    CDELT2: -scale,
  }).map(([keyword, value]) => ({ keyword, value }))
  const wcs = createCelestialWcs({ cards })
  projection = wcs
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Sky survey requires a 2D canvas')
  context.clearRect(0, 0, width, height)
  control('position').textContent = `RA ${lon.toFixed(5)}°  Dec ${lat.toFixed(5)}°`
  control('scale').textContent = `${span.toFixed(2)}° across`
  try {
    survey ??= await openHips(base, { signal, maxTileBytes: limits.maxInputBytes })
    signal.throwIfAborted()
    const order = selectHipsOrder(survey.properties, scale)
    const fromOrder = Math.max(survey.properties.minOrder, order - 2)
    let tiles = 0
    for await (const view of projectHips(
      survey,
      { width, height, wcs },
      { format: 'jpeg', order, fromOrder, decode, signal, maxTiles: 64 },
    )) {
      signal.throwIfAborted()
      tiles += view.tilesRead
      if (!view.tilesRead) throw new Error('No survey data at this location')
      const image = context.createImageData(width, height)
      image.data.set(view.data)
      context.putImageData(image, 0, 0)
      const state = view.order === order ? 'Ready' : 'Refining…'
      statusText.textContent = `${state} · HiPS order ${view.order} · ${tiles} tiles loaded`
      if (view.order < order)
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    }
  } catch (error) {
    if (signal.aborted) return
    statusText.textContent =
      error instanceof Error ? `Survey unavailable. ${error.message}` : 'Survey unavailable.'
    retry.hidden = false
  } finally {
    if (!signal.aborted) canvas.setAttribute('aria-busy', 'false')
  }
}

function pan(x: number, y: number) {
  if (!projection) return
  position = projection.pixelToSky(x - 0.5, y - 0.5)
  for (const button of buttons) button.setAttribute('aria-pressed', 'false')
  void draw()
}

function zoom(factor: number) {
  span = Math.max(minimum, Math.min(maximum, span * factor))
  void draw()
}

for (const button of buttons) button.addEventListener('click', () => choose(button.value))
control('reset').addEventListener('click', () => choose(selected))
zoomIn.addEventListener('click', () => zoom(0.5))
zoomOut.addEventListener('click', () => zoom(2))
retry.addEventListener('click', () => void draw())
canvas.addEventListener('click', (event) => {
  const bounds = canvas.getBoundingClientRect()
  pan(
    ((event.clientX - bounds.left) * width) / bounds.width,
    ((event.clientY - bounds.top) * height) / bounds.height,
  )
})
canvas.addEventListener('keydown', (event) => {
  switch (event.key) {
    case 'ArrowUp':
      pan(width / 2, height / 4)
      break
    case 'ArrowDown':
      pan(width / 2, height * 0.75)
      break
    case 'ArrowLeft':
      pan(width / 4, height / 2)
      break
    case 'ArrowRight':
      pan(width * 0.75, height / 2)
      break
    case '+':
      zoom(0.5)
      break
    case '-':
      zoom(2)
      break
    default:
      return
  }
  event.preventDefault()
})
export function startSurvey() {
  choose(selected)
}

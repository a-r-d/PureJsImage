import { luptonRgb } from '../../../src/scientific/astronomy/display.ts'
import { type AstroFrame, astroPlane } from '../../../src/scientific/astronomy/frame.ts'
import { reprojectSky } from '../../../src/scientific/astronomy/reproject.ts'
import { createCelestialWcs } from '../../../src/scientific/astronomy/wcs.ts'
import { type FitsHeaderValue, openFits } from '../../../src/scientific/formats/fits.ts'
import { encodeFits } from '../../../src/scientific/formats/fits-writer.ts'

const width = 384
const height = 320
const filterNames = ['F814W', 'F555W', 'F435W'] as const
const element = <T extends HTMLElement = HTMLElement>(id: string) => {
  const item = document.querySelector<T>(`#h-${id}`)
  if (!item) throw new Error(`Missing Hubble control ${id}`)
  return item
}

async function loadFilter(filter: string) {
  const response = await fetch(`/fixtures/astronomy/m51-${filter.toLowerCase()}.fits`)
  if (!response.ok) throw new Error(`Could not load ${filter}`)
  const bytes = await response.arrayBuffer()
  if (bytes.byteLength !== 495360) throw new Error(`Unexpected ${filter} file size`)
  const doc = await openFits(new Uint8Array(bytes))
  const image = await doc.openImage(0)
  const wcs = createCelestialWcs(image.hdu)
  const source = astroPlane(image)
  if (source.width !== width || source.height !== height || image.bitpix !== -32)
    throw new Error(`Unexpected ${filter} image`)
  const frame = await source.read({ x: 0, y: 0, width, height })
  return { filter, wcs, frame, cards: image.hdu.cards }
}

type Band = Awaited<ReturnType<typeof loadFilter>>

// Use separate display planes so the original samples and the WCS-aligned
// values remain unchanged by black point and filter balance adjustments.
function balance(frame: AstroFrame) {
  const sorted = Float64Array.from(frame.data).sort()
  const black = sorted[Math.floor(sorted.length * 0.01)] ?? 0
  const white = sorted[Math.floor(sorted.length * 0.99)] ?? 1
  const data = Float64Array.from(frame.data, (v) => (v - black) / (white - black))
  return { ...frame, data }
}

async function align(band: Band, reference: Band) {
  const { wcs, frame } = band
  const aligned =
    band === reference
      ? frame
      : await reprojectSky({ source: frame, wcs }, { width, height, wcs: reference.wcs })
  return { ...band, aligned, originalDisplay: balance(frame), alignedDisplay: balance(aligned) }
}

type Layer = Awaited<ReturnType<typeof align>>

function exportPlane(layer: Layer, reference: Layer, aligned: boolean) {
  const header: Record<string, FitsHeaderValue> = {
    FILTER: layer.filter,
    OBJECT: 'Whirlpool Galaxy (M51)',
  }
  const sky = aligned ? reference : layer
  for (const { keyword, value } of sky.cards) {
    if (
      value !== undefined &&
      /^(?:CRPIX[12]|CTYPE[12]|CRVAL[12]|CD[12]_[12]|EQUINOX)$/u.test(keyword)
    )
      header[keyword] = value
  }
  for (const { keyword, value } of layer.cards) {
    if (
      value !== undefined &&
      ['TELESCOP', 'INSTRUME', 'BUNIT', 'DATE-OBS', 'EXPTIME', 'PHOTFLAM', 'PHOTPLAM'].includes(
        keyword,
      )
    )
      header[keyword] = value
  }
  const resampled = aligned && layer !== reference
  return {
    dimensions: [width, height],
    values: resampled ? layer.aligned.data : layer.frame.data,
    header,
    comments: [
      'NASA, ESA, S. Beckwith (STScI), and the Hubble Heritage Team',
      '(STScI/AURA) via MAST. https://archive.stsci.edu/prepds/m51/',
      'CC BY 4.0 https://creativecommons.org/licenses/by/4.0/',
    ],
    history: [
      'M51 ACS 0.20 arcsec mosaic. Zero-based crop at (852,1032).',
      'TAN grid only. Omitted SIP terms without a -SIP axis label.',
      resampled
        ? 'Bilinear reprojection to F555W. Missing values are NaN.'
        : 'Original samples in FITS row order.',
    ],
  }
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}

async function setup() {
  const status = element('status')
  const controls = element<HTMLFieldSetElement>('controls')
  const canvas = element<HTMLCanvasElement>('image')
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas is unavailable')
  const [i, v, b] = await Promise.all([
    loadFilter('F814W'),
    loadFilter('F555W'),
    loadFilter('F435W'),
  ])
  status.textContent = 'Aligning the filters…'
  const layers = [await align(i, v), await align(v, v), await align(b, v)] as const
  const [infrared, visible, blue] = layers
  const alignControl = element<HTMLInputElement>('align')
  const brightness = element<HTMLInputElement>('bright')
  const q = element<HTMLInputElement>('q')
  const marker = element('marker')
  const channels = filterNames.map((_, index) => element<HTMLSelectElement>(`chan-${index}`))
  let x = width / 2
  let y = height / 2
  const pixels = new Uint8ClampedArray(width * height * 4)

  const inspect = () => {
    marker.hidden = false
    marker.style.left = `${(100 * (x + 0.5)) / width}%`
    marker.style.top = `${(100 * (height - y - 0.5)) / height}%`
    const sky = visible.wcs.pixelToSky(x, y)
    element('location').textContent =
      `X ${x + 1}  Y ${y + 1} · RA ${sky.lon.toFixed(6)}° · Dec ${sky.lat.toFixed(6)}°`
    const index = y * width + x
    for (const [n, layer] of layers.entries()) {
      const raw = layer.frame.data[index]
      const mapped = layer.aligned.data[index]
      element(`raw-${n}`).textContent = raw?.toPrecision(8) ?? 'Missing'
      element(`mapped-${n}`).textContent =
        mapped !== undefined && Number.isFinite(mapped) ? mapped.toPrecision(8) : 'Missing'
    }
  }
  const redraw = () => {
    const band = (index: number) => {
      const selected = layers[Number(channels[index]?.value)]
      if (!selected) throw new Error('Select a filter')
      return alignControl.checked ? selected.alignedDisplay : selected.originalDisplay
    }
    const gain = 2 ** brightness.valueAsNumber
    element('bright-val').textContent = `${gain.toFixed(2)}×`
    element('q-val').textContent = q.valueAsNumber === 0 ? 'Linear' : q.value
    const rgba = luptonRgb(band(0), band(1), band(2), { stretch: 0.135 / gain, q: q.valueAsNumber })
    // FITS row 1 is at the bottom of the preview and in the saved PNG.
    const stride = width * 4
    for (let row = 0; row < height; row++)
      pixels.set(rgba.subarray(row * stride, (row + 1) * stride), (height - row - 1) * stride)
    ctx.putImageData(new ImageData(pixels, width, height), 0, 0)
    status.textContent = alignControl.checked ? 'Aligned · F555W grid' : 'Original grids'
  }
  const point = (event: PointerEvent) => {
    const rect = canvas.getBoundingClientRect()
    x = Math.max(
      0,
      Math.min(width - 1, Math.floor(((event.clientX - rect.left) * width) / rect.width)),
    )
    y = Math.max(
      0,
      Math.min(
        height - 1,
        height - 1 - Math.floor(((event.clientY - rect.top) * height) / rect.height),
      ),
    )
    inspect()
  }
  canvas.onpointerdown = point
  canvas.onpointermove = (event) => {
    if (event.buttons === 1) point(event)
  }
  canvas.onkeydown = (event) => {
    if (event.key === 'ArrowUp') y = Math.min(y + 1, height - 1)
    else if (event.key === 'ArrowDown') y = Math.max(y - 1, 0)
    else if (event.key === 'ArrowLeft') x = Math.max(x - 1, 0)
    else if (event.key === 'ArrowRight') x = Math.min(x + 1, width - 1)
    else if (event.key === 'Home') x = y = 0
    else return
    event.preventDefault()
    inspect()
  }
  let pending = 0
  controls.oninput = () => {
    if (pending === 0)
      pending = requestAnimationFrame(() => {
        pending = 0
        redraw()
      })
  }
  element('reset').onclick = () => {
    channels.forEach((select, index) => {
      select.value = String(index)
    })
    alignControl.checked = true
    brightness.value = '0'
    q.value = '8'
    redraw()
  }
  const save = async (format: 'fits' | 'png') => {
    controls.disabled = true
    redraw()
    status.textContent = `Writing ${format.toUpperCase()}…`
    try {
      if (format === 'fits') {
        const plane = (layer: Layer) => exportPlane(layer, visible, alignControl.checked)
        const bytes = await encodeFits({
          ...plane(infrared),
          extensions: [plane(visible), plane(blue)],
          checksum: true,
        })
        download(
          new Blob([bytes], { type: 'application/fits' }),
          alignControl.checked ? 'm51-aligned.fits' : 'm51-original.fits',
        )
      } else {
        const [{ createImageLibrary }, { pngCodec }] = await Promise.all([
          import('../../../src/browser.ts'),
          import('../../../src/codec-entries/png.ts'),
        ])
        const blob = await createImageLibrary([pngCodec])
          .fromRaw(new Uint8Array(pixels.buffer), {
            width,
            height,
            format: 'rgba8',
            ownership: 'borrow',
          })
          .png()
          .toBlob()
        download(blob, 'm51.png')
      }
      status.textContent = `${format.toUpperCase()} ready`
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : 'Export failed'
    } finally {
      controls.disabled = false
    }
  }
  element('png').onclick = () => save('png')
  element('fits').onclick = () => save('fits')
  controls.disabled = false
  inspect()
  redraw()
}

export function startHubble() {
  setup().catch((error: unknown) => {
    element('status').textContent =
      error instanceof Error ? error.message : 'Could not open Hubble observations'
  })
}

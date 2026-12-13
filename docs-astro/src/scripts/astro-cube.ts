import {
  type CubeMoments,
  type ExtractedSpectrum,
  extractSpectrum,
  fitsSpectralCube,
  type SpectralCube,
  spectralMoments,
} from '../../../src/scientific/astronomy/cube.ts'
import { zScale } from '../../../src/scientific/astronomy/display.ts'
import { type AstroFrame, asAstroSource } from '../../../src/scientific/astronomy/frame.ts'
import { createCelestialWcs } from '../../../src/scientific/astronomy/wcs.ts'
import { type FitsHeaderValue, openFits } from '../../../src/scientific/formats/fits.ts'
import { encodeFits } from '../../../src/scientific/formats/fits-writer.ts'
import { scientificPaletteTable } from '../../../src/scientific/palettes.ts'

const url =
  'https://raw.githubusercontent.com/astropy/astropy-data/406636dfa28fbb3a844e9ff6440bc98692b8d6f8/l1448/l1448_13co.fits'
const digest = 'de4d44cd2841d34cfe98915ab322f83e302f13b9599ef8629079249e53ad6d49'
const length = 2341440
function element(id: string) {
  const item = document.getElementById(id)
  if (!item) throw new Error(`Missing ${id}`)
  return item
}
function input(id: string) {
  const item = element(id)
  if (!(item instanceof HTMLInputElement)) throw new Error(`Missing input ${id}`)
  return item
}
function canvas(id: string) {
  const item = element(id)
  if (!(item instanceof HTMLCanvasElement)) throw new Error('Missing plot')
  const context = item.getContext('2d')
  if (!context) throw new Error('Canvas is unavailable')
  return context
}
const map = canvas('map'),
  plot = canvas('spectrum')
const status = element('status'),
  save = element('save'),
  mode = element('mode')
if (!(save instanceof HTMLButtonElement) || !(mode instanceof HTMLSelectElement))
  throw new Error('Missing controls')
const first = input('first'),
  last = input('last'),
  channel = input('channel'),
  radius = input('radius')
const lut = scientificPaletteTable('viridis')
const marker = element('target')
let x = 52,
  y = 52
const request = new AbortController()
const message = (error: unknown) => {
  status.textContent = error instanceof Error ? error.message : 'Unable to read cube.'
}

async function remote() {
  const response = await fetch(url, {
    signal: request.signal,
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  })
  if (!response.ok || !response.body)
    throw new Error('Archive unavailable. Choose a local copy below.')
  const reader = response.body.getReader()
  const bytes = new Uint8Array(length)
  let offset = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      bytes.set(value, offset)
      offset += value.length
    }
  } finally {
    await reader.cancel()
  }
  return bytes
}
function spectrumPlot(s: ExtractedSpectrum, lo: number, hi: number, index: number) {
  const values = s.values
  const xmin = 82,
    xmax = 724,
    ymin = 26,
    ymax = 232
  const u = (i: number) => xmin + ((xmax - xmin) * i) / (values.length - 1)
  const min = Math.min(...values),
    max = Math.max(...values)
  const v = (value: number) => ymax - ((value - min) * (ymax - ymin)) / (max - min || 1)
  plot.clearRect(0, 0, 760, 280)
  plot.fillStyle = '#193644'
  plot.fillRect(u(lo - 0.5), ymin, u(hi - lo + 1) - xmin, ymax - ymin)
  plot.fillStyle = '#c2dfe6'
  plot.font = '18px monospace'
  plot.fillText(max.toPrecision(3), 4, ymin + 7)
  plot.fillText(min.toPrecision(3), 4, ymax)
  for (const i of [0, 13, 26, 39, 52]) {
    plot.fillText(((s.coordinates[i] ?? 0) / 1000).toFixed(2), u(i) - 22, 261)
  }
  plot.lineWidth = 2
  plot.strokeStyle = '#eeb86e'
  plot.beginPath()
  plot.moveTo(u(index), ymin)
  plot.lineTo(u(index), ymax)
  plot.stroke()
  plot.lineWidth = 3
  plot.strokeStyle = '#77edd0'
  plot.beginPath()
  for (const [i, val] of values.entries()) plot.lineTo(u(i), v(val))
  plot.stroke()
}
function drawMap(frame: AstroFrame) {
  const [low, high] = zScale(frame)
  element('min').textContent = low.toPrecision(4)
  element('max').textContent = high.toPrecision(4)
  const data = map.createImageData(525, 525)
  for (let i = 0; i < frame.data.length; i++) {
    if (!Number.isFinite(frame.data[i]) || frame.mask?.[i] === 0) continue
    const shade = Math.max(
      0,
      Math.min(255, Math.round((255 * ((frame.data[i] ?? 0) - low)) / (high - low || 1))),
    )
    for (let row = 0; row < 5; row++) {
      let p = 4 * ((104 - Math.floor(i / 105)) * 5 * 525 + row * 525 + (i % 105) * 5)
      for (let dx = 0; dx < 5; dx++, p += 4) {
        data.data[p] = lut[shade * 3] ?? 0
        data.data[p + 1] = lut[shade * 3 + 1] ?? 0
        data.data[p + 2] = lut[shade * 3 + 2] ?? 0
        data.data[p + 3] = 255
      }
    }
  }
  map.putImageData(data, 0, 0)
}
async function install(bytes: Uint8Array<ArrayBuffer>) {
  if (
    bytes.length !== length ||
    Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (v) =>
      v.toString(16).padStart(2, '0'),
    ).join('') !== digest
  )
    throw new Error('This file does not match the L1448 example.')
  const doc = await openFits(bytes)
  const image = await doc.openImage(0)
  const cube = fitsSpectralCube(image)
  const wcs = createCelestialWcs(image.hdu)
  const header: Record<string, FitsHeaderValue> = { OBJECT: 'L1448', WCSAXES: 2 }
  for (const { keyword, value } of image.hdu.cards) {
    if (
      value !== undefined &&
      /^(?:C(?:TYPE|UNIT|RVAL|RPIX|DELT)[12]|LONPOLE|LATPOLE|RADESYS|EQUINOX|(?:PC|CD)[12]_[12])$/.test(
        keyword,
      )
    )
      header[keyword] = value
  }
  // This digest pins 53 x 105 x 105. Cache this small observation for repeated scrubbing.
  const planes: AstroFrame[] = []
  for (let i = 0; i < cube.channels; i++)
    planes.push(
      await asAstroSource(cube.channel(i).source).read({ x: 0, y: 0, width: 105, height: 105 }),
    )
  const local: SpectralCube = {
    ...cube,
    channel(index) {
      const plane = planes[index]
      if (!plane) throw new Error('Missing channel')
      const { center, width } = cube.channel(index)
      return { center, width, source: plane }
    },
  }
  let cache: CubeMoments | undefined
  let range = '',
    version = 0
  async function update() {
    if (!(mode instanceof HTMLSelectElement) || !(save instanceof HTMLButtonElement)) return
    const revision = ++version
    save.disabled = true
    const lo = first.valueAsNumber,
      hi = last.valueAsNumber,
      index = channel.valueAsNumber,
      r = radius.valueAsNumber
    if (
      !first.validity.valid ||
      !last.validity.valid ||
      !Number.isInteger(lo) ||
      !Number.isInteger(hi) ||
      lo > hi
    ) {
      status.textContent = 'Choose a first and last channel between 0 and 52, in order.'
      return
    }
    const selected = mode.value
    const key = `${lo}-${hi}`
    if (selected !== 'channel' && (!cache || range !== key)) {
      const next = await spectralMoments(local, { start: lo, end: hi + 1 })
      if (revision !== version) return
      cache = next
      range = key
    }
    const frame =
      selected === 'channel'
        ? planes[index]
        : selected === 'moment0'
          ? cache?.moment0
          : selected === 'moment1'
            ? cache?.moment1
            : selected === 'moment2'
              ? cache?.moment2
              : cache?.mean
    if (!frame) throw new Error('Missing spectral map')
    const spectrum = await extractSpectrum(local, r > 0 ? { x, y, radius: r } : { x, y })
    if (revision !== version) return
    drawMap(frame)
    spectrumPlot(spectrum, lo, hi, index)
    marker.hidden = false
    marker.style.left = `${((x + 0.5) * 100) / 105}%`
    marker.style.top = `${((104.5 - y) * 100) / 105}%`
    marker.style.width = `${(Math.max(1, 2 * r) * 100) / 105}%`
    element('radius-label').textContent = r > 0 ? `${r} px` : 'One pixel'
    element('velocity').textContent =
      `${index} · ${((spectrum.coordinates[index] ?? 0) / 1000).toFixed(3)} km/s`
    const sky = wcs.pixelToSky(x, y)
    const unit =
      selected === 'moment1'
        ? 'm/s'
        : selected === 'moment2'
          ? '(m/s)²'
          : selected === 'moment0'
            ? 'sample × m/s'
            : 'sample'
    element('pixel').textContent =
      'X ' +
      x +
      ' · Y ' +
      y +
      ' · ' +
      frame.data[y * 105 + x]?.toPrecision(6) +
      ' ' +
      unit +
      ' · RA ' +
      sky.lon.toFixed(4) +
      '° · Dec ' +
      sky.lat.toFixed(4) +
      '°'
    element('sum').textContent =
      'Velocity (km/s) · Channel sum ' +
      spectrum.values[index]?.toPrecision(5) +
      ' · ' +
      spectrum.areas[index]?.toFixed(2) +
      ' px²'
    status.textContent =
      'L1448 · 105 × 105 × 53 · Verified FITS · ' +
      (selected === 'channel' ? 'Single channel' : `${hi - lo + 1} channels integrated`)
    save.disabled = false
    save.onclick = () => {
      const label = selected === 'channel' ? `channel ${index}` : `${selected} channels ${key}`
      void encodeFits({
        dimensions: [105, 105],
        values: frame.data,
        header: {
          ...header,
          BTYPE: selected,
          ...(selected === 'moment1'
            ? { BUNIT: 'm/s' }
            : selected === 'moment2'
              ? { BUNIT: 'm2/s2' }
              : {}),
        },
        history: [
          `L1448 13CO, LSRK optical velocity, ${label}`,
          'Input brightness unit unspecified. Zero-based channels.',
          'Channel step 66.42361 m/s. First channel 2528.19489695 m/s.',
        ],
        checksum: true,
      })
        .then((file) => {
          const link = document.createElement('a')
          link.href = URL.createObjectURL(new Blob([file], { type: 'application/fits' }))
          link.download = `L1448-${label.replaceAll(' ', '-')}.fits`
          link.click()
          setTimeout(() => URL.revokeObjectURL(link.href), 5000)
        })
        .catch(message)
    }
  }
  const refresh = () => {
    void update().catch(message)
  }
  for (const control of [first, last, channel, radius, mode]) control.oninput = refresh
  map.canvas.onclick = (event) => {
    const rect = map.canvas.getBoundingClientRect()
    x = Math.max(0, Math.min(104, Math.floor(((event.clientX - rect.left) * 105) / rect.width)))
    y =
      104 - Math.max(0, Math.min(104, Math.floor(((event.clientY - rect.top) * 105) / rect.height)))
    refresh()
  }
  map.canvas.onkeydown = (e) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return
    e.preventDefault()
    x = Math.min(
      104,
      Math.max(0, x + Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft')),
    )
    y = Math.min(104, Math.max(0, y + Number(e.key === 'ArrowUp') - Number(e.key === 'ArrowDown')))
    refresh()
  }
  await update()
}
export function startCube() {
  input('local').onchange = () => {
    const file = input('local').files?.[0]
    if (!file) return
    if (file.size !== length) {
      status.textContent = 'Choose the original L1448 observation.'
      return
    }
    request.abort()
    void file
      .arrayBuffer()
      .then((data) => install(new Uint8Array(data)))
      .catch(message)
  }
  void remote()
    .then(install)
    .catch((error) => {
      if (!request.signal.aborted) message(error)
    })
}

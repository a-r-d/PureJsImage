import {
  type CubeMoments,
  type ExtractedSpectrum,
  extractSpectrum,
  spectralMoments,
} from '../../../src/scientific/astronomy/cube.ts'
import { zScale } from '../../../src/scientific/astronomy/display.ts'
import { fitsTileDecoders } from '../../../src/scientific/astronomy/fits-tiles.ts'
import type { AstroFrame } from '../../../src/scientific/astronomy/frame.ts'
import { type FitsHdu, openFits } from '../../../src/scientific/formats/fits.ts'
import { encodeFits } from '../../../src/scientific/formats/fits-writer.ts'
import { scientificPaletteTable } from '../../../src/scientific/palettes.ts'
import { readSpectralMap } from './spectral-map.ts'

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
    throw new Error('Archive unavailable. Open a local FITS cube instead.')
  const reader = response.body.getReader()
  const bytes = new Uint8Array(length)
  let offset = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (offset + value.length > length)
        throw new Error('The download does not match the L1448 example.')
      bytes.set(value, offset)
      offset += value.length
    }
  } finally {
    await reader.cancel()
  }
  if (offset !== length) throw new Error('The download does not match the L1448 example.')
  return bytes
}
function spectrumPlot(s: ExtractedSpectrum, lo: number, hi: number, index: number) {
  const values = s.values
  const xmin = 82,
    xmax = 724,
    ymin = 26,
    ymax = 232
  const step = (xmax - xmin) / values.length
  const u = (i: number) => xmin + step * (i + 0.5)
  let min = Infinity,
    max = -Infinity
  for (const val of values)
    if (Number.isFinite(val)) {
      min = Math.min(min, val)
      max = Math.max(max, val)
    }
  if (!Number.isFinite(min)) min = max = 0
  const v = (value: number) => ymax - ((value - min) * (ymax - ymin)) / (max - min || 1)
  plot.clearRect(0, 0, 760, 280)
  plot.fillStyle = '#193644'
  plot.fillRect(u(lo - 0.5), ymin, step * (hi - lo + 1), ymax - ymin)
  plot.fillStyle = '#c2dfe6'
  plot.font = '18px monospace'
  plot.fillText(max.toPrecision(3), 4, ymin + 7)
  plot.fillText(min.toPrecision(3), 4, ymax)
  plot.textAlign = 'center'
  for (const i of new Set([0, Math.floor((values.length - 1) / 2), values.length - 1])) {
    plot.fillText(
      Number(s.coordinates[i]?.toPrecision(8)).toString(),
      Math.min(680, Math.max(82, u(i))),
      261,
      145,
    )
  }
  plot.textAlign = 'left'
  plot.lineWidth = 2
  plot.strokeStyle = '#eeb86e'
  plot.beginPath()
  plot.moveTo(u(index), ymin)
  plot.lineTo(u(index), ymax)
  plot.stroke()
  plot.lineWidth = 3
  plot.strokeStyle = '#77edd0'
  plot.beginPath()
  let drawing = false
  for (const [i, val] of values.entries()) {
    if (!Number.isFinite(val) || !s.mask[i]) {
      drawing = false
      continue
    }
    if (drawing) plot.lineTo(u(i), v(val))
    else {
      plot.moveTo(u(i), v(val))
      plot.fillStyle = '#77edd0'
      plot.fillRect(u(i) - 2, v(val) - 2, 4, 4)
    }
    drawing = true
  }
  plot.stroke()
}
function drawMap(frame: AstroFrame) {
  const { width, height } = frame
  element('viewport').style.maxWidth = `${Math.max(1, Math.round((525 * width) / height))}px`
  map.canvas.width = width
  map.canvas.height = height
  const valid = frame.data.some((value, i) => Number.isFinite(value) && frame.mask?.[i] !== 0)
  const [low, high] = valid ? zScale(frame) : [0, 0]
  element('min').textContent = valid ? low.toPrecision(4) : 'No valid samples'
  element('max').textContent = valid ? high.toPrecision(4) : ''
  const data = map.createImageData(width, height)
  for (let i = 0; i < frame.data.length; i++) {
    if (!Number.isFinite(frame.data[i]) || frame.mask?.[i] === 0) continue
    const shade = Math.max(
      0,
      Math.min(255, Math.round((255 * ((frame.data[i] ?? 0) - low)) / (high - low || 1))),
    )
    const p = 4 * ((height - 1 - Math.floor(i / width)) * width + (i % width))
    data.data[p] = lut[shade * 3] ?? 0
    data.data[p + 1] = lut[shade * 3 + 1] ?? 0
    data.data[p + 2] = lut[shade * 3 + 2] ?? 0
    data.data[p + 3] = 255
  }
  map.putImageData(data, 0, 0)
}
function select(id: string) {
  const control = element(id)
  if (!(control instanceof HTMLSelectElement)) throw new Error('Missing selector')
  return control
}
const units = select('unit'),
  hdus = select('hdu'),
  axes = select('axis'),
  slice = input('fixed')
let active = new AbortController()
function clearMap() {
  active.abort()
  active = new AbortController()
  if (save instanceof HTMLButtonElement) {
    save.disabled = true
    save.onclick = null
  }
  for (const control of [first, last, channel, radius, mode, units]) control.oninput = null
  units.replaceChildren()
  map.canvas.onclick = map.canvas.onkeydown = null
  for (const ctx of [map, plot]) ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height)
  marker.hidden = true
  for (const id of ['pixel', 'sum', 'velocity', 'min', 'max']) element(id).textContent = ''
  status.textContent = 'Reading the selected cube…'
  return active.signal
}

function display(
  data: Awaited<ReturnType<typeof readSpectralMap>>,
  hdu: FitsHdu,
  verified: boolean,
  signal: AbortSignal,
) {
  const { planes, width, height, channels, grid, axis } = data
  const extraIndex = slice.value
  for (const unit of data.units.keys()) units.add(new Option(unit, unit))
  let x = Math.floor(width / 2),
    y = Math.floor(height / 2)
  for (const control of [first, last, channel]) control.max = String(channels - 1)
  first.value = '0'
  last.value = last.max
  channel.value = String(verified ? 25 : Math.floor(channels / 2))
  radius.value = '0'
  select('mode').value = 'channel'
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
      status.textContent = `Choose a first and last channel between 0 and ${channels - 1}, in order.`
      return
    }
    const selected = mode.value
    const cube = data.inUnit(units.value)
    const key = `${lo}-${hi} ${cube.unit}`
    if (selected !== 'channel' && (!cache || range !== key)) {
      cache = undefined
      const next = await spectralMoments(cube, { start: lo, end: hi + 1, signal })
      if (revision !== version || signal.aborted) return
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
    const spectrum = await extractSpectrum(cube, r > 0 ? { x, y, radius: r } : { x, y }, { signal })
    if (revision !== version || signal.aborted) return
    drawMap(frame)
    spectrumPlot(spectrum, lo, hi, index)
    marker.hidden = false
    marker.style.left = `${((x + 0.5) * 100) / width}%`
    marker.style.top = `${((height - y - 0.5) * 100) / height}%`
    marker.style.width = `${(Math.max(1, 2 * r) * 100) / width}%`
    element('radius-label').textContent = r > 0 ? `${r} px` : 'One pixel'
    element('velocity').textContent =
      `${index} · ${Number(spectrum.coordinates[index]?.toPrecision(10))} ${cube.unit}`
    const unit =
      selected === 'moment1'
        ? cube.unit
        : selected === 'moment2'
          ? `(${cube.unit})**2`
          : selected === 'moment0'
            ? cube.intensityUnit
              ? `${cube.intensityUnit} ${cube.unit}`
              : undefined
            : cube.intensityUnit
    const label = unit ?? (selected === 'moment0' ? `sample × ${cube.unit}` : 'sample')
    const k = y * width + x
    const value =
      Number.isFinite(frame.data[k]) && frame.mask?.[k] !== 0
        ? `${frame.data[k]?.toPrecision(6)} ${label}`
        : 'No data'
    let sky = 'No sky grid'
    if (grid) {
      try {
        const { lon, lat } = grid.wcs.pixelToSky(x, y)
        sky = `${grid.wcs.frame} ${lon.toFixed(4)}°, ${lat.toFixed(4)}°`
      } catch {
        sky = 'Outside sky projection'
      }
    }
    element('pixel').textContent = `X ${x} · Y ${y} · ${value} · ${sky}`
    const sum = spectrum.mask[index]
      ? `${spectrum.values[index]?.toPrecision(5)} ${spectrum.intensityUnit ?? 'sample'}`
      : 'No data'
    element('sum').textContent =
      axis.type +
      ' (' +
      cube.unit +
      ') · Channel sum ' +
      sum +
      ' · ' +
      spectrum.areas[index]?.toFixed(2) +
      ' px²'
    status.textContent =
      (verified ? 'L1448 · Verified FITS' : 'Local FITS') +
      ' · ' +
      width +
      ' × ' +
      height +
      ' × ' +
      channels +
      ' · ' +
      (selected === 'channel' ? 'Single channel' : `${hi - lo + 1} channels integrated`) +
      (grid ? '' : ' · Export without sky coordinates')
    save.disabled = false
    save.onclick = () => {
      const selection =
        selected === 'channel' ? `channel ${index}` : `${selected} channels ${lo}-${hi}`
      const history = [
        `HDU ${hdu.index} ${selection} (zero-based).`,
        'Spectral axis ' +
          axes.value +
          ' ' +
          axis.type +
          ' ' +
          (axis.referenceFrame ?? '') +
          ' in ' +
          cube.unit,
        'First ' +
          cube.channel(0).center.toPrecision(13) +
          ' step ' +
          (axis.step * (data.units.get(cube.unit) ?? 1)).toPrecision(13),
        grid ? 'Primary sky grid retained.' : 'No supported sky grid.',
      ]
      if (hdu.dimensions.length === 4) history.push(`Other axis index ${extraIndex} (zero-based).`)
      if (!cube.intensityUnit) history.push('Input brightness unit unspecified.')
      if (verified) history.push('L1448 13CO, Astropy data.')
      void encodeFits({
        dimensions: [width, height],
        values: frame.data,
        checksum: true,
        history,
        header: {
          ...grid?.cards,
          BTYPE: selected,
          ...(unit && unit.length <= 60 ? { BUNIT: unit } : {}),
        },
      })
        .then((file) => {
          if (signal.aborted) return
          const link = document.createElement('a')
          link.href = URL.createObjectURL(new Blob([file], { type: 'application/fits' }))
          link.download = `${(verified ? 'L1448-' : 'cube-') + selection.replaceAll(' ', '-')}.fits`
          link.click()
          setTimeout(() => URL.revokeObjectURL(link.href), 5000)
        })
        .catch(message)
    }
  }
  const refresh = () => {
    void update().catch((error) => {
      if (!signal.aborted) message(error)
    })
  }
  for (const control of [first, last, channel, radius, mode, units]) control.oninput = refresh
  map.canvas.onclick = (event) => {
    const rect = map.canvas.getBoundingClientRect()
    x = Math.max(
      0,
      Math.min(width - 1, Math.floor(((event.clientX - rect.left) * width) / rect.width)),
    )
    y =
      height -
      1 -
      Math.max(
        0,
        Math.min(height - 1, Math.floor(((event.clientY - rect.top) * height) / rect.height)),
      )
    refresh()
  }
  map.canvas.onkeydown = (e) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return
    e.preventDefault()
    x = Math.min(
      width - 1,
      Math.max(0, x + Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft')),
    )
    y = Math.min(
      height - 1,
      Math.max(0, y + Number(e.key === 'ArrowUp') - Number(e.key === 'ArrowDown')),
    )
    refresh()
  }
  refresh()
}

async function install(bytes: Uint8Array<ArrayBuffer>, verified: boolean, signal: AbortSignal) {
  if (
    verified &&
    Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (v) =>
      v.toString(16).padStart(2, '0'),
    ).join('') !== digest
  )
    throw new Error('This file does not match the L1448 example.')
  const doc = await openFits(bytes, {
    tileDecoders: fitsTileDecoders,
    maxInputBytes: 32 * 1024 * 1024,
    maxDecodedBytes: 64 * 1024 * 1024,
    signal,
  })
  if (signal.aborted) return
  for (const hdu of doc.hdus) {
    if (!hdu.canOpenScientificRaster || ![3, 4].includes(hdu.dimensions.length)) continue
    const name = hdu.cards.find((c) => c.keyword === 'EXTNAME')?.value
    hdus.add(
      new Option(
        `HDU ${hdu.index} ${name ?? ''} · ${hdu.dimensions.join(' × ')}`,
        String(hdu.index),
      ),
    )
  }
  if (!hdus.options.length)
    throw new Error('Choose a FITS image with three or four axes and a linear spectral axis.')
  function loadMap() {
    const next = clearMap()
    const hdu = doc.hdus[Number(hdus.value)]
    if (!hdu) return
    const number = Number(axes.value)
    const extra = number === 4 ? 3 : 4
    element('fixed-label').hidden = hdu.dimensions.length === 3
    slice.max = String((hdu.dimensions[extra - 1] ?? 1) - 1)
    element('extra').textContent = `Axis ${extra} index (0–${slice.max})`
    if (!slice.validity.valid || !Number.isInteger(slice.valueAsNumber)) {
      status.textContent = `Choose a valid index for axis ${extra}.`
      return
    }
    void readSpectralMap(doc, hdu, number, slice.valueAsNumber, next)
      .then((data) => {
        if (!next.aborted) display(data, hdu, verified, next)
      })
      .catch((error) => {
        if (!next.aborted) message(error)
      })
  }
  hdus.onchange = () => {
    const hdu = doc.hdus[Number(hdus.value)]
    if (!hdu) return
    axes.replaceChildren()
    for (let i = 1; i <= hdu.dimensions.length; i++) {
      const type = hdu.cards.find((c) => c.keyword === `CTYPE${i}`)?.value
      if (typeof type === 'string' && /^(FREQ|WAVE|VRAD|VOPT|VELO)$/u.test(type))
        axes.add(new Option(`${i} · ${type}`, String(i)))
    }
    slice.value = '0'
    if (!axes.options.length) {
      clearMap()
      element('fixed-label').hidden = true
      status.textContent = 'Select an HDU with a separable FREQ, WAVE, VRAD, VOPT or VELO axis.'
      return
    }
    loadMap()
  }
  axes.onchange = () => {
    slice.value = '0'
    loadMap()
  }
  slice.oninput = loadMap
  hdus.dispatchEvent(new Event('change'))
}

export function startCube() {
  function open(file?: File) {
    const signal = clearMap()
    hdus.onchange = axes.onchange = slice.oninput = null
    hdus.replaceChildren()
    axes.replaceChildren()
    element('fixed-label').hidden = true
    if (file && file.size > 32 * 1024 * 1024) {
      status.textContent = 'Choose a FITS file up to 32 MiB.'
      return
    }
    if (!file) status.textContent = 'Reading L1448 from the Astropy data archive (2.34 MB)…'
    const bytes = file ? file.arrayBuffer().then((buffer) => new Uint8Array(buffer)) : remote()
    void bytes
      .then((data) => {
        if (!signal.aborted) return install(data, !file, signal)
      })
      .catch((error) => {
        if (!signal.aborted) message(error)
      })
  }
  input('local').onchange = () => {
    const file = input('local').files?.[0]
    if (!file) return
    request.abort()
    open(file)
  }
  open()
}

import type {
  MeasurementPreview,
  MeasurementRoi,
  PeakRatioRequest,
} from '../../../../src/analysis/measurements/index.ts'
import { clamp, extent, intervals, type Point, type Trace, within } from './spectral-model.ts'

export interface PlotArea {
  left: number
  top: number
  width: number
  height: number
}
export interface SpectrumArea extends PlotArea {
  min: number
  max: number
}

export function numberLabel(value: number, precision = 6) {
  return Number.isFinite(value) ? String(Number(value.toPrecision(precision))) : 'Invalid'
}

const palette = ['#161944', '#3a3c93', '#326bb4', '#15989e', '#37bb7b', '#96d85f', '#ffeb80']
function colorRamp(c: CanvasRenderingContext2D, left: number, right: number) {
  const ramp = c.createLinearGradient(left, 0, right, 0)
  for (const [i, stop] of palette.entries()) ramp.addColorStop(i / (palette.length - 1), stop)
  return ramp
}

function surface(canvas: HTMLCanvasElement) {
  const { width, height } = canvas.getBoundingClientRect()
  const scale = Math.min(2, devicePixelRatio || 1)
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Canvas drawing is unavailable in this browser.')
  context.scale(scale, scale)
  const style = getComputedStyle(canvas)
  const color = (token: string) => style.getPropertyValue(`--${token}`).trim()
  context.font = '12px system-ui, sans-serif'
  context.textBaseline = 'middle'
  return { context, width, height, color }
}

function line(c: CanvasRenderingContext2D, x: number, y: number, x2: number, y2: number) {
  c.beginPath()
  c.moveTo(x, y)
  c.lineTo(x2, y2)
  c.stroke()
}

function paintCells(result: MeasurementPreview, product: number) {
  const { width, height } = result.request.roi
  const cells = document.createElement('canvas')
  cells.width = 256
  cells.height = 1
  const ctx = cells.getContext('2d')
  if (!ctx) throw new Error('Canvas drawing is unavailable.')
  const pixels = width * height
  const offset = product * pixels
  let min = Infinity,
    max = -Infinity,
    invalid = 0
  for (let i = offset; i < offset + pixels; i++) {
    const value = result.values[i]
    if (!result.mask[i] || value === undefined || !Number.isFinite(value)) invalid++
    else {
      if (value < min) min = value
      if (value > max) max = value
    }
  }
  ctx.fillStyle = colorRamp(ctx, 0, 256)
  ctx.fillRect(0, 0, 256, 1)
  const table = new Uint32Array(ctx.getImageData(0, 0, 256, 1).data.buffer)
  cells.width = width
  cells.height = height
  const frame = ctx.createImageData(width, height)
  const colors = new Uint32Array(frame.data.buffer)
  const missing = new Uint32Array(Uint8Array.of(235, 60, 144, 255).buffer)[0] ?? 0
  for (let i = 0; i < pixels; i++) {
    const value = result.values[offset + i]
    if (!result.mask[offset + i] || value === undefined || !Number.isFinite(value)) {
      colors[i] = missing
    } else {
      const index = min === max ? 128 : Math.round(255 * ((value - min) / (max - min)))
      colors[i] = table[index] ?? missing
    }
  }
  ctx.putImageData(frame, 0, 0)
  return { cells, min, max, invalid }
}

export function paintMap(canvas: HTMLCanvasElement, result: MeasurementPreview, product: number) {
  const { context: c, width: w, height: h, color } = surface(canvas)
  const { roi } = result.request
  const { cells, min, max, invalid } = paintCells(result, product)
  const { width, height } = roi
  const availableWidth = w - 54
  const availableHeight = h - 85
  const scale = Math.min(availableWidth / width, availableHeight / height)
  const area = {
    left: 38 + (availableWidth - width * scale) / 2,
    top: 10 + (availableHeight - height * scale) / 2,
    width: width * scale,
    height: height * scale,
  }
  c.fillStyle = color('surface')
  c.fillRect(0, 0, w, h)
  c.imageSmoothingEnabled = false
  c.drawImage(cells, area.left, area.top, area.width, area.height)
  c.fillStyle = color('text-soft')
  c.strokeStyle = color('line-strong')
  c.textAlign = 'center'
  const ticks = (start: number, size: number, axis: 'x' | 'y') => {
    const end = axis === 'x' ? area.width : area.height
    const n = Math.max(1, Math.min(size, Math.floor(end / (axis === 'x' ? 60 : 36))))
    for (let i = 0; i < n; i++) {
      const index = n === 1 ? 0 : Math.round(((size - 1) * i) / (n - 1))
      const pos = ((index + 0.5) * end) / size
      if (axis === 'x') {
        const edge = area.top + area.height
        line(c, area.left + pos, edge, area.left + pos, edge + 4)
        c.fillText(String(start + index), area.left + pos, edge + 14)
      } else {
        line(c, area.left - 4, area.top + pos, area.left, area.top + pos)
        c.fillText(String(start + index), area.left - 7, area.top + pos)
      }
    }
  }
  ticks(roi.x, width, 'x')
  c.textAlign = 'right'
  ticks(roi.y, height, 'y')
  const bottom = h - 36,
    left = 38,
    right = w - 16
  c.textAlign = 'left'
  if (invalid === width * height) {
    c.fillText('No valid pixels', left, bottom + 12)
  } else {
    c.fillStyle = min === max ? '#15989e' : colorRamp(c, left, right)
    c.fillRect(left, bottom, right - left, 10)
    c.fillStyle = color('text')
    if (min !== max) {
      c.fillText(numberLabel(min, 4), left, bottom + 24)
      c.textAlign = 'right'
      c.fillText(numberLabel(max, 4), right, bottom + 24)
    }
    c.textAlign = 'center'
    c.fillText(numberLabel(min / 2 + max / 2, 4), (left + right) / 2, bottom + 24)
  }
  return { area, invalid, min, max }
}

export function mapPoint(at: Point, area: PlotArea, roi: MeasurementRoi) {
  const x = clamp(Math.floor(((at.x - area.left) * roi.width) / area.width), 0, roi.width - 1)
  const y = clamp(Math.floor(((at.y - area.top) * roi.height) / area.height), 0, roi.height - 1)
  return { x: x + roi.x, y: y + roi.y }
}

export function crosshair(
  canvas: HTMLCanvasElement,
  area: PlotArea,
  roi: MeasurementRoi,
  at: Point,
  reference?: Point,
  drag?: MeasurementRoi,
) {
  const { context: c } = surface(canvas)
  const dx = area.width / roi.width,
    dy = area.height / roi.height
  function mark(p: Point, locked: boolean) {
    if (!within(p, roi)) return
    const x = area.left + (p.x - roi.x + 0.5) * dx
    const y = area.top + (p.y - roi.y + 0.5) * dy
    for (const weight of [3, 1]) {
      c.strokeStyle = weight === 3 ? 'rgba(5,9,31,.65)' : locked ? '#ffd067' : '#fff'
      c.lineWidth = weight
      if (!locked) {
        line(c, area.left, y, x - 6, y)
        line(c, x + 6, y, area.left + area.width, y)
        line(c, x, area.top, x, y - 6)
        line(c, x, y + 6, x, area.top + area.height)
      }
      c.beginPath()
      if (locked) c.rect(x - 6, y - 6, 12, 12)
      else c.arc(x, y, 5, 0, Math.PI * 2)
      c.stroke()
    }
  }
  if (reference) mark(reference, true)
  mark(at, false)
  if (drag) {
    const x = area.left + (drag.x - roi.x) * dx,
      y = area.top + (drag.y - roi.y) * dy
    c.fillStyle = 'rgba(255,255,255,0.18)'
    c.fillRect(x, y, dx * drag.width, dy * drag.height)
    c.setLineDash([5, 3])
    c.strokeStyle = 'white'
    c.lineWidth = 2
    c.strokeRect(x, y, dx * drag.width, dy * drag.height)
  }
}

export const spectrumX = (area: SpectrumArea, value: number) =>
  area.left + area.width * ((value - area.min) / (area.max - area.min))

export function paintSpectrum(
  canvas: HTMLCanvasElement,
  trace: Trace,
  reference: Trace | undefined,
  request: PeakRatioRequest | undefined,
  handles: readonly HTMLButtonElement[],
) {
  const { context: c, width: w, height: h, color } = surface(canvas)
  const points = trace.data
  const { min, max } = extent(points.coordinates)
  const area = {
    left: w > 385 ? 53 : 43,
    top: 58,
    width: w - (w > 385 ? 79 : 66),
    height: h - 108,
    min,
    max: max === min ? min + 1 : max,
  }
  const primary = extent(points.values)
  const second = reference ? extent(reference.data.values) : primary
  const minValue = Math.min(primary.min, second.min, 0)
  const maxValue = Math.max(primary.max, second.max, 0)
  const range = maxValue - minValue || 1
  const x = (n: number) => spectrumX(area, n)
  const y = (n: number) => area.top + area.height - area.height * ((n - minValue) / range)
  c.fillStyle = color('text-soft')
  c.strokeStyle = color('line')
  for (let tick = 0; tick <= 4; tick++) {
    const value = minValue + (range * tick) / 4
    c.textAlign = 'right'
    c.fillText(numberLabel(value, 3), area.left - 7, y(value), area.left - 8)
    line(c, area.left, y(value), area.left + area.width, y(value))
  }
  c.textAlign = 'center'
  const divisions = w > 400 ? 5 : 3
  for (let i = 0; i <= divisions; i++) {
    const value = min + ((area.max - min) * i) / divisions
    const pos = x(value)
    line(c, pos, area.top, pos, area.top + area.height)
    c.fillText(
      numberLabel(value, 5),
      pos,
      area.top + area.height + 15,
      Math.min(60, area.width / divisions - 3),
    )
  }
  c.fillText(
    request
      ? `${request.spectralAxis === 'energy' ? 'Energy' : 'Raman shift'} (${request.unit})`
      : 'Channel index',
    area.width / 2 + area.left,
    h - 10,
  )
  if (request) {
    const occupied: { left: number; tier: number }[] = []
    for (const [i, key] of intervals.entries()) {
      const button = handles[i]
      if (!button) continue
      const shade = getComputedStyle(button).backgroundColor
      const { from, to } = request[key]
      if (!Number.isFinite(from + to)) continue
      const start = x(clamp(from, min, max)),
        end = x(clamp(to, min, max))
      const center = (start + end) / 2
      let left = clamp(center, 19, w - 19)
      let tier = 0
      // Keep every handle reachable even when all four centers coincide.
      for (const delta of [0, 38, -38, 76, -76, 114, -114]) {
        const candidate = clamp(center + delta, 19, w - 19)
        const hits = occupied.filter((slot) => Math.abs(slot.left - candidate) < 37)
        if (hits.some((slot) => slot.tier === 0) && hits.some((slot) => slot.tier === 1)) continue
        tier = hits.some((slot) => slot.tier === 0) ? 1 : 0
        left = candidate
        break
      }
      occupied.push({ left, tier })
      button.style.left = `${left}px`
      button.style.top = `${tier % 2 ? 28 : 1}px`
      button.hidden = false
      c.fillStyle = shade
      c.globalAlpha = 0.12
      c.fillRect(start - 1, area.top, Math.max(3, end - start + 2), area.height)
      c.globalAlpha = 0.8
      c.strokeStyle = shade
      line(c, left, tier % 2 ? 51 : 24, center, area.top)
      c.lineWidth = 1.5
      line(c, start, area.top, end, area.top)
      c.lineWidth = 1
      if (i % 2) c.setLineDash([4, 3])
      line(c, start, area.top, start, area.top + area.height)
      if (start !== end) line(c, end, area.top, end, area.top + area.height)
      c.setLineDash([])
      c.globalAlpha = 1
    }
  } else for (const button of handles) button.hidden = true
  function plot(series: Trace, compare: boolean) {
    const { coordinates, values } = series.data
    c.lineWidth = compare ? 1.8 : 2
    c.lineJoin = 'round'
    c.strokeStyle = compare ? color('orange') : color('text')
    c.setLineDash(compare ? [6, 4] : [])
    c.beginPath()
    let gap = true
    for (let i = 0; i < values.length; i++) {
      const value = values[i],
        pos = coordinates[i]
      if (pos === undefined || value === undefined || !Number.isFinite(value)) {
        gap = true
        continue
      }
      if (gap) c.moveTo(x(pos), y(value))
      else c.lineTo(x(pos), y(value))
      gap = false
    }
    c.stroke()
    if (coordinates.length <= 24) {
      c.setLineDash([])
      c.fillStyle = c.strokeStyle
      for (const [i, pos] of coordinates.entries()) {
        const value = values[i]
        if (value === undefined || !Number.isFinite(value)) continue
        c.beginPath()
        c.arc(x(pos), y(value), 3.7, 0, 2 * Math.PI)
        c.fill()
      }
    }
  }
  if (reference) plot(reference, true)
  plot(trace, false)
  return area
}

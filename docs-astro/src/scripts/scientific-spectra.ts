import type { RegionSpectrum } from '../../../src/scientific/index.ts'
import type {
  ScientificCrop,
  SpectrumRegion,
  ScientificWorkerResponse,
} from './scientific-types.ts'

interface Trace {
  readonly region: SpectrumRegion
  readonly level: number
  readonly spectrum: RegionSpectrum
}

type Slot = 0 | 1
type Interval = readonly [number, number]
type Point = readonly [number, number]

const short = (value: number) =>
  Number.isFinite(value) ? String(Number(value.toPrecision(6))) : 'missing'
const describe = ({ x, y, width, height }: SpectrumRegion, level: number) =>
  `${level ? `level ${level} · ` : ''}(${x}, ${y}) · ${width} × ${height}`
const between = (start: Point, end: Point): SpectrumRegion => ({
  x: Math.min(start[0], end[0]),
  y: Math.min(start[1], end[1]),
  width: Math.abs(end[0] - start[0]) + 1,
  height: Math.abs(end[1] - start[1]) + 1,
})
const clamp = (n: number, max: number) => Math.max(0, Math.min(max, n))

// The image has object-fit: contain. Ignore letterboxing on both axes.
const imageBox = (image: HTMLCanvasElement) => {
  const box = image.getBoundingClientRect()
  const scale = Math.min(box.width / image.width, box.height / image.height)
  return {
    scale,
    x: box.x + (box.width - scale * image.width) / 2,
    y: box.y + (box.height - scale * image.height) / 2,
  }
}
export const imagePoint = (
  image: HTMLCanvasElement,
  event: MouseEvent,
  clip: boolean,
): Point | undefined => {
  const box = imageBox(image)
  if (!box.scale) return
  const x = Math.floor((event.clientX - box.x) / box.scale),
    y = Math.floor((event.clientY - box.y) / box.scale)
  if (!clip && (x < 0 || y < 0 || x >= image.width || y >= image.height)) return
  return [clamp(x, image.width - 1), clamp(y, image.height - 1)]
}

const download = (traces: readonly (Trace | undefined)[]) => {
  const first = traces[0] ?? traces[1]
  if (!first) return
  const { coordinates, coordinateUnit, valueUnit } = first.spectrum
  const quote = (field: string) => `"${field.replace(/[\r\n]+/gu, ' ').replaceAll('"', '""')}"`
  const fields = [quote(`coordinate${coordinateUnit ? ` (${coordinateUnit})` : ''}`)]
  for (const [index, trace] of traces.entries()) {
    if (trace)
      fields.push(
        quote(
          `${index ? 'B' : 'A'} mean${valueUnit ? ` (${valueUnit})` : ''} ${describe(trace.region, trace.level)}`,
        ),
      )
  }
  const lines = [fields.join(',')]
  for (let i = 0; i < coordinates.length; i++) {
    let line = String(coordinates[i])
    for (const trace of traces)
      if (trace) {
        const value = trace.spectrum.values[i]
        line += `,${Number.isFinite(value) ? String(value) : ''}`
      }
    lines.push(line)
  }
  const url = URL.createObjectURL(
    new Blob([`${lines.join('\r\n')}\r\n`], { type: 'text/csv;charset=utf-8' }),
  )
  const link = document.createElement('a')
  link.href = url
  link.download = 'region-spectra.csv'
  link.click()
  URL.revokeObjectURL(url)
}

export function createSpectrumPanel(
  image: HTMLCanvasElement,
  request: (token: number, region: SpectrumRegion) => void,
  cancel: () => void,
  applyWindow: (from: number, to: number) => void,
) {
  const element = (id: string) => {
    const node = document.getElementById(id)
    if (!node) throw new Error(`Missing spectrum control ${id}`)
    return node
  }
  const panel = element('scientific-spectra')
  const plot = element('spectrum-plot')
  const save = element('spectrum-export')
  if (!(plot instanceof HTMLCanvasElement) || !(save instanceof HTMLButtonElement))
    throw new Error('Missing spectrum plot or CSV button')
  const result = element('spectrum-result')
  const cursor = element('spectrum-cursor')
  const status = element('spectrum-status')
  const buttons = [element('spectrum-a'), element('spectrum-b')] as const
  const markers = [element('spectrum-marker-a'), element('spectrum-marker-b')] as const
  const legends = [element('spectrum-legend-a'), element('spectrum-legend-b')] as const
  const inputs = ['x', 'y', 'w', 'h'].map((id) => {
    const input = element(`spectrum-${id}`)
    if (!(input instanceof HTMLInputElement)) throw new Error('Missing region coordinates')
    return input
  })
  const traces: [Trace | undefined, Trace | undefined] = [undefined, undefined]
  let slot: Slot = 0
  let token = 0
  let pending: { slot: Slot; region: SpectrumRegion } | undefined
  let start: Point | undefined
  let windowStart: number | undefined
  let selected: Interval | undefined
  let viewport: ScientificCrop | undefined
  let domain: Interval = [0, 1]
  const left = 68,
    right = 18
  const axisName = () => (traces[0] ?? traces[1])?.spectrum.coordinateUnit ?? ''
  const active = (current: Slot) => {
    slot = current
    for (const [i, button] of buttons.entries())
      button.setAttribute('aria-pressed', String(i === slot))
  }
  const point = (event: PointerEvent, clip: boolean): Point | undefined => {
    const pixel = imagePoint(image, event, clip)
    if (!pixel || !viewport) return pixel
    return [pixel[0] + viewport.x, pixel[1] + viewport.y]
  }
  const mark = (index: Slot, region?: SpectrumRegion) => {
    const marker = markers[index]
    marker.hidden = !region || panel.hidden
    if (!region || panel.hidden) return
    const box = imageBox(image)
    const stage = image.parentElement?.getBoundingClientRect()
    if (!stage) return
    marker.style.left = `${box.x - stage.x + (region.x - (viewport?.x ?? 0)) * box.scale}px`
    marker.style.top = `${box.y - stage.y + (region.y - (viewport?.y ?? 0)) * box.scale}px`
    marker.style.width = `${region.width * box.scale}px`
    marker.style.height = `${region.height * box.scale}px`
  }
  const draw = (interval = selected) => {
    const first = traces[0] ?? traces[1]
    result.hidden = !first
    save.disabled = !first
    if (!first || panel.hidden) return
    const width = plot.clientWidth,
      height = plot.clientHeight
    if (width <= left + right || !height) return
    const ratio = Math.min(3, window.devicePixelRatio || 1)
    plot.width = Math.ceil(width * ratio)
    plot.height = Math.ceil(height * ratio)
    const ctx = plot.getContext('2d')
    if (!ctx) return
    ctx.scale(ratio, ratio)
    const bottom = height - 32,
      top = 22
    const ink = getComputedStyle(panel)
    const { coordinates, valueUnit } = first.spectrum
    let lo = Infinity,
      hi = -Infinity,
      low = Infinity,
      high = -Infinity
    for (const x of coordinates) {
      lo = Math.min(lo, x)
      hi = Math.max(hi, x)
    }
    for (const trace of traces)
      if (trace)
        for (const y of trace.spectrum.values) {
          if (Number.isFinite(y)) {
            low = Math.min(low, y)
            high = Math.max(high, y)
          }
        }
    if (lo === hi) {
      lo--
      hi++
    }
    domain = [lo, hi]
    if (low === Infinity) {
      low = 0
      high = 1
    }
    if (low === high) {
      low--
      high++
    }
    const px = (x: number) => left + clamp((x - lo) / (hi - lo), 1) * (width - left - right)
    const py = (y: number) => bottom - ((y - low) / (high - low)) * (bottom - top)
    ctx.font = '11px monospace'
    ctx.textAlign = 'right'
    for (let i = 0; i <= 4; i++) {
      const tick = low + ((high - low) * i) / 4
      ctx.fillStyle = ink.getPropertyValue('--line')
      ctx.fillRect(left, py(tick), width - left - right, 1)
      ctx.fillStyle = ink.color
      ctx.fillText(short(tick), left - 7, py(tick) + 3, left - 10)
    }
    ctx.textAlign = 'left'
    ctx.fillText(valueUnit ? `Mean · ${valueUnit}` : 'Mean', left, 13, width - left - right)
    ctx.fillText(short(lo), left, height - 10)
    ctx.textAlign = 'right'
    ctx.fillText(short(hi), width - right, height - 10)
    ctx.textAlign = 'center'
    ctx.fillText(
      axisName(),
      (left + width - right) / 2,
      height - 10,
      Math.max(1, width - left - right - 118),
    )
    if (interval && interval[0] <= hi && interval[1] >= lo) {
      ctx.fillStyle = ink.getPropertyValue('--brand')
      ctx.globalAlpha = 0.15
      ctx.fillRect(
        px(interval[0]),
        top,
        Math.max(2, px(interval[1]) - px(interval[0])),
        bottom - top,
      )
      ctx.globalAlpha = 1
    }
    for (const [index, trace] of traces.entries()) {
      if (!trace) continue
      ctx.strokeStyle = ctx.fillStyle = ink.getPropertyValue(index ? '--coral' : '--ocean')
      ctx.lineWidth = 2
      ctx.setLineDash(index ? [7, 3] : [])
      ctx.beginPath()
      let gap = true
      for (const [i, value] of trace.spectrum.values.entries()) {
        if (!Number.isFinite(value)) {
          gap = true
          continue
        }
        const x = px(coordinates[i] ?? 0),
          y = py(value)
        if (gap) ctx.moveTo(x, y)
        else ctx.lineTo(x, y)
        if (gap || coordinates.length <= 64) ctx.fillRect(x - 2, y - 2, 4, 4)
        gap = false
      }
      ctx.stroke()
    }
  }
  const stop = () => {
    token++
    if (pending) {
      cancel()
      mark(pending.slot, traces[pending.slot]?.region)
      pending = undefined
    }
    start = undefined
    windowStart = undefined
    status.textContent = ''
  }
  const clear = () => {
    stop()
    active(0)
    traces.fill(undefined)
    cursor.textContent = ''
    for (const node of [...markers, ...legends]) node.hidden = true
    draw()
  }
  const read = (region: SpectrumRegion) => {
    stop()
    pending = { slot, region }
    mark(slot, region)
    status.textContent = `Reading region ${slot ? 'B' : 'A'}…`
    request(token, region)
  }
  const receive = (
    response: Extract<ScientificWorkerResponse, { type: 'spectrum' | 'spectrum-error' }>,
  ) => {
    if (response.token !== token || !pending) return
    const { slot: index, region } = pending
    pending = undefined
    if (response.type === 'spectrum-error') {
      status.textContent = response.message
      mark(index, traces[index]?.region)
      return
    }
    const { spectrum } = response
    const level = viewport?.resolutionLevel ?? 0
    traces[index] = { region, spectrum, level }
    legends[index].textContent = `${index ? 'B' : 'A'} ${describe(region, level)}`
    legends[index].hidden = false
    status.textContent = spectrum.values.some(Number.isFinite)
      ? ''
      : 'This region has no complete channels.'
    cursor.textContent = ''
    active(index === 0 ? 1 : 0)
    draw()
  }
  image.addEventListener('pointerdown', (event) => {
    if (panel.hidden || event.button !== 0 || !event.isPrimary) return
    start = point(event, false)
    if (start) image.setPointerCapture(event.pointerId)
  })
  image.addEventListener('pointermove', (event) => {
    if (!start || !event.isPrimary) return
    const end = point(event, true)
    if (end) mark(slot, between(start, end))
  })
  image.addEventListener('pointercancel', () => {
    start = undefined
    mark(slot, traces[slot]?.region)
  })
  image.addEventListener('pointerup', (event) => {
    if (!start || !event.isPrimary) return
    const end = point(event, true)
    if (end) read(between(start, end))
    start = undefined
  })
  const nearest = (event: PointerEvent) => {
    const spectrum = (traces[0] ?? traces[1])?.spectrum
    if (!spectrum) return
    const r = plot.getBoundingClientRect()
    const x =
      domain[0] +
      clamp((event.clientX - r.left - left) / (r.width - left - right), 1) * (domain[1] - domain[0])
    let distance = Infinity,
      index = 0,
      center = 0
    for (const [i, v] of spectrum.coordinates.entries()) {
      const d = Math.abs(x - v)
      if (d < distance) {
        index = i
        distance = d
        center = v
      }
    }
    const texts = [`${short(center)} ${axisName()}`]
    traces.forEach((trace, i) => {
      if (trace) texts.push((i ? 'B ' : 'A ') + short(trace.spectrum.values[index] ?? NaN))
    })
    cursor.textContent = texts.join(' · ')
    return center
  }
  plot.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || !event.isPrimary) return
    windowStart = nearest(event)
    plot.setPointerCapture(event.pointerId)
  })
  plot.addEventListener('pointermove', (event) => {
    if (!event.isPrimary) return
    const v = nearest(event)
    if (windowStart !== undefined && v !== undefined)
      draw([Math.min(windowStart, v), Math.max(windowStart, v)])
  })
  plot.addEventListener('pointercancel', () => {
    windowStart = undefined
    draw()
  })
  plot.addEventListener('pointerup', (event) => {
    if (windowStart === undefined || !event.isPrimary) return
    const end = nearest(event)
    if (end !== undefined) applyWindow(Math.min(windowStart, end), Math.max(windowStart, end))
    windowStart = undefined
  })
  buttons[0].addEventListener('click', () => active(0))
  buttons[1].addEventListener('click', () => active(1))
  element('spectrum-clear').addEventListener('click', clear)
  save.addEventListener('click', () => download(traces))
  element('spectrum-form').addEventListener('submit', (event) => {
    event.preventDefault()
    const [x = 0, y = 0, width = 1, height = 1] = inputs.map((input) => input.valueAsNumber)
    const left = viewport?.x ?? 0,
      top = viewport?.y ?? 0
    if (x < left || y < top || x + width > left + image.width || y + height > top + image.height) {
      status.textContent = 'The rectangle must fit inside the current view.'
      return
    }
    read({ x, y, width, height })
  })
  const observer = new ResizeObserver(() => {
    mark(0, traces[0]?.region)
    mark(1, traces[1]?.region)
    draw()
  })
  observer.observe(image)
  observer.observe(plot)
  new MutationObserver(() => draw()).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class', 'data-theme'],
  })
  return {
    receive,
    clear,
    enable(enabled: boolean) {
      panel.hidden = !enabled
      image.classList.toggle('spectrum-target', enabled)
      selected = undefined
      clear()
    },
    update(interval?: Interval, next?: ScientificCrop) {
      if (viewport !== next) {
        viewport = next
        clear()
        for (const [index, input] of inputs.entries()) {
          input.value = String(index === 0 ? (next?.x ?? 0) : index === 1 ? (next?.y ?? 0) : 1)
        }
      }
      stop()
      selected = interval
      draw()
    },
  }
}

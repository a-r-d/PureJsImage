import type {
  MeasurementRoi,
  PeakRatioRequest,
} from '../../../../src/analysis/measurements/index.ts'
import {
  closestCenter,
  extent,
  intervals,
  type Point,
  rectangle,
  type Trace,
  within,
} from './spectral-model.ts'
import {
  mapPoint,
  numberLabel,
  type PlotArea,
  type SpectrumArea,
  spectrumX,
} from './spectral-plots.ts'
import { control, element, field, label, plot } from './spectral-readout.ts'

export function windowFields(request: PeakRatioRequest) {
  for (const key of intervals) {
    field(`${key}-from`).value = String(request[key].from)
    field(`${key}-to`).value = String(request[key].to)
  }
}

const pos = (e: PointerEvent, canvas: HTMLCanvasElement) => {
  const box = canvas.getBoundingClientRect()
  return { x: e.clientX - box.left, y: e.clientY - box.top }
}

export function linkMap(
  get: () => { at: Point; roi: MeasurementRoi; area: PlotArea; pinned: boolean } | undefined,
  point: (at: Point, pin: boolean) => void,
  crop: (roi: MeasurementRoi) => void,
  shade: (roi?: MeasurementRoi) => void,
) {
  const canvas = plot('cursor')
  let origin: Point | undefined
  let pointer: number | undefined
  let moved = false
  canvas.onpointerdown = (e) => {
    const view = get()
    const at = pos(e, canvas)
    if (
      !e.isPrimary ||
      !view ||
      e.button !== 0 ||
      !within(at, {
        x: view.area.left,
        y: view.area.top,
        width: view.area.width,
        height: view.area.height,
      })
    )
      return
    canvas.setPointerCapture(e.pointerId)
    pointer = e.pointerId
    origin = mapPoint(at, view.area, view.roi)
    moved = false
  }
  canvas.onpointermove = (e) => {
    const view = get()
    if (!e.isPrimary || !view) return
    const at = pos(e, canvas)
    const p = mapPoint(at, view.area, view.roi)
    if (origin && e.pointerId === pointer) {
      if (p.x !== origin.x || p.y !== origin.y) moved = true
      if (moved) shade(rectangle(origin, p))
    } else if (
      !view.pinned &&
      within(at, {
        x: view.area.left,
        y: view.area.top,
        width: view.area.width,
        height: view.area.height,
      })
    )
      point(p, false)
  }
  canvas.onpointerup = (e) => {
    const view = get()
    if (!origin || e.pointerId !== pointer) return
    const start = origin
    origin = undefined
    pointer = undefined
    if (view) {
      const at = mapPoint(pos(e, canvas), view.area, view.roi)
      if (moved) crop(rectangle(start, at))
      else point(at, true)
    }
  }
  canvas.onlostpointercapture = () => {
    if (origin) {
      origin = undefined
      pointer = undefined
      shade()
    }
  }
  canvas.onkeydown = (e) => {
    const view = get()
    if (!view) return
    const next = { ...view.at }
    if (e.key === 'ArrowRight') next.x++
    else if (e.key === 'ArrowLeft') next.x--
    else if (e.key === 'ArrowDown') next.y++
    else if (e.key === 'ArrowUp') next.y--
    else if (e.key === 'Enter' || e.key === ' ') {
      control('pin').click()
      e.preventDefault()
      return
    } else return
    e.preventDefault()
    if (within(next, view.roi)) point(next, true)
  }
}

export function linkWindows(
  get: () => { area: SpectrumArea; trace: Trace; request?: PeakRatioRequest } | undefined,
  edit: (request: PeakRatioRequest) => void,
) {
  const canvas = plot('spectrum')
  const stack = element('spectrum-stack')
  type Drag = {
    request: PeakRatioRequest
    key: (typeof intervals)[number]
    edge: 'from' | 'to' | 'both'
    x: number
    id: number
  }
  let drag: Drag | undefined
  function apply(d: Drag, shift: number) {
    const view = get()
    if (!view?.request || !Number.isFinite(shift)) return
    const win = d.request[d.key]
    const axis = view.trace.data.coordinates
    const { min, max } = extent(axis)
    const move = Math.min(max - win.to, Math.max(min - win.from, shift))
    let { from, to } = win
    if (d.edge === 'both') {
      if (from === to) from = to = closestCenter(axis, from + move)
      else {
        from = Math.max(min, from + move)
        to = Math.min(max, to + move)
      }
    } else if (d.edge === 'from') {
      from = Math.min(to, closestCenter(axis, from + shift))
    } else to = Math.max(from, closestCenter(axis, to + shift))
    const changed = { ...d.request, [d.key]: { from, to } }
    windowFields(changed)
    edit(changed)
  }

  for (const key of intervals) {
    const handle = control(`handle-${key}`)
    handle.onpointerdown = (e) => {
      const view = get()
      if (!e.isPrimary || !view?.request || e.button !== 0) return
      handle.setPointerCapture(e.pointerId)
      drag = { key, request: view.request, edge: 'both', x: e.clientX, id: e.pointerId }
    }
    handle.onkeydown = (e) => {
      const view = get()
      if (!view?.request || (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft')) return
      e.preventDefault()
      const axis = view.trace.data.coordinates
      const w = view.request[key]
      const start = (w.from + w.to) / 2
      const at = closestCenter(axis, start)
      const delta = closestCenter(axis, at, e.key === 'ArrowRight' ? 1 : -1) - at
      apply({ key, request: view.request, edge: 'both', x: 0, id: 0 }, delta)
    }
    for (const bound of ['from', 'to'] as const) {
      const input = field(`${key}-${bound}`)
      input.oninput = () => {
        const view = get()
        if (!view?.request) return
        edit({ ...view.request, [key]: { ...view.request[key], [bound]: input.valueAsNumber } })
      }
      input.onkeydown = (e) => {
        const view = get()
        if (!view?.request || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return
        e.preventDefault()
        const next = closestCenter(
          view.trace.data.coordinates,
          input.valueAsNumber,
          e.key === 'ArrowUp' ? 1 : -1,
        )
        if (Number.isFinite(next)) {
          input.value = String(next)
          input.dispatchEvent(new Event('input'))
        }
      }
    }
  }
  canvas.onpointerdown = (e) => {
    const view = get()
    if (!view?.request || !e.isPrimary || e.button !== 0) return
    const x = pos(e, canvas).x
    let distance = 12
    for (const key of intervals) {
      for (const edge of ['from', 'to'] as const) {
        const d = Math.abs(x - spectrumX(view.area, view.request[key][edge]))
        if (d < distance) {
          distance = d
          drag = { key, edge, request: view.request, x: e.clientX, id: e.pointerId }
        }
      }
    }
    if (drag) canvas.setPointerCapture(e.pointerId)
  }
  stack.onpointermove = (e) => {
    const view = get()
    if (!view || !e.isPrimary) return
    const { area, trace } = view
    if (drag?.id === e.pointerId) {
      apply(drag, ((e.clientX - drag.x) * (area.max - area.min)) / area.width)
      return
    }
    const { coordinates, values, coordinateUnit } = trace.data
    const at = area.min + ((pos(e, canvas).x - area.left) * (area.max - area.min)) / area.width
    const center = closestCenter(coordinates, at)
    const value = values[coordinates.indexOf(center)]
    label(
      'probe',
      value === undefined
        ? ''
        : `${numberLabel(center)} ${coordinateUnit ?? 'index'} · ${numberLabel(value)}`,
    )
  }
  stack.onpointerleave = () => label('probe', '')
  stack.onpointerup =
    stack.onpointercancel =
    stack.onlostpointercapture =
      () => {
        drag = undefined
      }
}

import type {
  MeasurementInspection,
  MeasurementPreview,
  MeasurementRoi,
  PeakRatioRequest,
} from '../../../../src/analysis/measurements/index.ts'
import { isDedicatedWorkerMessage } from '../worker-message.ts'
import { linkMap, linkWindows, windowFields } from './spectral-controls.ts'
import {
  type ExampleName,
  examplesByKind,
  inputIssue,
  intervals,
  type MapGrid,
  type MapKind,
  type Point,
  physical,
  products,
  readPixel,
  roiFields,
  type Saved,
  type SpectralCommand,
  type SpectralReply,
  type Task,
  type Trace,
  within,
} from './spectral-model.ts'
import {
  crosshair,
  type PlotArea,
  paintMap,
  paintSpectrum,
  type SpectrumArea,
} from './spectral-plots.ts'
import {
  choice,
  control,
  costs,
  count,
  displayValue,
  download,
  element,
  field,
  label,
  plot,
  png,
  rawValues,
  roiName,
} from './spectral-readout.ts'

type Sample = { name: ExampleName; local?: never } | { local: File; name?: never }

export function startWorkbench() {
  const root = document.getElementById('workbench')
  if (!root) return
  const kind: MapKind = root.dataset.kind === 'bcf' ? 'bcf' : 'wdf'
  const raman = kind === 'wdf'
  const options = examplesByKind[kind]
  const defaultFile = options[0][0]
  const cursor = plot('cursor'),
    map = plot('map'),
    spectrum = plot('spectrum')
  const handles = intervals.map((k) => control(`handle-${k}`))
  const menu = choice('example'),
    product = choice('product')
  const endpoint = '/measurements/v1/'
  const examples = new Map<string, Promise<Blob>>()
  const ids = new Map<Task['action'], number>()
  let worker: Worker | undefined
  let counter = 0
  let source: Sample = { name: defaultFile }
  let inspection: MeasurementInspection | undefined
  let grid: MapGrid | undefined
  let trace: Trace | undefined, reference: Trace | undefined
  let pinned = false
  let rowPage = 0
  let mapArea: PlotArea | undefined, spectrumArea: SpectrumArea | undefined
  let preset: PeakRatioRequest | undefined, request: PeakRatioRequest | undefined
  let result: MeasurementPreview | undefined
  let elapsed = 0
  let output: Saved | undefined
  let pending: Point | undefined
  let hover = 0,
    timer = 0,
    opening = false,
    saving = false
  let frame = 0

  function example(name: ExampleName) {
    const cached = examples.get(name)
    if (cached) return cached
    const data = fetch(endpoint + name, { credentials: 'omit', referrerPolicy: 'no-referrer' })
      .then((response) => {
        if (!response.ok)
          throw new Error('Could not load the example. Check your connection and retry.')
        return response.blob()
      })
      .catch((error: unknown) => {
        examples.delete(name)
        throw error
      })
    examples.set(name, data)
    return data
  }

  function send(command: SpectralCommand) {
    worker?.postMessage(command)
  }
  function submit(task: Task) {
    const id = ++counter
    ids.set(task.action, id)
    send({ ...task, id })
  }
  function cancel(target: Task['action']) {
    if (ids.delete(target)) send({ action: 'cancel', target, id: ++counter })
  }
  function resetPointer() {
    cancelAnimationFrame(hover)
    pending = undefined
    hover = 0
    cancel('point')
  }
  function idle() {
    opening = saving = false
    control('stop').hidden = true
  }
  function hideMessage() {
    element('notice').hidden = true
  }
  function warn(text: string, retry = true, near?: 'windows' | 'region') {
    const notice = element('notice')
    if (near) element(near).after(notice)
    else element('info').before(notice)
    notice.hidden = false
    label('message', text)
    control('retry').hidden = !retry
    control('restore').hidden = near !== undefined
  }
  function clearOutput() {
    cancel('save')
    saving = false
    output = undefined
    element('saved').hidden = true
    const verifier = document.getElementById('measurement-verifier')
    if (verifier && !verifier.hidden) {
      verifier.hidden = true
      document.dispatchEvent(new Event('measurement-clear'))
    }
    label('command', '')
    label('copy', 'Copy command')
  }
  function invalidate() {
    clearOutput()
    clearTimeout(timer)
    cancel('preview')
    result = undefined
    control('run').disabled = true
    control('request').disabled = true
    control('png').disabled = true
    element('execute').hidden = true
    label('cost', '')
    label('live', '')
    map.classList.add('outdated')
    label('invalid', '')
    for (const name of intervals) {
      label(`n-${name}`, '–')
      label(`v-${name}`, '–')
    }
    for (let i = 0; i < 3; i++) {
      label(`out-${i}`, '–')
      label(`how-${i}`, '')
    }
  }
  function clearFile(shutdown = false) {
    resetPointer()
    invalidate()
    idle()
    if (shutdown) {
      worker?.terminate()
      worker = undefined
    } else send({ action: 'close', id: ++counter })
    ids.clear()
    counter++
    trace = reference = undefined
    mapArea = spectrumArea = undefined
    inspection = grid = undefined
    preset = request = undefined
    pinned = false
    rowPage = 0
    element('display').hidden = true
    element('info').hidden = true
    label('probe', '')
    label('shape', '')
    label('origin', '')
    element('raw-data').replaceChildren()
    element('raw').removeAttribute('open')
    element('region').removeAttribute('open')
    for (const canvas of [cursor, map, spectrum]) canvas.width = 1
  }

  function showPin() {
    label('pin', pinned ? 'Unpin' : 'Pin point')
    control('pin').setAttribute('aria-pressed', String(pinned))
    label('compare', reference ? 'Clear comparison' : 'Compare')
    control('compare').setAttribute('aria-pressed', String(Boolean(reference)))
    label(
      'guidance',
      reference
        ? 'The dashed trace keeps this point. Move to compare a second spectrum.'
        : pinned
          ? 'Click another pixel to move the pin. Use arrow keys on the map to step.'
          : 'Hover to inspect. Tap or click to pin. Drag a rectangle to crop.',
    )
    element('reference').hidden = !reference
    if (reference) label('reference', `Dashed reference · (${reference.at.x}, ${reference.at.y})`)
  }

  function shade(drag?: MeasurementRoi) {
    if (request && trace && mapArea)
      crosshair(cursor, mapArea, request.roi, trace.at, reference?.at, drag)
  }
  function drawSpectrum() {
    if (trace) spectrumArea = paintSpectrum(spectrum, trace, reference, request, handles)
  }
  function drawMap() {
    if (!result || !request) return
    const index = Number(product.value)
    const { area, min, max, invalid } = paintMap(map, result, index)
    mapArea = area
    const unit = result.selection.outputs[index]?.unit
    label('unit', unit && unit !== '1' ? `· ${unit}` : '· unitless')
    label('invalid', `${count(invalid)} invalid`)
    label('axes', 'Pixel X → · Y ↓')
    const description = min === Infinity ? 'No valid pixels' : `Range ${min} to ${max}`
    map.setAttribute(
      'aria-label',
      `${products[index]}. ${description}. ${invalid} invalid pixels in magenta.`,
    )
    map.classList.remove('outdated')
    shade()
  }

  function drawNumbers() {
    if (!result || !trace || result.selection.kind !== 'spectral') return
    const current = result,
      at = trace.at
    const value = (i: number) => readPixel(current, at, i)
    const format = (i: number) => displayValue(value(i))
    label('live', `A / B · ${format(6)}`)
    const channelCounts = result.selection.outputs.map((o) =>
      o.kind === 'window' ? o.indices.length : 0,
    )
    for (const [i, name] of intervals.entries()) {
      label(`n-${name}`, String(channelCounts[i]))
      label(`v-${name}`, format(i))
      element(`v-${name}`).title = String(value(i) ?? 'Invalid')
    }
    for (let i = 0; i < 3; i++) {
      label(`out-${i}`, format(i + 4))
      element(`out-${i}`).title = String(value(i + 4) ?? 'Invalid')
      const a = i * 2
      label(
        `how-${i}`,
        i === 2
          ? value(5) === 0
            ? 'Zero denominator'
            : `${format(4)} ÷ ${format(5)}`
          : `${format(a)} − ${channelCounts[a]} × ${format(a + 1)}`,
      )
    }
  }
  function showPoint() {
    if (!trace || !grid) return
    const { x, y } = trace.at
    const px = physical(grid.x, x),
      py = physical(grid.y, y)
    label('position', `(${x}, ${y})${px && py ? ` · ${px}, ${py}` : ''}`)
    label('values-unit', trace.data.valueUnit ? `· ${trace.data.valueUnit}` : '')
    label('raw-count', `· ${count(trace.data.values.length)}`)
    if (element('raw').hasAttribute('open')) rawValues(trace, rowPage)
    drawSpectrum()
    drawNumbers()
    shade()
    showPin()
    label('probe', '')
  }

  function budget() {
    if (!result || !inspection) return
    const permitted = costs(inspection, result, elapsed, output)
    const embedded = field('embed').checked
    const { roi } = result.request
    const subset = result.selection.selectedIndices.length * roi.width * roi.height * 4
    const tooBig = embedded && subset > 16 * 1024 * 1024
    control('run').disabled = saving || !permitted || tooBig
    if (tooBig)
      label('budget', 'Selected samples exceed 16 MiB. Use a smaller region or turn off embedding.')
    field('embed').disabled = saving
    element('execute').hidden = false
  }
  function presentOutput(saved: Saved) {
    output = saved
    budget()
    const filename = source.local ? `input.${kind}` : source.name
    label('source-name', filename)
    label(
      'verified',
      saved.embedded ? 'Integrity and subset replay passed' : 'Integrity passed · reference only',
    )
    label('status', 'Full run · two identity passes')
    label(
      'command',
      `npm exec --offline --yes=false -- purejsimage run --reader ${kind} --input ${filename} --plan job.json --output result${saved.embedded ? ' --embed-subset' : ''}`,
    )
    element('saved').hidden = false
  }
  function roiFieldsFrom(roi: MeasurementRoi) {
    for (const key of roiFields) field(key).value = String(roi[key])
    label('region-size', roiName(roi))
  }

  function edit(next: PeakRatioRequest, immediate = false) {
    if (!grid || !trace) return
    hideMessage()
    invalidate()
    request = next
    field('embed').disabled = false
    drawSpectrum()
    const problem = inputIssue(next, grid, trace.data.coordinates)
    if (problem) {
      idle()
      label('status', 'Check the selection')
      warn(problem, false, 'windows')
      return
    }
    label('status', 'Calculating preview…')
    control('stop').hidden = false
    timer = window.setTimeout(
      () => submit({ action: 'preview', request: next }),
      immediate ? 0 : 65,
    )
  }
  function crop(roi: MeasurementRoi) {
    if (!request || !trace || !grid) return
    const proposed = { ...request, roi }
    const problem = inputIssue(proposed, grid, trace.data.coordinates)
    if (problem) {
      warn(problem, false, 'region')
      return
    }
    resetPointer()
    if (reference && !within(reference.at, roi)) reference = undefined
    if (!within(trace.at, roi)) submit({ action: 'point', at: { x: roi.x, y: roi.y } })
    mapArea = undefined
    roiFieldsFrom(roi)
    edit(proposed, true)
    showPin()
  }
  function opened(reply: Extract<SpectralReply, { action: 'open' }>) {
    idle()
    const { inspection: info } = reply
    inspection = info
    const dims = reply.grid
    const reason = info.operations[0]?.reason
    const counts = info.bcfCounts
    if (!dims || !reply.trace) {
      label('status', 'Spatial measurement unavailable')
      label('origin', `Available datasets · ${info.datasets.map((d) => d.id).join(', ') || 'none'}`)
      warn(
        `${reason?.replace(/\.$/u, '') ?? 'No spatial spectrum map'}. ${raman ? 'Choose a rectangular WDF map.' : 'A stored aggregate spectrum cannot replace the missing pixel spectra. Choose a complete BCF map.'}`,
        false,
      )
      return
    }
    const { x, y } = dims
    grid = dims
    trace = reply.trace
    const meta = source.local
      ? 'Local file'
      : source.name === 'wood.wdf'
        ? 'Acetylated wood · reduced'
        : 'Synthetic control'
    label('origin', `${meta} · ${count(info.sourceBytes)} B`)
    label('shape', `${x.length} × ${y.length} × ${trace.data.coordinates.length}`)
    element('display').hidden = false
    preset = request = reply.preset
    const raw = !request
    root?.classList.toggle('raw-only', raw)
    for (const id of [
      'windows',
      'arithmetic',
      'map-stack',
      'region',
      'product',
      'invalid',
      'axes',
      'run',
    ])
      element(id).hidden = raw
    element('raw-position').hidden = !raw
    const note = [
      counts
        ? `Spatial events ${count(counts.spatialCounts)} · Stored total ${count(counts.summedCounts)}. The map uses individual pixel spectra.`
        : '',
      source.local && !raw && !reply.suggested
        ? 'Initial bounds match an example grid. Check the calibration and windows for this file.'
        : '',
      reply.suggested
        ? 'Starting windows are individual channels only. Set the bounds for your sample before interpreting the map.'
        : '',
    ]
      .filter(Boolean)
      .join(' ')
    label('info', note)
    element('info').hidden = !note
    rowPage = 0
    showPoint()
    if (!request) {
      field('raw-x').max = String(x.length - 1)
      field('raw-y').max = String(y.length - 1)
      field('raw-x').value = String(trace.at.x)
      field('raw-y').value = String(trace.at.y)
      label('status', 'Raw channels only · unverified')
      warn(reason ?? 'Physical calibration is unavailable. Only raw channels are shown.', false)
      element('raw').setAttribute('open', '')
      return
    }
    label('scale', `Windows · ${request.unit}`)
    product.value = source.name === 'wood.wdf' ? '4' : '6'
    control('full').disabled = x.length * y.length > 262144 || x.length > 4096 || y.length > 4096
    if (control('full').disabled)
      control('full').title =
        'This grid exceeds 262,144 pixels or a 4,096-pixel side. Choose a smaller region.'
    else control('full').title = ''
    field('embed').checked = !source.local
    windowFields(request)
    roiFieldsFrom(request.roi)
    edit(request, true)
  }
  function receive(reply: SpectralReply) {
    const task = reply.action === 'error' ? reply.task : reply.action
    if (ids.get(task) !== reply.id) return
    ids.delete(task)
    if (reply.action === 'error') {
      if (task !== 'point') {
        idle()
        label('status', task === 'open' ? 'Unable to open map' : 'Measurement stopped')
        if (task === 'save') budget()
      }
      warn(
        reply.message +
          (task === 'open'
            ? ` Choose a supported ${kind.toUpperCase()} map or return to the example.`
            : ''),
      )
    } else if (reply.action === 'open') opened(reply)
    else if (reply.action === 'point') {
      trace = reply.trace
      showPoint()
    } else if (reply.action === 'preview') {
      idle()
      result = reply.result
      elapsed = reply.elapsed
      drawMap()
      drawNumbers()
      label('status', 'Unverified preview')
      control('request').disabled = control('png').disabled = false
      budget()
    } else {
      idle()
      presentOutput(reply.output)
    }
  }
  async function load(next: Sample) {
    clearFile()
    hideMessage()
    source = next
    menu.value = next.local ? 'local' : next.name
    const anchor = element('original')
    anchor.hidden = Boolean(next.local)
    if (next.local) anchor.removeAttribute('href')
    else anchor.setAttribute('href', endpoint + next.name)
    label('origin', next.local ? 'Opening local data…' : 'Reading example…')
    label('status', 'Inspecting acquisition…')
    control('stop').hidden = false
    opening = true
    const mark = counter
    const handle =
      worker ?? new Worker(new URL('./spectral-worker.ts', import.meta.url), { type: 'module' })
    worker = handle
    handle.onmessage = (event: MessageEvent<SpectralReply>) => {
      if (handle === worker && isDedicatedWorkerMessage(event)) receive(event.data)
    }
    handle.onerror = () => {
      if (handle !== worker) return
      clearFile(true)
      warn('The measurement worker could not start. Reload the page or retry.')
      label('status', 'Unable to open map')
    }
    try {
      const file = next.local ? next.local : await example(next.name)
      if (handle === worker && mark === counter) submit({ action: 'open', kind, file })
    } catch (error) {
      if (handle !== worker || mark !== counter) return
      clearFile()
      warn(error instanceof Error ? error.message : 'Could not open example.')
      label('status', 'Unable to open map')
    }
  }
  function samplePoint(at: Point, pin: boolean) {
    if (pin) {
      pinned = true
      showPin()
    }
    pending = at
    if (!hover)
      hover = requestAnimationFrame(() => {
        hover = 0
        if (!pending) return
        if (trace?.at.x === pending.x && trace.at.y === pending.y) cancel('point')
        else submit({ action: 'point', at: pending })
        pending = undefined
      })
  }
  linkMap(
    () =>
      trace && request && mapArea
        ? { at: trace.at, roi: request.roi, area: mapArea, pinned }
        : undefined,
    samplePoint,
    crop,
    shade,
  )
  linkWindows(
    () =>
      trace && spectrumArea
        ? { area: spectrumArea, trace, ...(request ? { request } : {}) }
        : undefined,
    edit,
  )
  control('pin').onclick = () => {
    pinned = !pinned
    if (pinned) resetPointer()
    showPin()
  }
  control('compare').onclick = () => {
    reference = reference ? undefined : trace
    pinned = false
    showPoint()
  }
  control('reset').onclick = () => {
    if (!preset || !request) return
    const restored = { ...preset, roi: request.roi }
    windowFields(restored)
    edit(restored, true)
  }
  element('roi').onsubmit = (e) => {
    e.preventDefault()
    crop({
      x: field('x').valueAsNumber,
      y: field('y').valueAsNumber,
      width: field('width').valueAsNumber,
      height: field('height').valueAsNumber,
    })
  }
  element('raw-position').onsubmit = (e) => {
    e.preventDefault()
    samplePoint({ x: field('raw-x').valueAsNumber, y: field('raw-y').valueAsNumber }, true)
  }
  control('reset-region').onclick = () => {
    if (preset) crop(preset.roi)
  }
  control('full').onclick = () => {
    if (grid) crop({ x: 0, y: 0, width: grid.x.length, height: grid.y.length })
  }
  element('raw').addEventListener('toggle', () => {
    if (trace) rawValues(trace, rowPage)
  })
  control('prev').onclick = () => {
    if (trace) rawValues(trace, --rowPage)
  }
  control('next').onclick = () => {
    if (trace) rawValues(trace, ++rowPage)
  }
  product.onchange = drawMap
  menu.onchange = () => {
    const selected = options.find(([name]) => name === menu.value)
    if (selected) void load({ name: selected[0] })
  }
  control('file-open').onclick = () => field('file').click()
  field('file').onchange = () => {
    const file = field('file').files?.[0]
    field('file').value = ''
    if (file) void load({ local: file })
  }
  control('restore').onclick = () => void load({ name: defaultFile })
  control('retry').onclick = () => void load(source)
  control('stop').onclick = () => {
    if (opening) {
      clearFile()
      warn('Stopped before the source was ready.')
    } else if (saving) {
      clearOutput()
      idle()
      budget()
    } else {
      invalidate()
      idle()
      warn('Preview cancelled. Edit an interval or retry.')
    }
    label('status', 'Cancelled')
  }
  field('embed').onchange = () => {
    clearOutput()
    label('status', 'Unverified preview')
    budget()
  }
  control('run').onclick = () => {
    if (!request || !result || saving) return
    clearOutput()
    hideMessage()
    saving = true
    control('run').disabled = true
    control('stop').hidden = false
    field('embed').disabled = true
    label('status', 'Checking the full source and building the ZIP…')
    label('cost', '')
    submit({ action: 'save', request, embed: field('embed').checked })
  }
  function json(data: string, name: string) {
    download(new Blob([data], { type: 'application/json' }), name)
  }
  control('request').onclick = () => {
    if (request && result) json(`${JSON.stringify(request, null, 2)}\n`, 'request.json')
  }
  control('png').onclick = () => {
    if (request && result)
      png(map, `${products[Number(product.value)]} ${element('unit').textContent}`, request.roi)
  }
  control('zip').onclick = () => {
    if (output) download(new Blob([output.archive], { type: 'application/zip' }), 'measurement.zip')
  }
  control('plan').onclick = () => {
    if (output) json(output.plan, 'job.json')
  }
  for (const [name, file] of [
    ['numeric', 'values.npy'],
    ['mask', 'mask.npy'],
  ] as const) {
    control(name).onclick = () => {
      const data = output?.files.get(file)
      if (data)
        download(new Blob([new Uint8Array(data)], { type: 'application/octet-stream' }), file)
    }
  }
  control('inspect').onclick = () => {
    if (output)
      document.dispatchEvent(new CustomEvent('measurement-bundle', { detail: output.files }))
  }
  control('copy').onclick = async () => {
    if (!output) return
    const target = element('command')
    try {
      await navigator.clipboard.writeText(target.textContent ?? '')
      label('copy', 'Copied')
    } catch {
      const range = document.createRange()
      range.selectNodeContents(target)
      window.getSelection()?.removeAllRanges()
      window.getSelection()?.addRange(range)
      label('copy', 'Selected · copy manually')
    }
  }
  const redraw = () => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => {
      drawMap()
      drawSpectrum()
    })
  }
  const size = new ResizeObserver(redraw)
  size.observe(element('map-stack'))
  size.observe(element('spectrum-stack'))
  const theme = new MutationObserver(redraw)
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  window.addEventListener('pagehide', () => {
    clearFile(true)
    source = { name: defaultFile }
    examples.clear()
    cancelAnimationFrame(frame)
    size.disconnect()
    theme.disconnect()
  })
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) location.reload()
  })
  void load(source)
  for (const [name] of options) void example(name).catch(() => undefined)
}

import type { StackReply, StackRequest, StackView } from './sky-stack-compute.ts'
import { isDedicatedWorkerMessage } from './worker-message.ts'

const element = <T extends HTMLElement = HTMLElement>(id: string) => {
  const node = document.querySelector<T>(`#stack-${id}`)
  if (!node) throw new Error(`Missing stack control ${id}`)
  return node
}

const noise = (value: number | null) => (value === null ? 'n/a' : value.toPrecision(3))

function paint(
  canvas: HTMLCanvasElement,
  width: number,
  height: number,
  rgba: Uint8ClampedArray<ArrayBuffer>,
) {
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas is unavailable.')
  ctx.putImageData(new ImageData(rgba, width, height), 0, 0)
  return ctx
}

function download(file: Uint8Array<ArrayBuffer>) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([file], { type: 'application/fits' }))
  link.download = 'exposure-stack.fits'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 30000)
}

export function startSkyStack() {
  const before = element<HTMLCanvasElement>('before')
  const after = element<HTMLCanvasElement>('after')
  const picker = element<HTMLInputElement>('frame')
  const stars = element<HTMLInputElement>('stars')
  const marks = element<HTMLInputElement>('rejections')
  const files = element<HTMLInputElement>('files')
  const method = element<HTMLSelectElement>('method')
  const model = element<HTMLSelectElement>('model')
  const view = element<HTMLFieldSetElement>('view')
  const save = element<HTMLButtonElement>('save')
  const status = element('status')
  const stop = element('stop')
  let selection: File[] = []
  let tess = location.hash === '#tess'
  let worker: Worker | undefined
  let result: StackView | undefined

  function showInput() {
    if (!result) return
    const { width, height, exposures } = result
    const index = picker.valueAsNumber - 1
    const frame = exposures[index]
    if (!frame) return
    const ctx = paint(before, width, height, frame.rgba)
    if (stars.checked) {
      ctx.lineWidth = Math.max(1, width / 420)
      ctx.strokeStyle = '#82edc1'
      for (const star of frame.stars) {
        ctx.beginPath()
        ctx.arc(star.x + 0.5, star.y + 0.5, Math.max(star.fwhm, 4, width / 120), 0, 2 * Math.PI)
        ctx.stroke()
      }
    }
    const fit = frame.registration
    const check = frame.check
    element('caption').textContent = frame.name
    element('index').textContent = `${index + 1} / ${exposures.length}`
    element('count').textContent = String(frame.stars.length)
    element('rms').textContent = check
      ? `${check.rms.toFixed(2)} px`
      : fit
        ? `${fit.rms.toFixed(2)} px`
        : index
          ? 'Skipped'
          : 'Reference'
    element('noise').textContent = `${noise(frame.noise)} → ${noise(result.noise)}`
    if (check) {
      const label =
        check.method === 'wcs'
          ? 'Sky coordinates (WCS)'
          : check.method === 'unchanged'
            ? 'Original grid'
            : check.method === 'translation'
              ? 'Translation'
              : 'Rotation and scale'
      element('fit').textContent =
        label +
        ' · ' +
        check.matches +
        ' of ' +
        check.checked +
        (check.method === 'wcs' ? ' projected stars' : ' held-out stars') +
        ' within 1 px of frame 1' +
        (fit ? ` · ${fit.inliers} fit matches to frame 1` : '')
    } else if (fit) {
      const { a, b, c, d, tx, ty } = fit.transform
      const matrix = [a, b, c, d].map((v) => v.toFixed(3))
      element('fit').textContent =
        `${fit.inliers} matches to frame 1 · X offset ${tx.toFixed(2)} px · Y offset ${ty.toFixed(2)} px · Matrix [${matrix[0]}, ${matrix[1]}] [${matrix[2]}, ${matrix[3]}]`
    } else
      element('fit').textContent = index
        ? 'Using the original pixel grid without registration.'
        : 'The first exposure defines the target grid.'
  }

  function showOutput() {
    if (!result) return
    const { width, height, rgba, rejected } = result
    const ctx = paint(after, width, height, rgba)
    let count = 0
    ctx.fillStyle = '#ff749e'
    for (let i = 0; i < rejected.length; i++) {
      const drops = rejected[i] ?? 0
      count += drops
      if (drops && marks.checked) ctx.fillRect(i % width, Math.floor(i / width), 1, 1)
    }
    element('rejected').textContent = count.toLocaleString('en-US')
    element('details').textContent = marks.checked
      ? 'Pink marks show pixels with rejected samples.'
      : 'Both previews use the first frame’s brightness scale.'
  }

  function cancel(message: string, error = false) {
    worker?.terminate()
    worker = undefined
    stop.hidden = true
    view.disabled = true
    save.disabled = true
    result = undefined
    for (const canvas of [before, after])
      canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height)
    for (const id of ['count', 'rms', 'noise', 'rejected', 'memory']) element(id).textContent = '—'
    element('caption').textContent = 'Individual frame'
    element('index').textContent = ''
    element('fit').textContent = ''
    status.toggleAttribute('data-error', error)
    status.textContent = message
  }

  function run() {
    cancel('Opening exposures…')
    const registration = model.value
    const combination = method.value
    if (
      registration !== 'auto' &&
      registration !== 'none' &&
      registration !== 'translation' &&
      registration !== 'similarity' &&
      registration !== 'affine'
    )
      return
    if (combination !== 'mean' && combination !== 'median' && combination !== 'sigma-clipped')
      return
    stop.hidden = false
    try {
      const current = new Worker(new URL('./sky-stack-worker.ts', import.meta.url), {
        type: 'module',
      })
      worker = current
      current.onmessage = (event: MessageEvent<StackReply>) => {
        if (worker !== current || !isDedicatedWorkerMessage(event)) return
        const reply = event.data
        if (reply.kind === 'progress') status.textContent = reply.message
        else if (reply.kind === 'error') cancel(reply.message, true)
        else if (reply.kind === 'file') {
          download(reply.file)
          save.disabled = false
        } else if (reply.kind === 'result') {
          result = reply.result
          const { width, height, exposures, bytes } = result
          status.textContent = `${exposures.length} ${selection.length ? 'local' : tess ? 'TESS' : 'simulated'} frames · ${width} × ${height} · ${method.selectedOptions[0]?.textContent ?? ''}`
          status.textContent +=
            ' · ' +
            (result.grid ? `${result.grid} sky grid` : 'No sky grid') +
            ' · ' +
            (result.unit || 'Unit unknown') +
            ` · ${result.fullCoverage.toFixed(1)}% of pixels used every frame`
          stop.hidden = true
          save.disabled = false
          view.disabled = false
          picker.max = String(exposures.length)
          marks.disabled = combination !== 'sigma-clipped'
          if (marks.disabled) marks.checked = false
          element('memory').textContent = `${(bytes / 1048576).toFixed(1)} MiB`
          showInput()
          showOutput()
        }
      }
      current.onerror = () => {
        if (worker === current)
          cancel('The worker could not process these images. Try smaller cutouts.', true)
      }
      const request: StackRequest = {
        files: selection,
        tess,
        model: registration,
        method: combination,
      }
      current.postMessage(request)
    } catch {
      cancel('Enable browser workers to process the frames.', true)
    }
  }
  element('choose').addEventListener('click', () => files.click())
  files.addEventListener('change', () => {
    if (!files.files?.length) return
    const selected = Array.from(files.files)
    files.value = ''
    if (selected.length < 2 || selected.length > 12) {
      cancel('Choose 2 to 12 files.', true)
      return
    }
    tess = false
    selection = selected
    picker.value = '2'
    run()
  })
  function example(real: boolean) {
    tess = real
    selection = []
    model.value = 'auto'
    method.value = 'sigma-clipped'
    marks.checked = false
    picker.max = '7'
    picker.value = '3'
    run()
  }
  element('sample').addEventListener('click', () => example(false))
  element('tess').addEventListener('click', () => example(true))
  save.addEventListener('click', () => {
    save.disabled = true
    worker?.postMessage('save')
  })
  stop.addEventListener('click', () =>
    cancel('Cancelled. Choose the example or open local exposures.'),
  )
  picker.addEventListener('input', showInput)
  stars.addEventListener('change', showInput)
  marks.addEventListener('change', showOutput)
  for (const control of [method, model]) control.addEventListener('change', run)
  window.addEventListener('pagehide', () => worker?.terminate())
  run()
}

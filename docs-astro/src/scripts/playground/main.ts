import {
  defaults,
  limits,
  type Settings,
  samplePath,
  settingsFrom,
  settingsFromHash,
  settingsLink,
  sourceCode,
} from './settings.ts'

function element<T extends HTMLElement>(id: string, type: new () => T): T {
  const node = document.getElementById(`pg-${id}`)
  if (!(node instanceof type)) throw new Error(`Missing playground element ${id}`)
  return node
}

const input = (id: string) => element(id, HTMLInputElement)
const button = (id: string) => element(id, HTMLButtonElement)
const part = (id: string) => element(id, HTMLElement)

// The title and body of the generated module are plain text. Only the settings are editable.
function showCode(code: string) {
  const target = part('code')
  target.replaceChildren()
  const chunks = code.split(
    /('[^']*'|"[^"]*"|\b(?:import|from|await|const|new|true|false)\b|\b\d+(?:\.\d+)?\b)/gu,
  )
  for (const [index, chunk] of chunks.entries()) {
    if (index % 2 === 0) target.append(chunk)
    else {
      const token = document.createElement('span')
      token.className = /^['"]/u.test(chunk)
        ? 'pg-string'
        : /^\d/u.test(chunk)
          ? 'pg-number'
          : 'pg-keyword'
      token.textContent = chunk
      target.append(token)
    }
  }
}

function markCrop(source: HTMLImageElement, options: Settings) {
  const crop = part('crop')
  const focus = part('focus')
  const { width, height, x, y, fit } = options
  const active = fit === 'cover' && source.naturalWidth > 0
  crop.hidden = !active
  focus.hidden = !active
  source.classList.toggle('pg-selectable', active)
  if (!active) return
  const scale = Math.max(width / source.naturalWidth, height / source.naturalHeight)
  const cropWidth = (width / Math.round(source.naturalWidth * scale)) * 100
  const cropHeight = (height / Math.round(source.naturalHeight * scale)) * 100
  crop.style.width = `${cropWidth}%`
  crop.style.height = `${cropHeight}%`
  crop.style.left = `${Math.max(0, Math.min(100 - cropWidth, x - cropWidth / 2))}%`
  crop.style.top = `${Math.max(0, Math.min(100 - cropHeight, y - cropHeight / 2))}%`
  focus.style.left = `${x}%`
  focus.style.top = `${y}%`
}

function describe(image: HTMLImageElement, file: Blob) {
  return `${image.naturalWidth} × ${image.naturalHeight} · ${file.size.toLocaleString('en-US')} bytes`
}

export function startPlayground() {
  const file = input('file')
  const width = input('width')
  const height = input('height')
  const format = element('format', HTMLSelectElement)
  const fit = element('fit', HTMLSelectElement)
  const x = input('x')
  const y = input('y')
  const quality = input('quality')
  const editor = element('json', HTMLTextAreaElement)
  const source = element('source', HTMLImageElement)
  const preview = element('preview', HTMLImageElement)
  const download = element('download', HTMLAnchorElement)
  const copy = button('copy')
  const share = button('share')
  const status = part('status')
  const error = part('error')
  const waiting = part('wait')
  const link = input('link')
  const result = part('result')
  const editStatus = part('edit-status')
  let settings = defaults
  let worker: Worker | undefined
  let pending = false
  let revision = 0
  let timer: number | undefined
  let sample: Blob | undefined
  let currentFile: File | undefined
  let sourceUrl: string | undefined
  let previewUrl: string | undefined

  function invalidate() {
    revision++
    window.clearTimeout(timer)
    if (pending) {
      worker?.terminate()
      worker = undefined
      pending = false
    }
    if (previewUrl) URL.revokeObjectURL(previewUrl)
    previewUrl = undefined
    preview.hidden = true
    preview.removeAttribute('src')
    download.removeAttribute('href')
    download.setAttribute('aria-disabled', 'true')
    copy.disabled = true
    share.disabled = true
    link.hidden = true
    result.textContent = ''
    part('ratio').textContent = ''
    status.textContent = ''
    error.textContent = ''
    editStatus.textContent = ''
    waiting.hidden = false
    waiting.textContent = 'Rendering…'
  }

  function fail(message: string) {
    invalidate()
    waiting.textContent = 'No result'
    error.textContent = message
  }

  function changeFile() {
    if (sourceUrl) URL.revokeObjectURL(sourceUrl)
    sourceUrl = undefined
    currentFile = file.files?.[0]
    source.removeAttribute('src')
    source.hidden = true
    part('original').textContent = ''
    part('type').textContent = ''
    part('run-note').textContent = currentFile
      ? 'The example opens a file picker. Select your image to run it.'
      : 'The example loads the same sample JPEG.'
    controlsChanged()
  }

  async function display(data: unknown, job: number) {
    if (job !== revision) return
    pending = false
    if (!data || typeof data !== 'object')
      return fail('Unexpected worker result. Reset to try again.')
    if ('error' in data && typeof data.error === 'string') return fail(data.error)
    if (
      !('blob' in data) ||
      !(data.blob instanceof Blob) ||
      !('original' in data) ||
      !(data.original instanceof Blob) ||
      (data.original.type !== 'image/jpeg' && data.original.type !== 'image/png')
    )
      return fail('Try a JPEG or PNG file.')
    const { blob, original } = data
    if (!sourceUrl) {
      sourceUrl = URL.createObjectURL(original)
      source.src = sourceUrl
      source.alt = currentFile ? 'Original image' : 'Original landscape with a lake and mountains'
    }
    previewUrl = URL.createObjectURL(blob)
    preview.src = previewUrl
    try {
      await Promise.all([source.decode(), preview.decode()])
    } catch {
      if (job === revision) fail('This browser could not preview the image. Try another file.')
      return
    }
    if (job !== revision) return
    source.hidden = false
    preview.hidden = false
    waiting.hidden = true
    markCrop(source, settings)
    part('original').textContent = describe(source, original)
    part('type').textContent = original.type === 'image/jpeg' ? 'JPEG' : 'PNG'
    result.textContent = describe(preview, blob)
    const delta = Math.round(((blob.size - original.size) / original.size) * 100)
    part('ratio').textContent = `${delta > 0 ? '+' : ''}${delta}%`
    download.href = preview.src
    download.download = settings.format === 'png' ? 'result.png' : 'result.jpg'
    download.removeAttribute('aria-disabled')
    copy.disabled = false
    share.disabled = false
    const fitHint = {
      cover: 'Cover keeps the marked area and crops any edges outside it.',
      contain: 'Contain pads the image to match both dimensions.',
      inside: 'Inside keeps the whole image within the size limits.',
      fill: 'Fill stretches the image to match both dimensions.',
    }
    status.textContent = `${settings.format.toUpperCase()} ready. ${fitHint[settings.fit]}`
  }

  async function render(job: number) {
    try {
      if (!currentFile && !sample) {
        const response = await fetch(samplePath)
        if (!response.ok) throw new Error('Missing sample')
        sample = await response.blob()
      }
      if (job !== revision) return
      const original = currentFile ?? sample
      if (!original) throw new Error('Missing input')
      if (original.size > limits.maxInputBytes) return fail('Choose a file up to 12 MB.')
      worker ??= new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
      worker.onmessage = (event: MessageEvent<unknown>) => void display(event.data, job)
      worker.onerror = () => {
        if (job === revision) fail('The worker stopped. Reset the playground to try again.')
      }
      pending = true
      worker.postMessage({ input: original, settings })
    } catch {
      if (job === revision)
        fail('The playground could not start. Reload the page or try a local file.')
    }
  }

  function setControls(options: Settings) {
    width.value = String(options.width)
    height.value = String(options.height)
    fit.value = options.fit
    format.value = options.format
    quality.value = String(options.quality)
    x.value = String(options.x)
    y.value = String(options.y)
  }

  function controlsChanged() {
    invalidate()
    try {
      settings = settingsFrom({
        width: width.valueAsNumber,
        height: height.valueAsNumber,
        fit: fit.value,
        format: format.value,
        quality: quality.valueAsNumber,
        x: x.valueAsNumber,
        y: y.valueAsNumber,
      })
    } catch (cause) {
      return fail(cause instanceof Error ? cause.message : 'Check the resize settings.')
    }
    editor.value = JSON.stringify(settings, null, 2)
    part('focal').hidden = settings.fit !== 'cover'
    part('lossy').hidden = settings.format === 'png'
    part('format-note').textContent =
      settings.format === 'png'
        ? 'PNG keeps transparent pixels.'
        : 'JPEG fills transparency with white.'
    part('x-value').textContent = `${settings.x}%`
    part('y-value').textContent = `${settings.y}%`
    part('quality-value').textContent = String(settings.quality)
    markCrop(source, settings)
    showCode(sourceCode(settings, !currentFile))
    const job = revision
    timer = window.setTimeout(() => void render(job), 120)
  }

  for (const control of [width, height, fit, x, y, quality, format])
    control.addEventListener('input', controlsChanged)
  file.addEventListener('change', changeFile)
  source.addEventListener('click', (event) => {
    if (fit.value !== 'cover') return
    const rect = source.getBoundingClientRect()
    x.value = String(Math.round((100 * (event.clientX - rect.left)) / rect.width))
    y.value = String(Math.round((100 * (event.clientY - rect.top)) / rect.height))
    controlsChanged()
  })
  editor.addEventListener('input', () => {
    invalidate()
    waiting.textContent = 'Press Run to preview'
    editStatus.textContent = 'Run to apply these settings.'
  })
  button('run').addEventListener('click', () => {
    try {
      const value: unknown = JSON.parse(editor.value)
      setControls(settingsFrom(value))
      controlsChanged()
      editStatus.textContent = 'Settings applied. See the preview above.'
    } catch (cause) {
      const message =
        cause instanceof SyntaxError
          ? 'Check the JSON syntax and use double quotes.'
          : cause instanceof Error
            ? cause.message
            : 'Check your settings.'
      fail(message)
      editStatus.textContent = message
    }
  })
  button('reset').addEventListener('click', () => {
    history.replaceState(null, '', location.pathname)
    file.value = ''
    setControls(defaults)
    changeFile()
  })
  share.addEventListener('click', async () => {
    link.value = settingsLink(settings)
    try {
      await navigator.clipboard.writeText(link.value)
      status.textContent = 'Settings link copied.'
    } catch {
      link.hidden = false
      link.select()
      status.textContent = 'Copy the selected settings link.'
    }
  })
  copy.addEventListener('click', async () => {
    const target = part('code')
    try {
      await navigator.clipboard.writeText(target.textContent ?? '')
      editStatus.textContent = 'Code copied.'
    } catch {
      window.getSelection()?.selectAllChildren(target)
      editStatus.textContent = 'Copy the selected code.'
    }
  })

  function readLink() {
    try {
      setControls(location.hash.includes('=') ? settingsFromHash(location.hash) : defaults)
      file.value = ''
      changeFile()
    } catch {
      setControls(defaults)
      fail('This settings link is invalid. Reset to use the sample.')
    }
  }
  // Following the site's skip link must not discard a selected file.
  window.addEventListener('hashchange', () => {
    if (location.hash.includes('=')) readLink()
  })
  readLink()
}

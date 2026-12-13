import type { ComparisonResult } from './compare-image-formats-worker.ts'
import { isDedicatedWorkerMessage } from './worker-message.ts'

function find<T extends Element>(selector: string, type: new () => T): T {
  const element = document.querySelector(selector)
  if (!(element instanceof type)) throw new Error(`Missing ${selector}`)
  return element
}

export function startComparison() {
  const results = find('#compare-results', HTMLElement)
  const input = find('#local-image', HTMLInputElement)
  const name = find('#image-name', HTMLElement)
  const info = find('#image-info', HTMLElement)
  const quality = find('#compare-quality', HTMLInputElement)
  const zoom = find('#compare-zoom', HTMLSelectElement)
  const difference = find('#compare-difference', HTMLInputElement)
  const message = find('#compare-status', HTMLElement)
  const hint = find('#compare-hint', HTMLElement)
  const tiles = (['png', 'jpeg', 'webp'] as const).map((format) => {
    const root = `#comparison-${format}`
    return {
      format,
      canvas: find(`${root} canvas`, HTMLCanvasElement),
      frame: find(`${root} button`, HTMLButtonElement),
      size: find(`${root} .size`, HTMLElement),
      bar: find(`${root} .bar div`, HTMLElement),
      change: find(`${root} .change`, HTMLElement),
      download: find(`${root} a`, HTMLAnchorElement),
    }
  })
  const bytes = (length: number) =>
    length < 1024 ? `${length} B` : `${(length / 1024).toFixed(1)} KiB`
  let file: File | null = null
  let current: Exclude<ComparisonResult, { error: string }> | undefined
  let worker: Worker | undefined
  let debounce = 0
  let timeout = 0

  function draw() {
    if (!current) return
    hint.textContent = difference.checked
      ? 'PNG stays visible as a reference. JPEG and WebP show absolute RGB differences amplified 8×. Downloads contain the actual images.'
      : 'Select a detail in any preview to zoom all three. Select it again to fit.'
    for (const { format, canvas } of tiles) {
      const { preview, difference: map } = current[format]
      const pixels = difference.checked && map ? map : preview
      canvas.width = pixels.width
      canvas.height = pixels.height
      canvas.getContext('2d')?.putImageData(pixels, 0, 0)
    }
  }

  function setZoom(origin = '50% 50%') {
    results.classList.toggle('zoomed', zoom.value !== '1')
    results.style.setProperty('--zoom', zoom.value)
    results.style.setProperty('--origin', origin)
  }
  for (const tile of tiles) {
    tile.frame.addEventListener('click', (event) => {
      const rect = tile.frame.getBoundingClientRect()
      const x = event.detail ? (event.clientX - rect.left) / rect.width : 0.5
      const y = event.detail ? (event.clientY - rect.top) / rect.height : 0.5
      zoom.value = zoom.value === '1' ? '4' : '1'
      setZoom(`${x * 100}% ${y * 100}%`)
    })
  }
  zoom.addEventListener('change', () => setZoom())
  difference.addEventListener('change', draw)

  function stop() {
    window.clearTimeout(debounce)
    window.clearTimeout(timeout)
    worker?.terminate()
    worker = undefined
  }
  function clear() {
    current = undefined
    for (const tile of tiles) {
      if (tile.download.hasAttribute('href')) URL.revokeObjectURL(tile.download.href)
      tile.download.removeAttribute('href')
      tile.size.textContent = ''
      tile.change.textContent = ''
      tile.bar.style.width = '0'
      tile.canvas.width = 768
      tile.canvas.height = 480
    }
  }

  function finish(result: ComparisonResult) {
    stop()
    clear()
    results.setAttribute('aria-busy', 'false')
    if ('error' in result) {
      message.dataset.error = ''
      message.textContent = result.error
      info.textContent = ''
      results.hidden = true
      hint.hidden = true
      return
    }
    current = result
    results.hidden = false
    hint.hidden = false
    const { width, height } = result.png.preview
    info.textContent = `${file ? `${bytes(file.size)} input · ` : ''}${width} × ${height} output`
    const sizes = tiles.map(({ format }) => result[format].file.size)
    const max = Math.max(...sizes)
    const min = Math.min(...sizes)
    const smallest = []
    for (const tile of tiles) {
      const blob = result[tile.format].file
      if (blob.size === min)
        smallest.push(tile.format === 'webp' ? 'WebP' : tile.format.toUpperCase())
      tile.size.textContent = bytes(blob.size)
      tile.size.title = `${blob.size.toLocaleString()} bytes`
      tile.bar.style.width = `${(blob.size / max) * 100}%`
      const delta = (blob.size / result.png.file.size - 1) * 100
      tile.change.textContent =
        tile.format === 'png'
          ? 'Lossless reference'
          : delta === 0
            ? 'Same size as PNG'
            : `${Math.abs(delta) < 0.1 ? '<0.1' : Math.abs(delta).toFixed(1)}% ${delta < 0 ? 'smaller' : 'larger'} than PNG`
      tile.download.href = URL.createObjectURL(blob)
      tile.download.download = `comparison.${tile.format}`
    }
    message.textContent = `Smallest file · ${smallest.join(' / ')}`
    draw()
  }

  function compare(delay = 0) {
    stop()
    delete message.dataset.error
    message.textContent = 'Comparing formats…'
    results.setAttribute('aria-busy', 'true')
    debounce = window.setTimeout(() => {
      const fail = () =>
        finish({ error: 'The comparison could not run. Try a smaller image or reload this page.' })
      try {
        const task = new Worker(new URL('./compare-image-formats-worker.ts', import.meta.url), {
          type: 'module',
        })
        worker = task
        task.onmessage = (event: MessageEvent<ComparisonResult>) => {
          if (task === worker && isDedicatedWorkerMessage(event)) finish(event.data)
        }
        task.onerror = task.onmessageerror = () => {
          if (task === worker) fail()
        }
        timeout = window.setTimeout(fail, 30_000)
        task.postMessage({ file, quality: quality.valueAsNumber })
      } catch {
        fail()
      }
    }, delay)
  }
  function select(next: File | null) {
    clear()
    file = next
    input.value = ''
    name.textContent = file?.name ?? 'Sunset lake · Example'
    info.textContent = ''
    zoom.value = '1'
    setZoom()
    compare()
  }
  find('#choose-image', HTMLButtonElement).addEventListener('click', () => input.click())
  find('#sample-image', HTMLButtonElement).addEventListener('click', () => select(null))
  input.addEventListener('change', () => {
    if (input.files?.[0]) select(input.files[0])
  })
  quality.addEventListener('input', () => {
    find('#quality-value', HTMLOutputElement).value = quality.value
    compare(220)
  })
  compare()
}

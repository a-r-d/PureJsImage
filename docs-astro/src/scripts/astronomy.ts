import {
  type Display,
  type SkyImage,
  type SkyReply,
  type SkyRequest,
  spiralArm,
} from './astronomy-types.ts'
import { isDedicatedWorkerMessage } from './worker-message.ts'

const element = <T extends HTMLElement = HTMLElement>(id: string) => {
  const item = document.querySelector<T>(`#sky-${id}`)
  if (!item) throw new Error(`Missing astronomy control ${id}`)
  return item
}
const button = (id: string) => element<HTMLButtonElement>(id)
const input = (id: string) => element<HTMLInputElement>(id)

function plot(histogram: Uint32Array[]) {
  const canvas = element<HTMLCanvasElement>('histogram')
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const { width, height } = canvas
  ctx.clearRect(0, 0, width, height)
  const max = Math.log1p(Math.max(1, ...histogram.map((counts) => Math.max(...counts))))
  ctx.globalCompositeOperation = 'screen'
  histogram.forEach((counts, i) => {
    const color =
      histogram.length === 1 ? '#b0efad' : (['#ff7d74', '#70e9ad', '#73adff'][i] ?? '#fff')
    ctx.beginPath()
    ctx.moveTo(0, height)
    for (let x = 0; x < counts.length; x++) {
      const y = Math.log1p(counts[x] ?? 0) / max
      ctx.lineTo((x * width) / (counts.length - 1), height - y * (height - 4))
    }
    ctx.lineTo(width, height)
    ctx.strokeStyle = color
    ctx.lineWidth = 2
    ctx.stroke()
    ctx.fillStyle = `${color}42`
    ctx.fill()
  })
}

type Observation = 'galaxy' | 'nebula' | 'local'

const tour = [
  ['Follow one pixel from a color image to a single Hubble filter.', 'Explore a spiral arm'],
  [
    '1 / 3 · Find the bright knot in the circle. Its blue value in this sample is 938.',
    'Isolate blue',
  ],
  [
    '2 / 3 · This grayscale view shows blue light. Look for faint detail around the knot.',
    'Lift the shadows',
  ],
  [
    '3 / 3 · Asinh brightens the arm. The same pixel still reads 938. Save PNG for color or FITS for the values.',
    'Full galaxy',
  ],
] as const

export function startAstronomy() {
  const file = input('file')
  const status = element('status')
  const controls = element<HTMLFieldSetElement>('controls')
  const datasets = element<HTMLSelectElement>('dataset')
  const bands = element<HTMLSelectElement>('layer')
  const plane = input('plane')
  const black = input('black')
  const white = input('white')
  const screen = element('screen')
  const field = element('field')
  const canvas = element<HTMLCanvasElement>('image')
  const target = element('target')
  const values = element('values')
  const sky = element('coordinates')
  const saved = element('save-status')
  const png = button('png')
  const fits = button('fits')
  const next = button('next')
  const stretches = document.querySelectorAll<HTMLButtonElement>('[data-stretch]')
  const palettes = document.querySelectorAll<HTMLButtonElement>('[data-palette]')

  let worker: Worker | undefined
  let loading: AbortController | undefined
  let local: File | undefined
  let observation: Observation = 'galaxy'
  let step = 0
  let format = ''
  let catalog: SkyImage[] = []
  let selected: SkyImage | undefined
  let stretch: Display['stretch'] = 'asinh'
  let palette: Display['palette'] = 'grayscale'
  let pending = false
  let dirty = false
  let saving = false
  let zoom = 1
  let x = 0
  let y = 0

  function send(message: SkyRequest) {
    worker?.postMessage(message)
  }

  function position() {
    if (!selected) return
    const { width, height } = selected
    const factor = zoom * Math.min(screen.clientWidth / width, screen.clientHeight / height)
    function offset(available: number, size: number, center: number) {
      const remaining = available - size * factor
      if (remaining >= 0) return remaining / 2
      return Math.max(remaining, Math.min(0, available / 2 - (center + 0.5) * factor))
    }
    field.style.width = `${width * factor}px`
    field.style.height = `${height * factor}px`
    field.style.left = `${offset(screen.clientWidth, width, x)}px`
    field.style.top = `${offset(screen.clientHeight, height, y)}px`
    button('fit').textContent = `${zoom}×`
    button('in').disabled = zoom >= 8
    button('out').disabled = zoom === 1
  }
  new ResizeObserver(position).observe(screen)
  function magnify(level: number) {
    zoom = Math.min(8, Math.max(1, level))
    position()
  }
  button('in').onclick = () => magnify(zoom * 2)
  button('out').onclick = () => magnify(zoom / 2)
  button('fit').onclick = () => magnify(1)

  function probe(column: number, row: number, visible = true) {
    if (!selected || pending || field.hidden) return
    const { width, height } = selected
    x = Math.max(0, Math.min(width - 1, column))
    y = Math.max(0, Math.min(height - 1, row))
    target.style.left = `${(100 * (x + 0.5)) / width}%`
    target.style.top = `${(100 * (y + 0.5)) / height}%`
    target.hidden = !visible
    send({ type: 'probe', x, y: format === 'FITS' ? height - y - 1 : y })
  }
  function locate(event: PointerEvent) {
    values.setAttribute('aria-live', 'off')
    const rect = canvas.getBoundingClientRect()
    probe(
      Math.floor(((event.clientX - rect.left) * canvas.width) / rect.width),
      Math.floor(((event.clientY - rect.top) * canvas.height) / rect.height),
    )
  }
  canvas.onpointerdown = locate
  canvas.onpointermove = (event) => {
    if (event.pointerType !== 'touch') locate(event)
  }
  canvas.onkeydown = (event) => {
    values.setAttribute('aria-live', 'polite')
    if (selected && event.key === 'Home') {
      event.preventDefault()
      probe(0, format === 'FITS' ? selected.height - 1 : 0)
      position()
      return
    }
    const dx = Number(event.key === 'ArrowRight') - Number(event.key === 'ArrowLeft')
    const dy = Number(event.key === 'ArrowDown') - Number(event.key === 'ArrowUp')
    if (!dx && !dy) return
    event.preventDefault()
    probe(x + dx, y + dy)
    if (zoom > 1) position()
  }

  function render() {
    if (!selected || saving) return
    const layer =
      selected.layers > 64
        ? plane.value && plane.validity.valid
          ? plane.valueAsNumber - 1
          : 0
        : Number(bands.value)
    element('colors').hidden = layer === -1
    element('low').textContent = `${black.value}%`
    element('high').textContent = `${white.value}%`
    for (const node of stretches)
      node.setAttribute('aria-pressed', String(node.dataset.stretch === stretch))
    for (const node of palettes)
      node.setAttribute('aria-pressed', String(node.dataset.palette === palette))
    saved.textContent = ''
    png.disabled = fits.disabled = next.disabled = true
    if (pending) {
      dirty = true
      return
    }
    pending = true
    send({
      type: 'render',
      dataset: selected.id,
      arm: step > 0,
      layer,
      stretch,
      strength: observation === 'galaxy' ? 30 : observation === 'nebula' ? 2 : 10,
      palette,
      black: black.valueAsNumber,
      white: white.valueAsNumber,
    })
  }
  function reset() {
    if (!selected || saving) return
    black.value = '1'
    white.value = '99.9'
    stretch = 'asinh'
    palette = observation === 'nebula' ? 'inferno' : 'grayscale'
    if (observation === 'galaxy') {
      const [hint, label] = tour[step] ?? tour[0]
      element('hint').textContent = hint
      next.textContent = label
      if (step > 0) {
        bands.value = step === 1 ? '-1' : '2'
        if (step === 2) stretch = 'linear'
        if (step === 3) palette = 'magma'
      }
    }
    magnify(1)
    render()
  }
  function selectImage() {
    selected = catalog.find((entry) => entry.id === datasets.value)
    if (!selected) return
    element('tour').hidden = observation !== 'galaxy'
    if (step > 0) selected = { ...selected, width: spiralArm.width, height: spiralArm.height }
    const { layers, width, height, sampleType } = selected
    x = Math.floor(width / 2)
    y = Math.floor(height / 2)
    target.hidden = step === 0
    field.hidden = true
    status.textContent = 'Reading image planes…'
    element('info').textContent =
      `${format} · ${width} × ${height} · ${sampleType} · ${layers} ${layers === 1 ? 'plane' : 'planes'}`
    element('bands').hidden = layers < 2 || layers > 64
    element('planes').hidden = layers <= 64
    plane.max = String(layers)
    plane.value = '1'
    element('depth').textContent = `(1–${layers})`
    bands.replaceChildren()
    if (layers >= 3 && layers <= 64 && width * height <= 2097152) {
      bands.add(new Option('RGB · planes 1–3', '-1'))
    }
    if (layers <= 64) {
      const names =
        observation === 'galaxy'
          ? ['Red · F814W', 'Green · F555W', 'Blue · F435W']
          : selected.rgb
            ? ['Red', 'Green', 'Blue']
            : []
      for (let i = 0; i < layers; i++)
        bands.add(new Option(names[i] ?? `Plane ${i + 1}`, String(i)))
      if (!selected.rgb && observation !== 'galaxy') bands.value = '0'
    }
    controls.disabled = false
    reset()
  }
  plane.onchange = () => {
    if (!plane.validity.valid || !plane.value) plane.value = '1'
    render()
  }
  datasets.onchange = selectImage
  bands.onchange = render
  black.oninput = white.oninput = render
  button('reset').onclick = reset
  next.onclick = () => {
    step = (step + 1) % tour.length
    history.replaceState(null, '', step ? '#spiral-arm' : '#galaxy')
    selectImage()
  }
  for (const node of stretches)
    node.onclick = () => {
      const value = node.dataset.stretch
      if (value === 'linear' || value === 'log' || value === 'asinh') stretch = value
      render()
    }
  for (const node of palettes)
    node.onclick = () => {
      const value = node.dataset.palette
      if (value === 'grayscale' || value === 'magma' || value === 'inferno' || value === 'viridis')
        palette = value
      render()
    }

  function setSaving(active: boolean) {
    saving = active
    png.disabled = fits.disabled = next.disabled = controls.disabled = active
  }
  function save(format: 'png' | 'fits') {
    setSaving(true)
    saved.textContent = `Writing ${format.toUpperCase()}…`
    send({ type: 'save', format })
  }
  png.onclick = () => save('png')
  fits.onclick = () => save('fits')

  function error(message: string) {
    if (saving) {
      setSaving(false)
      saved.textContent = message
      return
    }
    pending = false
    if (dirty) {
      dirty = false
      render()
      return
    }
    field.hidden = true
    status.textContent = message
    element('xy').textContent = ''
    values.textContent = ''
    sky.textContent = ''
    plot([])
  }
  function receive(reply: SkyReply) {
    switch (reply.type) {
      case 'catalog':
        format = reply.format
        catalog = reply.images
        datasets.replaceChildren(...catalog.map(({ name, id }) => new Option(name, id)))
        element('datasets').hidden = catalog.length < 2
        selectImage()
        break
      case 'rendered': {
        pending = false
        if (dirty) {
          dirty = false
          render()
          return
        }
        if (!selected) return
        const ctx = canvas.getContext('2d')
        if (!ctx) return error('This browser needs 2D canvas support.')
        canvas.width = selected.width
        canvas.height = selected.height
        ctx.putImageData(new ImageData(reply.pixels, selected.width, selected.height), 0, 0)
        field.hidden = false
        status.textContent = ''
        png.disabled = fits.disabled = next.disabled = false
        plot(reply.histogram)
        probe(x, y, !target.hidden)
        break
      }
      case 'sample':
        if (!selected || pending || field.hidden) return
        element('xy').textContent = `X ${reply.x + 1}   Y ${reply.y + 1}`
        sky.textContent = reply.sky
          ? `RA ${reply.sky.ra.toFixed(5)}°   Dec ${reply.sky.dec.toFixed(5)}°`
          : ''
        values.replaceChildren(
          ...reply.values.map((value, i) => {
            const node = document.createElement('span')
            const label = reply.values.length > 1 ? `${'RGB'[i]} ` : ''
            node.textContent = label + (Number.isFinite(value) ? String(value) : 'No data')
            return node
          }),
          selected.unit,
        )
        break
      case 'download': {
        const link = document.createElement('a')
        const name = step ? 'm51-spiral-arm' : observation === 'local' ? 'observation' : observation
        link.download = `${name}.${reply.format}`
        link.href = URL.createObjectURL(reply.blob)
        link.click()
        setTimeout(() => URL.revokeObjectURL(link.href), 30000)
        saved.textContent = ''
        setSaving(false)
        break
      }
      case 'error':
        error(reply.message)
    }
  }

  async function open(which: Observation) {
    observation = which
    step = which === 'galaxy' && location.hash === '#spiral-arm' ? 1 : 0
    element('tour').hidden = true
    loading?.abort()
    const controller = new AbortController()
    loading = controller
    worker?.terminate()
    worker = undefined
    selected = undefined
    pending = dirty = saving = false
    png.disabled = fits.disabled = next.disabled = controls.disabled = field.hidden = true
    element('datasets').hidden = element('bands').hidden = element('planes').hidden = true
    saved.textContent =
      sky.textContent =
      values.textContent =
      element('xy').textContent =
      element('info').textContent =
        ''
    status.textContent = 'Opening observation…'
    plot([])
    for (const key of ['galaxy', 'nebula', 'local']) {
      button(key).setAttribute('aria-pressed', String(key === which))
    }
    element('galaxy-info').hidden = which !== 'galaxy'
    element('nebula-info').hidden = which !== 'nebula'
    element('credit').hidden = which === 'local'
    canvas.setAttribute('aria-label', button(which).textContent?.trim() || 'Local observation')
    try {
      let data = local
      if (which !== 'local') {
        const path = `/fixtures/astronomy/${which}.fits`
        const response = await fetch(path, {
          signal: controller.signal,
          mode: 'same-origin',
          redirect: 'error',
        })
        if (!response.ok)
          throw new Error('Could not load the sample. Choose another image or open a local file.')
        data = new File([await response.blob()], `${which}.fits`)
      }
      if (!data || controller.signal.aborted) return
      const decoder = new Worker(new URL('./astronomy-worker-entry.ts', import.meta.url), {
        type: 'module',
      })
      worker = decoder
      decoder.onmessage = (event: MessageEvent<SkyReply>) => {
        if (worker === decoder && isDedicatedWorkerMessage(event)) receive(event.data)
      }
      decoder.onerror = () => {
        if (worker === decoder)
          error('Could not start the astronomy viewer. Reload this page and try again.')
      }
      send(data)
    } catch (cause) {
      if (!controller.signal.aborted)
        error(cause instanceof Error ? cause.message : 'Cannot open this image.')
    }
  }
  function openLocal(item?: File) {
    if (!item) return
    local = item
    button('local').textContent = item.name
    button('local').hidden = false
    void open('local')
  }
  button('choose').onclick = () => file.click()
  file.onchange = () => {
    openLocal(file.files?.[0])
    file.value = ''
  }
  document.addEventListener('dragover', (event) => event.preventDefault())
  document.addEventListener('drop', (event) => {
    event.preventDefault()
    openLocal(event.dataTransfer?.files[0])
  })
  function showSample(which: 'galaxy' | 'nebula') {
    history.replaceState(null, '', `#${which}`)
    void open(which)
  }
  const fromLink = () => open(location.hash === '#nebula' ? 'nebula' : 'galaxy')
  button('galaxy').onclick = () => showSample('galaxy')
  button('nebula').onclick = () => showSample('nebula')
  button('local').onclick = () => open('local')
  window.addEventListener('hashchange', fromLink)
  void fromLink()
}

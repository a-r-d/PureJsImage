import { isDedicatedWorkerMessage } from '../worker-message.ts'
import type { BundleInput, BundleView, VerifierReply, VerifierRequest } from './verifier-types.ts'
import {
  button,
  channelPageSize,
  element,
  input,
  message,
  showChannels,
  showPixel,
  showResult,
  status,
  verification,
} from './verifier-view.ts'

type Preset = 'embedded' | 'reference' | 'mismatch'
type Choice = BundleInput | { kind: 'sample'; preset: Preset }

const base = '/measurements/v1/'
const sampleNames = {
  embedded: 'Example with embedded samples',
  reference: 'Reference-only example',
  mismatch: 'Deliberately changed sample',
}

const exampleFiles = new Map<string, Promise<File>>()
function example(name: string) {
  const previous = exampleFiles.get(name)
  if (previous) return previous
  const loading = fetch(base + name).then(async (response) => {
    if (!response.ok) throw new Error('Example unavailable.')
    return new File([await response.blob()], name)
  })
  exampleFiles.set(name, loading)
  void loading.catch(() => exampleFiles.delete(name))
  return loading
}

export function startVerifier() {
  const root = document.getElementById('measurement-verifier')
  if (!root) return
  const presets = root.querySelectorAll<HTMLButtonElement>('[data-mv-sample]')
  const directory = input('directory')
  const picker = input('input')
  const original = input('original-input')
  const enviDirectory = input('envi-directory')
  const sourceButton = button('original-sample')
  const publicSources = [
    { digest: sourceButton.dataset.raman, label: 'Use example WDF', file: 'raman.wdf' },
    { digest: sourceButton.dataset.wood, label: 'Use wood WDF', file: 'wood.wdf' },
    { digest: sourceButton.dataset.eds, label: 'Use example BCF', file: 'bcf-map.bcf' },
  ]
  const folderSupport = 'webkitdirectory' in directory
  button('folder').hidden = !folderSupport
  let worker: Worker | undefined
  let choice: Choice | undefined
  let view: BundleView | undefined
  let preview: string | undefined
  let running = false
  let sourceName: string | undefined
  let firstChannel = 0

  function busy(working: boolean) {
    running = working
    const replay = view?.integrity.replay
    const folder = view?.selection.kind === 'ndvi'
    button('again').disabled = working || !view
    button('replay').disabled = working || replay?.subset !== 'available'
    button('original-open').disabled =
      working || replay?.original !== 'requires-source' || (folder && !folderSupport)
    button('envi-folder').hidden =
      !folderSupport ||
      view?.reader.id !== 'purejsimage/envi' ||
      replay?.original !== 'requires-source'
    button('envi-folder').disabled = working
    sourceButton.disabled = working || replay?.original !== 'requires-source'
    button('cancel').hidden = !working
    button('retry').hidden = working || Boolean(view) || !choice
  }

  function close(keepIdleWorker = false) {
    if (!keepIdleWorker || running) {
      worker?.terminate()
      worker = undefined
    }
    view = undefined
    if (preview) URL.revokeObjectURL(preview)
    preview = undefined
    element('image').removeAttribute('src')
    element('result').hidden = true
    element('evidence').hidden = true
    element('channels').hidden = true
    firstChannel = 0
    for (const detail of element('evidence').querySelectorAll('details')) detail.open = false
    for (const id of [
      'labels',
      'point-label',
      'scale',
      'result-name',
      'roi',
      'files-label',
      'cost',
      'products',
      'samples',
      'math',
      'recipe',
      'centers',
      'native',
      'provenance',
      'manifest',
      'reads',
    ])
      element(id).replaceChildren()
    for (const coord of ['x', 'y']) {
      const field = input(coord)
      field.value = ''
      field.removeAttribute('min')
      field.removeAttribute('max')
    }
    element('subset-hint').textContent =
      'Recalculate every value and mask from the embedded subset.'
    element('original-hint').textContent = 'Match the acquisition bytes and repeat the measurement.'
    button('original-open').textContent = 'Choose original'
    sourceButton.hidden = true
    sourceName = undefined
    for (const mode of ['integrity', 'subset', 'original'] as const) status(mode, 'Unchecked')
    busy(false)
  }

  function send(request: VerifierRequest) {
    worker?.postMessage(request)
  }

  function receive(reply: VerifierReply) {
    if (reply.action === 'pixel') {
      if (view) {
        view.pixel = reply.pixel
        showPixel(view, firstChannel)
      }
      return
    }
    if (reply.action === 'ready') {
      view = reply.view
      preview = URL.createObjectURL(view.preview)
      showResult(view, preview)
      status('integrity', 'Verified')
      const digest = view.resources.length === 1 ? view.resources[0]?.digest : undefined
      const source = publicSources.find((entry) => digest && entry.digest === digest)
      if (source && view.integrity.replay.original === 'requires-source') {
        sourceName = source.file
        sourceButton.textContent = source.label
        sourceButton.hidden = false
      }
      if (view.selection.kind === 'ndvi' && !folderSupport) {
        status('original', 'Unavailable')
        element('original-hint').textContent =
          'This browser cannot open a SAFE directory. Use the local CLI for original replay.'
      }
      const label = choice?.kind === 'sample' ? sampleNames[choice.preset] : 'Local result'
      const hint =
        choice?.kind === 'sample' && choice.preset === 'mismatch'
          ? 'Digests match. Replay the subset to find the changed value.'
          : 'The files match the recorded manifest and project.'
      message(`${label}. ${hint}`)
    } else if (reply.action === 'verified') verification(reply.report)
    else {
      status(reply.mode, reply.state)
      message(reply.message, true)
    }
    busy(false)
  }

  async function open(next: Choice) {
    choice = next
    // An idle worker can load another result while offline. During a run,
    // replacement must stop the outstanding reads and discard late replies.
    close(true)
    busy(true)
    const preset = next.kind === 'sample' ? next.preset : undefined
    for (const control of presets)
      control.setAttribute('aria-pressed', String(preset === control.dataset.mvSample))
    message('Reading the result and checking its files…')
    status('integrity', 'Checking')
    const active =
      worker ?? new Worker(new URL('./verifier-worker.ts', import.meta.url), { type: 'module' })
    worker = active
    active.onmessage = (event: MessageEvent<VerifierReply>) => {
      if (worker === active && isDedicatedWorkerMessage(event)) receive(event.data)
    }
    active.onerror = () => {
      if (worker !== active) return
      close()
      status('integrity', 'Unavailable')
      message('The verifier worker could not start. Reopen the result or use the local CLI.', true)
    }
    try {
      const data: BundleInput =
        next.kind === 'sample'
          ? { kind: 'files', files: [await example(`raman-${next.preset}.zip`)] }
          : next
      if (worker === active) send({ action: 'open', input: data })
    } catch {
      if (worker !== active) return
      close()
      status('integrity', 'Unavailable')
      message('Cannot open this example. Try again or open your own saved result.', true)
    }
  }

  function select(files: FileList | null) {
    if (files && files.length > 9) {
      choice = undefined
      close()
      status('integrity', 'Failed')
      message('Choose one lab ZIP or only the files inside a single CLI result.', true)
      return
    }
    if (files?.length) void open({ kind: 'files', files: Array.from(files) })
  }

  for (const control of presets) {
    const preset = control.dataset.mvSample
    if (preset === 'reference' || preset === 'embedded' || preset === 'mismatch')
      control.onclick = () => void open({ kind: 'sample', preset })
  }
  for (const [field, id] of [
    [directory, 'folder'],
    [picker, 'choose'],
  ] as const) {
    button(id).onclick = () => field.click()
    field.onchange = () => {
      select(field.files)
      field.value = ''
    }
  }
  root.ondragover = (event) => {
    event.preventDefault()
    element('drop').toggleAttribute('data-over', true)
  }
  root.ondragleave = () => element('drop').removeAttribute('data-over')
  root.ondrop = (event) => {
    event.preventDefault()
    element('drop').removeAttribute('data-over')
    select(event.dataTransfer?.files ?? null)
  }
  button('cancel').onclick = () => {
    close()
    message('Cancelled. Reopen the result to check it again.')
  }
  button('retry').onclick = button('again').onclick = () => {
    if (choice) void open(choice)
  }
  button('replay').onclick = () => {
    busy(true)
    status('subset', 'Checking')
    message('Recalculating products and validity masks…')
    send({ action: 'verify', mode: 'subset' })
  }
  function checkOriginal(files: readonly File[]) {
    if (!files.length) return
    if (files.length > 4096) {
      status('original', 'Unavailable')
      message(
        'Choose a single acquisition with at most 4,096 files. For larger scenes, use the CLI.',
        true,
      )
      return
    }
    busy(true)
    status('original', 'Checking')
    message('Checking the source and repeating the saved measurement…')
    send({
      action: 'verify',
      mode: 'original',
      originals: files.map((file) => ({ name: file.webkitRelativePath || file.name, file })),
    })
  }
  for (const [field, id] of [
    [original, 'original-open'],
    [enviDirectory, 'envi-folder'],
  ] as const) {
    button(id).onclick = () => field.click()
    field.onchange = () => {
      if (field.files) checkOriginal(Array.from(field.files))
      field.value = ''
    }
  }
  sourceButton.onclick = async () => {
    if (!sourceName) return
    const active = worker
    busy(true)
    status('original', 'Checking')
    try {
      const sample = await example(sourceName)
      if (worker === active) checkOriginal([sample])
    } catch {
      if (worker !== active) return
      busy(false)
      status('original', 'Unavailable')
      message('Cannot open the example source. Choose a local copy.', true)
    }
  }

  const x = input('x')
  const y = input('y')
  for (const [name, step] of [
    ['previous', -1],
    ['next', 1],
  ] as const) {
    button(name).onclick = () => {
      if (!view) return
      firstChannel += step * channelPageSize
      showChannels(view, firstChannel)
    }
  }
  x.onchange = y.onchange = () => {
    if (!x.reportValidity() || !y.reportValidity()) return
    send({ action: 'pixel', x: x.valueAsNumber, y: y.valueAsNumber })
  }
  const map = button('map')
  map.onclick = (event) => {
    if (!view) return
    if (event.detail === 0) {
      x.focus()
      return
    }
    const roi = view.summary.roi
    const rect = map.getBoundingClientRect()
    const column = Math.floor(((event.clientX - rect.left) * roi.width) / rect.width)
    const row = Math.floor(((event.clientY - rect.top) * roi.height) / rect.height)
    send({
      action: 'pixel',
      x: roi.x + Math.max(0, Math.min(roi.width - 1, column)),
      y: roi.y + Math.max(0, Math.min(roi.height - 1, row)),
    })
  }
  // Keep user files in this tab. A worker receives its own snapshot of the bytes.
  document.addEventListener('measurement-bundle', (event) => {
    if (!(event instanceof CustomEvent)) return
    const files: unknown = event.detail
    if (!(files instanceof Map) || files.size > 9) return
    let size = 0
    for (const [name, bytes] of files) {
      if (typeof name !== 'string' || !(bytes instanceof Uint8Array)) return
      size += bytes.byteLength
    }
    if (size > 64 * 1024 * 1024) return
    root.hidden = false
    void open({ kind: 'memory', files })
    element('title').focus()
    root.scrollIntoView({ block: 'start' })
  })
  document.addEventListener('measurement-clear', () => {
    if (root.dataset.embedded !== 'true') return
    choice = undefined
    close()
  })
  window.addEventListener('pagehide', () => {
    choice = undefined
    close()
    message('Reopen a saved result to check it again.')
  })
  window.addEventListener('pageshow', (event) => {
    if (event.persisted && root.dataset.embedded !== 'true')
      void open({ kind: 'sample', preset: 'embedded' })
  })
  if (root.dataset.embedded !== 'true') {
    // The three tiny examples and source remain usable if the network disappears.
    for (const file of ['raman-reference.zip', 'raman-mismatch.zip', 'raman.wdf'])
      void example(file)
    void open({ kind: 'sample', preset: 'embedded' })
  }
}

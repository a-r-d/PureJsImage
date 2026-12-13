import type { Inspection } from './hdr-gain-map-inspector-worker.ts'
import { isDedicatedWorkerMessage } from './worker-message.ts'

function element(selector: string): HTMLElement {
  const node = document.querySelector(selector)
  if (!(node instanceof HTMLElement)) throw new Error(`Missing ${selector}`)
  return node
}

const comparison = element('#comparison')
const clear = element('#clear-files')
const withMap = element('#with-map')
const withoutMap = element('#without-map')
const bytes = (count: number): string => `${count.toLocaleString('en-US')} bytes`
let sample: AbortController | undefined

function verdict(title: string, explanation: string, tone = 'neutral'): void {
  comparison.dataset.tone = tone
  element('#comparison strong').textContent = title
  element('#comparison span').textContent = explanation
}

function compare(): void {
  const a = original.status()
  const b = exported.status()
  if (a === 'loading' || b === 'loading') {
    verdict('Checking JPEG structure…', 'Looking for a linked gain map and its metadata.')
  } else if (a === 'uncertain' || b === 'uncertain') {
    verdict(
      'Could not verify the comparison',
      'See the file details below. An unreadable or unsupported file does not prove a map was lost.',
      'caution',
    )
  } else if (a === 'present' && b === 'present') {
    verdict(
      'Both JPEGs contain a gain map',
      'The export has a linked second image. This check cannot confirm that its pixels match the original.',
      'positive',
    )
  } else if (a === 'present' && b === 'absent') {
    verdict(
      'The export is missing the gain map',
      'Only the original has a supported map. Try exporting again with a tool that resizes both images.',
      'caution',
    )
  } else if (a === 'absent' && b) {
    verdict(
      b === 'present'
        ? 'Only the export has a recognized gain map'
        : 'No gain map found in either JPEG',
      'Check that the original is the full photo from your camera.',
    )
  } else if (a || b) {
    const label = a ? 'original' : 'export'
    verdict(
      (a ?? b) === 'present'
        ? `Gain map found in the ${label}`
        : `No gain map found in the ${label}`,
      a ? 'Choose the exported JPEG to compare.' : 'Choose the original JPEG to compare.',
    )
  } else {
    verdict(
      'Check one JPEG or compare two',
      'Choose a file or drop it into either box. Each file can be up to 128 MiB.',
    )
  }
}

function bindFile(id: string) {
  const get = (selector: string) => element(`#${id} ${selector}`)
  const input = get('input')
  if (!(input instanceof HTMLInputElement)) throw new Error('Missing JPEG input')
  const drop = get('.drop')
  let worker: Worker | undefined
  let status: Inspection['status'] | 'loading' | undefined

  function reset(): void {
    worker?.terminate()
    worker = undefined
    status = undefined
    get('.result').hidden = true
    get('.drop span').textContent = 'Choose JPEG'
    get('.warning').textContent = ''
    get('.bar').hidden = true
    get('.bar i').style.width = '0'
    for (const row of get('dl').querySelectorAll('div:not(:first-child)'))
      row.setAttribute('hidden', '')
  }

  function detail(selector: string, value: string): void {
    const node = get(selector)
    node.textContent = value
    node.parentElement?.removeAttribute('hidden')
  }

  function show(file: File, result: Inspection): void {
    worker?.terminate()
    worker = undefined
    status = result.status
    const finding = get('.finding')
    if (result.status === 'uncertain') {
      finding.textContent = 'Could not verify this JPEG'
      get('.warning').textContent = result.reason
    } else {
      finding.textContent = result.status === 'present' ? 'Gain map found' : 'No gain map found'
      get('.bar').hidden = false
      detail('.base', result.base)
      if (result.status === 'present') {
        const count = result.end - result.start
        const segment = get('.bar i')
        segment.style.left = `${(result.start / file.size) * 100}%`
        segment.style.width = `${(count / file.size) * 100}%`
        detail('.map', `${result.map} · ${bytes(count)}`)
        detail('.offset', result.start.toLocaleString('en-US'))
        detail('.metadata', result.metadata)
      }
    }
    compare()
  }

  function inspect(file: File): void {
    reset()
    clear.removeAttribute('disabled')
    status = 'loading'
    get('.drop span').textContent = file.name
    get('.result').hidden = false
    get('.finding').textContent = 'Checking…'
    get('.size').textContent = bytes(file.size)
    compare()
    const failed = () =>
      show(file, {
        status: 'uncertain',
        reason: 'The browser could not run this check. Try reloading the page.',
      })
    try {
      const task = new Worker(new URL('./hdr-gain-map-inspector-worker.ts', import.meta.url), {
        type: 'module',
      })
      worker = task
      task.addEventListener('message', (event: MessageEvent<Inspection>) => {
        if (task === worker && isDedicatedWorkerMessage(event)) show(file, event.data)
      })
      task.addEventListener('error', () => {
        if (task === worker) failed()
      })
      task.postMessage(file)
    } catch {
      failed()
    }
  }

  input.addEventListener('change', () => {
    const file = input.files?.[0]
    input.value = ''
    if (!file) return
    if (sample) resetAll()
    inspect(file)
  })
  drop.addEventListener('dragover', () => drop.classList.add('active'))
  drop.addEventListener('dragleave', () => drop.classList.remove('active'))
  drop.addEventListener('drop', () => drop.classList.remove('active'))
  return { inspect, reset, status: () => status }
}

const original = bindFile('original')
const exported = bindFile('export')

function resetAll(): void {
  sample?.abort()
  sample = undefined
  withMap.setAttribute('aria-pressed', 'false')
  withoutMap.setAttribute('aria-pressed', 'false')
  original.reset()
  exported.reset()
  clear.setAttribute('disabled', '')
  compare()
}

async function example(path: string, signal: AbortSignal): Promise<File> {
  const response = await fetch(path, { signal })
  if (!response.ok) throw new Error('Sample unavailable')
  return new File([await response.blob()], path.split('/').pop() ?? 'sample.jpg')
}

async function loadSample(name: 'paired' | 'base-only'): Promise<void> {
  resetAll()
  clear.removeAttribute('disabled')
  sample = new AbortController()
  const { signal } = sample
  verdict('Loading sample JPEGs…', 'You can also choose your own JPEGs.')
  try {
    const [source, output] = await Promise.all([
      example('/demo-data/hdr-surgery-synthetic-dual.jpg', signal),
      example(`/research/hdr-gain-maps/${name}.jpg`, signal),
    ])
    if (signal.aborted) return
    const active = name === 'paired' ? withMap : withoutMap
    active.setAttribute('aria-pressed', 'true')
    original.inspect(source)
    exported.inspect(output)
  } catch {
    if (!signal.aborted)
      verdict('Sample unavailable', 'Try again or choose a local JPEG.', 'caution')
  }
}

export function startHdrInspector(): void {
  clear.addEventListener('click', resetAll)
  withMap.addEventListener('click', () => loadSample('paired'))
  withoutMap.addEventListener('click', () => loadSample('base-only'))
}

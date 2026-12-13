import {
  formatSerTimestamp,
  openSer,
  rankSerFrames,
  type SerFrameScore,
  type SerVideo,
  stackSerFrames,
} from '../../../src/scientific/astronomy/ser.ts'
import type { StackedFrame } from '../../../src/scientific/astronomy/stack-tiles.ts'
import { encodeFits } from '../../../src/scientific/writers/fits.ts'

const url =
  'https://raw.githubusercontent.com/Rolf-Hempel/PlanetarySystemStacker/26e94be05612fce012d1bc0b25930d57232aab17/planetary_system_stacker/Videos/16bit_mono.ser'
const sampleHash = '43820987b37e545ebb2c3fa724699e3dbb70835a474400f3cadcaa53544f8aa0'

async function loadMoon(signal: AbortSignal) {
  const response = await fetch(url, { signal, credentials: 'omit', referrerPolicy: 'no-referrer' })
  if (!response.ok || !response.body)
    throw new Error('Could not fetch the lunar sample. Try a local recording.')
  const reader = response.body.getReader()
  const bytes = new Uint8Array(11232338)
  let offset = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    if (offset + value.length > bytes.length) {
      await reader.cancel()
      throw new Error('Unexpected lunar recording size.')
    }
    bytes.set(value, offset)
    offset += value.length
  }
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  const hex = Array.from(hash, (v) => v.toString(16).padStart(2, '0')).join('')
  if (offset !== bytes.length || hex !== sampleHash)
    throw new Error('The lunar recording did not match the expected SHA-256 hash.')
  return bytes
}

function paint(
  canvas: HTMLCanvasElement,
  values: ArrayLike<number>,
  video: SerVideo,
  white: number,
  channels: number,
) {
  canvas.width = video.width
  canvas.height = video.height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Canvas is unavailable.')
  const pixels = context.createImageData(video.width, video.height)
  for (let i = 0; i < video.width * video.height; i++) {
    const sample = values[i * channels + (channels === 3 ? 1 : 0)] ?? 0
    const value = (255 * sample) / white
    pixels.data[i * 4] = value
    pixels.data[i * 4 + 1] = value
    pixels.data[i * 4 + 2] = value
    pixels.data[i * 4 + 3] = 255
  }
  context.putImageData(pixels, 0, 0)
}

export function startPlanetary() {
  const byId = (name: string) => {
    const element = document.getElementById(name)
    if (!element) throw new Error(`Missing planetary control ${name}`)
    return element
  }
  const file = byId('file'),
    frame = byId('frame'),
    keep = byId('keep'),
    align = byId('align')
  const order = byId('order'),
    settings = byId('settings')
  const single = byId('single'),
    mean = byId('mean')
  const desk = byId('desk'),
    status = byId('status'),
    cancel = byId('cancel')
  if (
    !(
      file instanceof HTMLInputElement &&
      frame instanceof HTMLInputElement &&
      keep instanceof HTMLInputElement &&
      align instanceof HTMLInputElement &&
      order instanceof HTMLSelectElement &&
      settings instanceof HTMLFieldSetElement &&
      single instanceof HTMLCanvasElement &&
      mean instanceof HTMLCanvasElement
    )
  )
    throw new Error('Invalid planetary controls')
  let operation: AbortController | undefined
  let source: File | Uint8Array | undefined
  let video: SerVideo | undefined
  let ranking: readonly SerFrameScore[] = []
  let result: StackedFrame | undefined
  let white = 1

  const run = async (task: (signal: AbortSignal) => Promise<void>) => {
    operation?.abort()
    const controller = new AbortController()
    operation = controller
    settings.disabled = true
    cancel.hidden = false
    try {
      await task(controller.signal)
    } catch (error) {
      if (operation !== controller) return
      desk.hidden = true
      status.textContent = controller.signal.aborted
        ? 'Processing cancelled. Open a recording to try again.'
        : error instanceof Error
          ? error.message
          : 'Could not process this SER file.'
    } finally {
      if (operation === controller) {
        operation = undefined
        settings.disabled = false
        cancel.hidden = true
      }
    }
  }

  const plot = () => {
    const best = ranking[0]?.score || 1
    const bars = ranking.map(({ index, score }, position) => {
      const bar = document.createElement('span')
      bar.style.height = `${(100 * score) / best}%`
      bar.classList.toggle('keep', position < keep.valueAsNumber)
      bar.classList.toggle('active', index === frame.valueAsNumber - 1)
      return { bar, index }
    })
    byId('scores').replaceChildren(
      ...bars.sort((a, b) => a.index - b.index).map((item) => item.bar),
    )
    byId('total').textContent = keep.value
    byId('current').textContent = frame.value
  }

  const inspect = async (signal: AbortSignal) => {
    if (!video) return
    const index = frame.valueAsNumber - 1
    const sample = await video.readFrame(index, { signal })
    signal.throwIfAborted()
    paint(single, sample.data, video, white, video.channels)
    const rank = ranking.findIndex((item) => item.index === index)
    byId('rank').textContent = `Rank ${rank + 1} of ${ranking.length}`
    const date = sample.timestampUtc ? formatSerTimestamp(sample.timestampUtc) : 'No timestamp'
    byId('time').textContent =
      `Frame ${index + 1} · ${date} · Score ${ranking[rank]?.score.toFixed(2)}`
    plot()
  }

  const combine = async (signal: AbortSignal) => {
    if (!video) return
    const count = keep.valueAsNumber
    const selected = ranking.slice(0, count).map((item) => item.index)
    const radius = align.checked ? 6 : 0
    status.textContent = `Combining ${count} frames…`
    await new Promise((resolve) => setTimeout(resolve, 0))
    const combined = await stackSerFrames(video, selected, {
      signal,
      maxShift: radius,
      channel: video.channels === 3 ? 1 : 0,
      tileSize: 768,
    })
    signal.throwIfAborted()
    result = combined
    paint(mean, combined.data, video, white, 1)
    const moved = combined.shifts.filter((s) => s.dx || s.dy).length
    byId('kept').textContent = `${count} of ${ranking.length}`
    byId('method').textContent = radius ? 'Aligned mean' : 'Mean'
    status.textContent = `${count} frames kept · ${ranking.length - count} skipped · ${moved} shifted. White marks the frame on view.`
    plot()
  }

  const open = async (input: File | Uint8Array, signal: AbortSignal) => {
    source = input
    result = undefined
    desk.hidden = true
    status.textContent = 'Reading frames and measuring sharpness…'
    const recording = await openSer(input, {
      signal,
      endianConvention: order.value === 'spec' ? 'spec' : 'legacy',
      maxInputBytes: 32 * 1024 ** 3,
      maxFrames: 1_000_000,
      maxPixels: 4_000_000,
      maxWidth: 4096,
      maxHeight: 4096,
    })
    const count = Math.min(100, recording.frameCount)
    const scores = await rankSerFrames(recording, { signal, count })
    const first = await recording.readFrame(0, { signal })
    signal.throwIfAborted()
    video = recording
    ranking = scores
    white = 1
    for (const v of first.data) if (v > white) white = v
    frame.max = keep.max = String(count)
    frame.value = '1'
    keep.value = String(Math.ceil(count / 4))
    align.disabled = Math.min(video.width, video.height) < 16
    align.checked = !align.disabled
    byId('meta').textContent =
      `${video.width} × ${video.height} · ${video.pixelDepth}-bit ${video.layout} · ${video.byteOrder} endian · ${count} of ${video.frameCount} frames analyzed`
    desk.hidden = false
    await inspect(signal)
    await combine(signal)
  }

  byId('moon').onclick = () =>
    void run(async (signal) => {
      status.textContent = 'Downloading and checking the lunar recording…'
      desk.hidden = true
      order.value = 'legacy'
      const bytes = await loadMoon(signal)
      signal.throwIfAborted()
      await open(bytes, signal)
    })
  file.onchange = () => {
    const chosen = file.files?.[0]
    file.value = ''
    if (chosen) void run((signal) => open(chosen, signal))
  }
  order.onchange = () => {
    const current = source
    if (current) void run((signal) => open(current, signal))
  }
  cancel.onclick = () => operation?.abort()
  frame.oninput = plot
  frame.onchange = () => void run(inspect)
  byId('best').onclick = () => {
    frame.value = String((ranking[0]?.index ?? 0) + 1)
    void run(inspect)
  }
  keep.oninput = plot
  keep.onchange = align.onchange = () => void run(combine)
  byId('save').onclick = () =>
    void run(async (signal) => {
      if (!result || !video) return
      const dimensions = [video.width, video.height]
      const bytes = await encodeFits({
        dimensions,
        values: result.data,
        signal,
        header: { NCOMBINE: keep.valueAsNumber },
        extensions: [{ dimensions, values: result.coverage, header: { EXTNAME: 'COVERAGE' } }],
      })
      const link = document.createElement('a')
      link.href = URL.createObjectURL(new Blob([bytes], { type: 'application/fits' }))
      link.download = 'lucky-stack.fits'
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 30000)
    })
}

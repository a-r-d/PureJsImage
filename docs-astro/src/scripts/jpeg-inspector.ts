import { createImageLibrary } from 'purejsimage/browser'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { inspectJpeg, type JpegReport } from '../utils/jpeg-inspector.ts'

function element(name: string): HTMLElement {
  const node = document.getElementById(`jpg-${name}`)
  if (!node) throw new Error(`Missing JPEG inspector element ${name}`)
  return node
}
const image = element('image')
if (!(image instanceof HTMLImageElement)) throw new Error('Missing JPEG controls')
const status = element('status')
const result = element('result')
const bars = element('bars')
const unavailable = element('unavailable')
const number = new Intl.NumberFormat('en-US')
const colorNames = new Map([
  ['gray', 'Grayscale'],
  ['ycbcr', 'YCbCr'],
  ['rgb', 'RGB'],
  ['cmyk', 'CMYK'],
  ['ycck', 'YCCK'],
])
let version = 0
let previewUrl: string | undefined

function clearPreview() {
  if (previewUrl) URL.revokeObjectURL(previewUrl)
  previewUrl = undefined
  image.removeAttribute('src')
  image.hidden = true
}

function preview(file: Blob, report: JpegReport, index: number) {
  const scan = report.scans[index]
  if (!scan || !(image instanceof HTMLImageElement)) return
  for (const [position, button] of Array.from(bars.children).entries()) {
    button.setAttribute('aria-pressed', String(position === index))
  }
  const channels = report.colorSpace === 'ycbcr' ? ['Y', 'Cb', 'Cr'] : []
  const components = scan.components
    .map((id) => channels[report.components.indexOf(id)] ?? `ID ${id}`)
    .join(', ')
  const kind =
    scan.stop === 0
      ? 'Block averages (DC)'
      : scan.start > 0
        ? `Detail (AC ${scan.start}–${scan.stop})`
        : 'All frequencies'
  const bits = scan.high > 0 ? `refines bit ${scan.low}` : `first pass to bit ${scan.low}`
  element('scan').textContent =
    `Scan ${index + 1} of ${report.scans.length} · ${number.format(scan.bytes)} bytes`
  element('details').textContent = [
    kind,
    components,
    ...(report.mode === 'Progressive' ? [bits] : []),
  ].join(' · ')
  element('progress').textContent = `${number.format(scan.end)} bytes through scan ${index + 1}`
  clearPreview()
  unavailable.hidden = false
  if (report.width * report.height > 12_000_000) {
    unavailable.textContent = 'Preview available up to 12 megapixels.'
    return
  }
  unavailable.textContent = 'Loading preview…'
  const prefix = new Blob([file.slice(0, scan.end), new Uint8Array([0xff, 0xd9])], {
    type: 'image/jpeg',
  })
  previewUrl = URL.createObjectURL(prefix)
  image.src = previewUrl
}
image.onload = () => {
  unavailable.hidden = true
  image.hidden = false
}
image.onerror = () => {
  unavailable.textContent = 'Your browser could not display this scan.'
}

function render(file: Blob, report: JpegReport) {
  element('mode').textContent = report.mode
  element('dimensions').textContent = `${report.width} × ${report.height}`
  element('color').textContent = colorNames.get(report.colorSpace ?? '') ?? 'Unknown'
  element('sampling').textContent = report.sampling
  const { markers, scans } = report
  element('instructions').textContent =
    scans.length === 1
      ? 'This JPEG has one scan. The bar shows the size of the compressed data.'
      : 'Select a bar to preview the file through that scan. Taller bars contain more compressed bytes.'
  const max = Math.max(...scans.map((scan) => scan.bytes))
  scans.forEach((scan, index) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = String(index + 1)
    button.title = `Scan ${index + 1}, ${number.format(scan.bytes)} bytes`
    button.setAttribute('aria-label', button.title)
    button.style.setProperty('--height', `${(scan.bytes / max) * 100}px`)
    button.onclick = () => preview(file, report, index)
    button.onkeydown = (event) => {
      const direction = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
      if (!direction) return
      event.preventDefault()
      const next = bars.children[index + direction]
      if (next instanceof HTMLButtonElement) {
        next.focus()
        next.click()
      }
    }
    bars.append(button)
  })
  preview(file, report, scans.length - 1)
  bars.scrollLeft = bars.scrollWidth
  const labels = ['EXIF', 'ICC', 'XMP', 'Comment']
  element('metadata').textContent = labels
    .map((label) => `${label} ${markers.some((m) => m.label === label) ? 'present' : 'absent'}`)
    .join(' · ')
  const trailing = element('trailing')
  trailing.hidden = report.trailingBytes === 0
  trailing.textContent = `${number.format(report.trailingBytes)} bytes follow the end marker. Only the first JPEG is shown.`
  element('summary').textContent = `View ${markers.length} markers and byte offsets`
  const rows = element('rows')
  rows.replaceChildren()
  let nextScan = 0
  for (const marker of markers) {
    const row = document.createElement('tr')
    const scanBytes = marker.name === 'SOS' ? scans[nextScan++]?.bytes : undefined
    for (const text of [
      `${marker.name} ${marker.label}`,
      number.format(marker.offset),
      number.format(marker.bytes),
      scanBytes ? number.format(scanBytes) : '',
    ]) {
      const cell = document.createElement('td')
      cell.textContent = text
      row.append(cell)
    }
    rows.append(row)
  }
  element('save').onclick = () => {
    const link = document.createElement('a')
    link.href = URL.createObjectURL(
      new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }),
    )
    link.download = 'jpeg-structure.json'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  }
}

const mountain = fetch('/fixtures/exif/orientation-1.jpg').then(async (response) => {
  if (!response.ok) throw new Error('Could not load the sample.')
  return response.blob()
})

async function openFile(input: File | 'progressive' | 'baseline') {
  const current = ++version
  result.hidden = true
  bars.replaceChildren()
  element('save').onclick = null
  clearPreview()
  status.textContent = 'Reading the JPEG…'
  status.classList.remove('jpg-error')
  for (const name of ['progressive', 'baseline'])
    element(name).setAttribute('aria-pressed', String(input === name))
  try {
    let file: Blob
    if (input === 'progressive') {
      const source = await createImageLibrary([jpegCodec]).open(await mountain)
      file = await source
        .jpeg({ quality: 88, progressive: true, chromaSubsampling: '420' })
        .toBlob()
    } else file = input === 'baseline' ? await mountain : input
    const report = await inspectJpeg(file)
    if (current !== version) return
    result.hidden = false
    render(file, report)
    status.textContent = `${typeof input === 'string' ? 'Mountain sample' : 'Your JPEG'} · ${number.format(file.size)} bytes`
  } catch (error) {
    if (current !== version) return
    status.classList.add('jpg-error')
    status.textContent = error instanceof Error ? error.message : 'Could not read this JPEG.'
  }
}

export function startJpegInspector() {
  const picker = element('file')
  if (!(picker instanceof HTMLInputElement)) throw new Error('Missing JPEG file picker')
  element('choose').onclick = () => picker.click()
  picker.onchange = () => {
    const file = picker.files?.[0]
    picker.value = ''
    if (file) void openFile(file)
  }
  element('baseline').onclick = () => void openFile('baseline')
  element('progressive').onclick = () => void openFile('progressive')
  const drop = element('drop')
  drop.ondragover = (event) => {
    event.preventDefault()
    drop.classList.add('jpg-over')
  }
  drop.ondragleave = () => drop.classList.remove('jpg-over')
  drop.ondrop = (event) => {
    event.preventDefault()
    drop.classList.remove('jpg-over')
    const file = event.dataTransfer?.files[0]
    if (file) void openFile(file)
  }
  void openFile('progressive')
}

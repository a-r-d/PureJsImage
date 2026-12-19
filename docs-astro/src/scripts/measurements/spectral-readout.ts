import type {
  MeasurementInspection,
  MeasurementPreview,
  MeasurementReads,
  MeasurementRoi,
} from '../../../../src/analysis/measurements/index.ts'
import type { Saved, Trace } from './spectral-model.ts'
import { numberLabel } from './spectral-plots.ts'

export function element(id: string) {
  const e = document.getElementById(`sp-${id}`)
  if (!e) throw new Error(`Missing map control ${id}`)
  return e
}

export function control(id: string) {
  const e = element(id)
  if (!(e instanceof HTMLButtonElement)) throw new Error(`Missing button ${id}`)
  return e
}

export function field(id: string) {
  const e = element(id)
  if (!(e instanceof HTMLInputElement)) throw new Error(`Missing input ${id}`)
  return e
}

export function choice(id: string) {
  const e = element(id)
  if (!(e instanceof HTMLSelectElement)) throw new Error(`Missing menu ${id}`)
  return e
}

export function plot(id: string) {
  const e = element(id)
  if (!(e instanceof HTMLCanvasElement)) throw new Error(`Missing canvas ${id}`)
  return e
}

export function label(id: string, value: string) {
  element(id).textContent = value
}
const format = new Intl.NumberFormat('en-US')
export const count = (v: number | null) => (v === null ? 'Unknown' : format.format(v))

function row(id: string, values: string[]) {
  const tr = document.createElement('tr')
  for (const value of values) {
    const cell = document.createElement('td')
    cell.textContent = value
    tr.append(cell)
  }
  element(id).append(tr)
}

export function rawValues(trace: Trace, page: number) {
  const { values, coordinates, coordinateUnit } = trace.data
  label('raw-count', `· ${count(values.length)}`)
  label('center', coordinateUnit ?? 'Raw')
  element('raw-data').replaceChildren()
  const start = page * 64
  for (let i = start; i < Math.min(start + 64, values.length); i++)
    row('raw-data', [String(i), String(coordinates[i]), String(values[i])])
  element('page').hidden = values.length <= 64
  control('prev').disabled = page === 0
  control('next').disabled = start + 64 >= values.length
}

export function costs(
  inspection: MeasurementInspection,
  preview: MeasurementPreview,
  elapsed: number,
  output?: Saved,
) {
  const { execution, metadata, kernel } = preview.observed
  const total = output?.costs.logical.total
  const info = total ?? execution
  label(
    'cost',
    `${count(info.bytes)} B · ${count(info.reads)} reads · ${(output?.elapsed ?? elapsed).toFixed(1)} ms${output ? ' total' : ' numerical preview'}`,
  )
  element('phases').replaceChildren()
  function entry(
    phase: string,
    read: MeasurementReads,
    bytes: number | null = null,
    reads: number | null = null,
  ) {
    row('phases', [phase, count(bytes), count(read.bytes), count(reads), count(read.reads)])
  }
  const { sourceBytes } = inspection
  const planned = (exec: MeasurementReads) =>
    entry('Numerical', exec, preview.estimatedExecutionBytes, preview.estimatedExecutionReads)
  if (output) {
    const { logical, memory, output: bytes } = output.costs
    entry('Open', logical.metadata)
    entry('Identity 1', logical.identityBefore, sourceBytes)
    entry('Revalidation', logical.revalidation)
    // Embedded jobs can choose a different kernel. Use the plan we ran.
    entry('Numerical', logical.execution, output.planned.bytes, output.planned.reads)
    entry('Identity 2', logical.identityAfter, sourceBytes)
    entry('Total', logical.total)
    label(
      'usage',
      `Fresh open through ZIP creation, including verification. Peak managed kernel ${count(memory.peakManagedKernelBytes)} B. Arrays ${count(bytes.arrayBytes)} B. Files ${count(bytes.bundleBytes)} B. ZIP ${count(output.archive.length)} B.`,
    )
  } else {
    entry('Open once', metadata)
    planned(execution)
    label(
      'usage',
      `No identity passes. The displayed time covers the numerical preview. Managed kernel peak ${count(kernel.peakManagedBytes)} B of ${count(inspection.limits.maxWorkingBytes)} B allowed. Output and mask ${count(preview.values.byteLength + preview.mask.byteLength)} B.`,
    )
  }
  const eligible = sourceBytes <= inspection.limits.maxIdentityBytes
  label(
    'budget',
    `A full run opens the file again and reads ${count(sourceBytes)} B twice for identity, plus metadata and computation. ${eligible ? '' : 'This exceeds the 512 MiB limit per pass. Use a smaller file or set an explicit CLI budget.'}`,
  )
  return eligible
}

export function roiName(roi: MeasurementRoi) {
  return `${roi.width} × ${roi.height} at (${roi.x}, ${roi.y})`
}

export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function png(canvas: HTMLCanvasElement, title: string, roi: MeasurementRoi) {
  const output = document.createElement('canvas')
  output.width = canvas.width
  const scale = canvas.width / canvas.getBoundingClientRect().width
  output.height = canvas.height + Math.ceil(60 * scale)
  const c = output.getContext('2d')
  if (!c) return
  c.fillStyle = getComputedStyle(canvas).getPropertyValue('--surface')
  c.fillRect(0, 0, output.width, output.height)
  c.drawImage(canvas, 0, Math.round(40 * scale))
  c.scale(scale, scale)
  c.fillStyle = getComputedStyle(canvas).getPropertyValue('--text')
  c.font = 'bold 15px system-ui'
  c.fillText(title, 10, 18, output.width / scale - 20)
  c.font = '12px system-ui'
  c.fillText(`${roiName(roi)} · X right, Y down`, 10, 36, output.width / scale - 20)
  c.fillText('Magenta marks invalid values', 10, output.height / scale - 7)
  output.toBlob((blob) => {
    if (blob) download(blob, 'map.png')
  }, 'image/png')
}

export function displayValue(v: number | null) {
  return v === null ? 'Invalid' : numberLabel(v, 7)
}

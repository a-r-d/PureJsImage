import { estimateBuffers, examples, formatMiB } from '../utils/image-memory-calculator.ts'

function resultField(id: string) {
  const field = document.getElementById(`memory-${id}`)
  if (!field) throw new Error(`Missing calculator output: ${id}`)
  return field
}

export function startImageMemoryCalculator() {
  const form = document.getElementById('memory-calculator')
  if (!(form instanceof HTMLFormElement)) return

  const result = resultField('result')
  const jump = resultField('jump')
  const chart = resultField('chart')
  const error = resultField('error')
  const update = () => {
    const fields = new FormData(form)
    const jobs = Number(fields.get('jobs'))
    const budgetMiB = Number(fields.get('budgetMiB'))
    let buffers: ReturnType<typeof estimateBuffers>
    try {
      buffers = estimateBuffers({
        sourceWidth: Number(fields.get('sourceWidth')),
        sourceHeight: Number(fields.get('sourceHeight')),
        outputWidth: Number(fields.get('outputWidth')),
        outputHeight: Number(fields.get('outputHeight')),
        channels: Number(fields.get('channels')),
        depth: Number(fields.get('depth')),
        extraCopy: fields.has('extraCopy'),
        jobs,
        budgetMiB,
      })
    } catch (cause) {
      if (!(cause instanceof RangeError)) throw cause
      result.hidden = true
      jump.textContent = 'Check your settings ↓'
      jump.setAttribute('href', '#memory-error')
      error.textContent = cause.message
      return
    }
    error.textContent = ''
    const { source, output, copy, perJob, total, budget, capacity, bytesPerPixel } = buffers
    const room = budget - total
    const jobLabel = jobs === 1 ? 'job' : 'jobs'
    jump.textContent = `See estimate · ${formatMiB(total)} ↓`
    jump.setAttribute('href', '#memory-heading')
    jump.hidden = false
    resultField('total').textContent = formatMiB(total)
    resultField('bytes').textContent =
      `${total.toLocaleString('en-US')} bytes for ${jobs} ${jobLabel}`
    resultField('room').textContent =
      room === 0
        ? 'Exactly at the pixel budget'
        : `${formatMiB(Math.abs(room))} ${room < 0 ? 'over' : 'left in'} the ${budgetMiB.toLocaleString('en-US')} MiB budget`
    resultField('room').classList.toggle('over', room < 0)
    resultField('capacity').textContent =
      capacity === 0
        ? 'Even one job exceeds this budget. Try smaller dimensions or a larger budget.'
        : `${capacity.toLocaleString('en-US')} ${capacity === 1 ? 'job fits' : 'jobs fit'} in this pixel budget.`

    // Repeat the source, copy and output once per job on a common budget scale.
    const scale = Math.max(total, budget)
    chart.style.setProperty('--fill', `${(total / scale) * 100}%`)
    chart.style.setProperty('--over', `${(Math.max(0, -room) / scale) * 100}%`)
    chart.style.setProperty('--job', `${100 / jobs}%`)
    chart.style.setProperty('--source-end', `${(source / perJob) * 100}%`)
    chart.style.setProperty('--copy-end', `${((source + copy) / perJob) * 100}%`)

    resultField('source').textContent = formatMiB(source)
    resultField('copy-row').hidden = copy === 0
    resultField('copy').textContent = formatMiB(copy)
    resultField('output').textContent = formatMiB(output)
    resultField('per-job').textContent = formatMiB(perJob)
    resultField('format').textContent =
      `${bytesPerPixel} ${bytesPerPixel === 1 ? 'byte' : 'bytes'} per pixel in each buffer. This estimate excludes process overhead and codec memory.`
    result.hidden = false
  }

  form.addEventListener('input', update)
  form.addEventListener('submit', (event) => event.preventDefault())
  for (const button of form.querySelectorAll('button[data-example]')) {
    button.addEventListener('click', () => {
      const example = examples[Number(button.getAttribute('data-example'))]
      if (!example) return
      for (const [key, value] of Object.entries(example.settings)) {
        const control = form.elements.namedItem(key)
        if (control instanceof HTMLInputElement && typeof value === 'boolean')
          control.checked = value
        else if (control instanceof HTMLInputElement || control instanceof HTMLSelectElement)
          control.value = String(value)
      }
      update()
    })
  }
  update()
}

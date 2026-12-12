import { compressPhoto } from '../../../examples/jpeg-upload/browser.ts'
import { recordAction } from './recipe-events.ts'

export function startUploadGuide() {
  const file = document.querySelector('#upload-file')
  const limit = document.querySelector('#upload-limit')
  const run = document.querySelector('#upload-run')
  const save = document.querySelector('#upload-save')
  const preview = document.querySelector('#upload-preview')
  const status = document.querySelector('#upload-status')
  const sample = document.querySelector('#upload-sample')
  if (
    !(
      file instanceof HTMLInputElement &&
      limit instanceof HTMLSelectElement &&
      run instanceof HTMLButtonElement &&
      save instanceof HTMLAnchorElement &&
      preview instanceof HTMLImageElement &&
      status instanceof HTMLOutputElement &&
      sample instanceof HTMLButtonElement
    )
  )
    return

  const reset = () => {
    if (save.href) URL.revokeObjectURL(save.href)
    save.removeAttribute('href')
    save.hidden = true
    preview.hidden = true
    preview.removeAttribute('src')
    status.textContent = file.files?.length
      ? 'Ready to compress your JPEG.'
      : 'Using the sample JPEG.'
  }
  file.addEventListener('change', reset)
  limit.addEventListener('change', reset)
  sample.addEventListener('click', () => {
    file.value = ''
    reset()
  })
  run.addEventListener('click', async () => {
    reset()
    const chosen = file.files?.[0]
    const controls = [run, file, limit, sample]
    for (const control of controls) control.disabled = true
    status.textContent = 'Compressing…'
    try {
      let input: Blob
      if (chosen) input = chosen
      else {
        const response = await fetch('../assets/readme/whole-slide-viewer.jpg')
        if (!response.ok) throw new Error('Sample unavailable')
        input = await response.blob()
      }
      const result = await compressPhoto(input, Number(limit.value))
      const blob = new Blob([Uint8Array.from(result.data)], { type: 'image/jpeg' })
      save.href = URL.createObjectURL(blob)
      preview.src = save.href
      await preview.decode()
      preview.hidden = false
      save.hidden = false
      status.textContent = `${input.size.toLocaleString()} → ${result.bytes.toLocaleString()} bytes · ${result.width} × ${result.height} · quality ${result.quality} · ${result.attempts} attempt${result.attempts === 1 ? '' : 's'}`
      if (!chosen) recordAction('demo_success')
    } catch (error) {
      reset()
      status.textContent =
        error instanceof Error && 'code' in error && error.code === 'LIMIT_EXCEEDED'
          ? 'Size limit reached. Try a smaller source or a larger byte limit.'
          : 'Could not create a JPEG. Try a different JPEG or use the sample.'
    } finally {
      for (const control of controls) control.disabled = false
    }
  })
}

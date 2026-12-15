import ImageOptimizer from '@purejsimage/uppy'
import Uppy from '@uppy/core'

const form = document.querySelector('form')
const picker = document.querySelector<HTMLInputElement>('[type=file]')
const budget = document.querySelector<HTMLInputElement>('[type=number]')
const worker = document.querySelector<HTMLInputElement>('[type=checkbox]')
const status = document.querySelector('output')
const button = document.querySelector('button')
if (!form || !picker || !budget || !worker || !status || !button)
  throw new Error('Missing upload form')

form.oninput = () => {
  status.value = ''
}

form.onsubmit = async (event) => {
  event.preventDefault()
  const file = picker.files?.[0]
  if (!file) return
  picker.disabled = budget.disabled = worker.disabled = button.disabled = true
  status.value = 'Compressing…'
  const uppy = new Uppy({
    restrictions: { maxFileSize: 12_000_000, allowedFileTypes: ['image/jpeg'] },
  })
  try {
    uppy.use(ImageOptimizer, {
      maxBytes: budget.valueAsNumber,
      ...(worker.checked && {
        createWorker: () => new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }),
      }),
    })
    uppy.addUploader(async (ids) => {
      const files = uppy.getFilesByIds(ids)
      uppy.emit('upload-start', files)
      for (const photo of files) {
        if (!(photo.data instanceof File)) throw new Error('Missing optimized file')
        const response = await fetch('/upload', { method: 'POST', body: photo.data })
        if (!response.ok) throw new Error('Upload failed')
        const received = Number(await response.text())
        if (received !== photo.size) throw new Error('Upload size mismatch')
        uppy.emit('upload-success', photo, { status: response.status, body: {} })
        status.value = `Server received ${received} bytes. Original size was ${file.size} bytes.`
      }
    })
    uppy.addFile(file)
    await uppy.upload()
  } catch (error) {
    status.value = error instanceof Error ? error.message : 'Upload failed'
  } finally {
    uppy.destroy()
    picker.disabled = budget.disabled = worker.disabled = button.disabled = false
  }
}

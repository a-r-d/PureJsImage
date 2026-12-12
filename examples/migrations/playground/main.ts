import { resizePhoto } from './recipes.ts'

const picker = document.querySelector('input')
const reset = document.querySelector('button')
const status = document.querySelector('output')
const gallery = document.querySelector('section')
if (!picker || !reset || !status || !gallery) throw new Error('Missing controls')

async function loadSample() {
  const response = await fetch(new URL('./sample.jpg', import.meta.url))
  if (!response.ok) throw new Error('Sample unavailable')
  return response.blob()
}

const show = async (name: string, title: string, blob: Blob) => {
  const figure = document.createElement('figure')
  const caption = document.createElement('figcaption')
  caption.textContent = title
  const image = new Image()
  image.alt = title
  image.src = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = image.src
  link.download = name
  link.textContent = `Download ${name}`
  figure.append(caption, image, link)
  gallery.append(figure)
  await image.decode()
  image.after(
    `${image.naturalWidth} × ${image.naturalHeight} · ${blob.size.toLocaleString()} bytes`,
  )
}

const clearResults = () => {
  for (const image of gallery.querySelectorAll('img')) URL.revokeObjectURL(image.src)
  gallery.replaceChildren()
}

const run = async (file?: File) => {
  picker.disabled = true
  reset.disabled = true
  clearResults()
  status.value = 'Resizing…'
  try {
    const input = file ?? (await loadSample())
    const { avatar, preview } = await resizePhoto(input)
    await show('avatar.jpg', 'Avatar · center crop', avatar)
    await show('preview.jpg', 'Preview · whole photo', preview)
    status.value = file ? 'Your JPEG is ready.' : 'Showing the sample JPEG.'
  } catch {
    clearResults()
    status.value = file
      ? 'Try a JPEG up to 12 MB and 24 megapixels.'
      : 'Could not load the sample. Try your own JPEG.'
  } finally {
    picker.disabled = false
    reset.disabled = false
  }
}

picker.onchange = () => {
  const file = picker.files?.[0]
  if (file) void run(file)
}
reset.onclick = () => {
  picker.value = ''
  return run()
}
void run()

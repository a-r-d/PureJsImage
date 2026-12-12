const markers = [
  [56, 52, 255, 202, 88],
  [328, 52, 255, 247, 233],
  [56, 204, 25, 62, 53],
  [328, 204, 72, 213, 207],
] as const

export function initializeOrientationCheck() {
  const grid = document.querySelector('#samples')
  const toggle = document.querySelector<HTMLInputElement>('#ignore')
  const check = document.querySelector<HTMLElement>('.check')
  const button = check?.querySelector('button')
  const status = check?.querySelector('[role=status]')
  if (!grid || !toggle || !check || !button || !status) return
  if (CSS.supports('image-orientation', 'none') && toggle.parentElement) {
    toggle.parentElement.hidden = false
    grid.classList.toggle('stored', toggle.checked)
    toggle.addEventListener('change', () => grid.classList.toggle('stored', toggle.checked))
  }
  check.hidden = false
  button.addEventListener('click', async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 384
    canvas.height = 256
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) {
      status.textContent = 'Canvas is unavailable. Compare the previews with the reference image.'
      return
    }
    button.disabled = true
    const failed: number[] = []
    const previews = grid.querySelectorAll('img')
    for (const [index, preview] of previews.entries()) {
      try {
        // Decode separately so the stored-pixels switch cannot affect the check.
        const image = new Image()
        image.src = preview.src
        await image.decode()
        context.clearRect(0, 0, canvas.width, canvas.height)
        context.drawImage(image, 0, 0)
        const matches =
          image.naturalWidth === canvas.width &&
          image.naturalHeight === canvas.height &&
          markers.every(([x, y, red, green, blue]) => {
            const { data } = context.getImageData(x, y, 1, 1)
            return [red, green, blue].every(
              (value, channel) => Math.abs(value - (data[channel] ?? -255)) <= 24,
            )
          })
        if (!matches) failed.push(index + 1)
      } catch {
        status.textContent =
          'Could not load or read all the samples. Check your browser settings and try again.'
        button.disabled = false
        return
      }
    }
    status.textContent = failed.length
      ? `Unexpected dimensions or colors for tags ${failed.join(', ')}. Check the previews with EXIF enabled.`
      : `All ${previews.length} JPEGs passed. Canvas drew each one upright with all four markers in place.`
    button.disabled = false
  })
}

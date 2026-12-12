import { compressPhoto } from './browser.ts'

const picker = document.querySelector('input')
const status = document.querySelector('output')
if (picker && status) {
  picker.onchange = async () => {
    const file = picker.files?.[0]
    if (!file) return
    picker.disabled = true
    status.value = 'Compressing…'
    try {
      const result = await compressPhoto(file, 500_000)
      const body = new FormData()
      body.append(
        'photo',
        new Blob([Uint8Array.from(result.data)], {
          type: 'image/jpeg',
        }),
        'photo.jpg',
      )
      // Pass body to your upload endpoint.
      status.value = `Ready to upload ${result.bytes} bytes`
    } catch {
      status.value = 'No file to upload. Try a smaller JPEG.'
    } finally {
      picker.disabled = false
    }
  }
}

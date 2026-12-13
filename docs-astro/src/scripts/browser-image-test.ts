import { height, landscape, width } from './browser-image-sample.ts'

// A successful callback alone can mean the browser silently encoded PNG.
function signature(bytes: Uint8Array): string | undefined {
  const header = String.fromCharCode(...bytes)
  if (header.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png'
  if (header.startsWith('\xff\xd8\xff')) return 'image/jpeg'
  if (header.startsWith('RIFF') && header.startsWith('WEBP', 8)) return 'image/webp'
  if (header.startsWith('ftyp', 4)) {
    const end = Math.min(bytes.length, new DataView(bytes.buffer).getUint32(0))
    for (let offset = 8; offset + 4 <= end; offset += 4) {
      if (offset !== 12 && header.startsWith('avif', offset)) return 'image/avif'
    }
  }
  if (header.startsWith('\xff\x0a') || header.startsWith('\0\0\0\x0cJXL \r\n\x87\n'))
    return 'image/jxl'
  if (header.startsWith('GIF87a') || header.startsWith('GIF89a')) return 'image/gif'
  if (header.startsWith('BM')) return 'image/bmp'
  if (header.startsWith('II*\0') || header.startsWith('MM\0*')) return 'image/tiff'
  return undefined
}

async function timed<T>(task: Promise<T>): Promise<T> {
  let timer = 0
  const timeout = new Promise<never>((_, reject) => {
    timer = window.setTimeout(() => reject(new Error('Timeout')), 5000)
  })
  try {
    return await Promise.race([task, timeout])
  } finally {
    clearTimeout(timer)
  }
}

async function decode(img: HTMLImageElement) {
  img.hidden = true
  try {
    img.src = img.dataset.sample ?? ''
    await timed(img.decode())
    if (img.naturalWidth !== width || img.naturalHeight !== height) return 'Size mismatch'
    img.hidden = false
    return 'Decoded'
  } catch {
    return 'Failed'
  }
}

async function encode(mime: string, link: HTMLAnchorElement) {
  if (link.hasAttribute('href')) URL.revokeObjectURL(link.href)
  link.removeAttribute('href')
  link.hidden = true
  link.textContent = ''
  try {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context || !canvas.toBlob) return 'Unavailable'
    context.putImageData(new ImageData(landscape(), width, height), 0, 0)
    const blob = await timed(new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mime)))
    if (!blob?.size) return 'No file'
    const actual = signature(new Uint8Array(await blob.slice(0, 64).arrayBuffer()))
    if (!actual) return 'Unknown file'
    if (actual !== blob.type)
      return actual === 'image/png' && mime !== actual ? 'PNG fallback' : 'MIME mismatch'
    link.href = URL.createObjectURL(blob)
    link.download = `canvas-${mime.slice(6)}.${actual.slice(6)}`
    link.textContent = `${actual} · ${blob.size} B`
    link.setAttribute('aria-label', `Download ${link.download} (${blob.size} bytes)`)
    link.hidden = false
    if (actual === mime) return 'Encoded'
    return actual === 'image/png' ? 'PNG fallback' : 'Wrong format'
  } catch {
    return 'Failed'
  }
}

async function probe(row: HTMLTableRowElement) {
  const img = row.querySelector('img')
  const link = row.querySelector('a')
  const display = row.querySelector<HTMLElement>('[data-decode]')
  const save = row.querySelector<HTMLElement>('[data-export]')
  const mime = row.dataset.mime
  if (!img || !link || !display || !save || !mime) throw new Error('Missing test sample')
  for (const cell of [display, save]) {
    cell.textContent = 'Testing…'
    delete cell.dataset.good
  }
  const [read, write] = await Promise.all([decode(img), encode(mime, link)])
  display.textContent = read
  display.dataset.good = String(read === 'Decoded')
  save.textContent = write
  save.dataset.good = String(write === 'Encoded')
  return { mime, read, write, file: link.textContent }
}

export function testBrowserImages() {
  const rows = Array.from(document.querySelectorAll<HTMLTableRowElement>('#image-results tbody tr'))
  const status = document.querySelector('#test-status')
  const again = document.querySelector<HTMLButtonElement>('#test-again')
  const copy = document.querySelector<HTMLButtonElement>('#copy-results')
  const copied = document.querySelector('#copy-status')
  const manual = document.querySelector<HTMLTextAreaElement>('#manual-copy')
  if (!status || !again || !copy || !copied || !manual) return
  const run = async () => {
    again.disabled = true
    copy.disabled = true
    copied.textContent = ''
    manual.hidden = true
    status.textContent = `Checking ${rows.length} formats…`
    try {
      const results = await Promise.all(rows.map(probe))
      const decoded = results.filter(({ read }) => read === 'Decoded').length
      const encoded = results.filter(({ write }) => write === 'Encoded').length
      status.textContent = `${decoded} of ${rows.length} decoded · ${encoded} of ${rows.length} encoded`
      manual.value = [
        'Browser image test (32 × 24 still image)',
        status.textContent,
        'Requested type\tImage decode\tCanvas export\tReturned file',
        ...results.map(({ mime, read, write, file }) => [mime, read, write, file].join('\t')),
      ].join('\n')
      copy.disabled = false
    } catch {
      status.textContent = 'Could not run all the tests. Reload the page and try again.'
    } finally {
      again.disabled = false
    }
  }
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(manual.value)
      copied.textContent = 'Results copied.'
      manual.hidden = true
    } catch {
      copied.textContent = 'Clipboard unavailable. Copy the selected results below.'
      manual.hidden = false
      manual.select()
    }
  })
  again.addEventListener('click', run)
  void run()
}

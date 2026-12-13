import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium, firefox, webkit } from '@playwright/test'
import sharp from 'sharp'

const fixtures = []
for (let tag = 1; tag <= 8; tag++) {
  const jpeg = await readFile(`docs-astro/public/fixtures/exif/orientation-${tag}.jpg`)
  const metadata = await sharp(jpeg).metadata()
  assert.deepEqual(
    [metadata.format, metadata.orientation, metadata.width, metadata.height],
    ['jpeg', tag, tag <= 4 ? 384 : 256, tag <= 4 ? 256 : 384],
  )
  fixtures.push({ tag, bytes: Array.from(jpeg) })
}

const lines = [
  'browser,version,tag,sx,sy,width,height,fullCanvasYellow,rectYellow,clippedYellow,rectDiffBytes,clippedDiffBytes',
]
for (const engine of [chromium, firefox, webkit]) {
  const browser = await engine.launch(
    engine === chromium ? { channel: 'chrome', chromiumSandbox: true } : {},
  )
  try {
    const page = await browser.newPage()
    const rows = await page.evaluate(async (files) => {
      function context(width: number, height: number) {
        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = height
        const ctx = canvas.getContext('2d')
        if (!ctx) throw new Error('Missing Canvas 2D')
        return ctx
      }
      function yellow(data: Uint8ClampedArray) {
        let count = 0
        for (let i = 0; i < data.length; i += 4) {
          if ((data[i] ?? 0) > 230 && (data[i + 1] ?? 0) > 165 && (data[i + 2] ?? 255) < 100)
            count++
        }
        return count
      }
      function differences(reference: Uint8ClampedArray, candidate: Uint8ClampedArray) {
        let count = 0
        for (let i = 0; i < reference.length; i++) {
          if (reference[i] !== candidate[i]) count++
        }
        return count
      }
      const regions = [
        [0, 0, 96, 96],
        [14, 8, 88, 74],
        [262, 155, 100, 72],
        [0, 0, 384, 256],
      ] as const
      const output = []
      for (const { tag, bytes } of files) {
        const image = new Image()
        image.src = URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type: 'image/jpeg' }))
        try {
          await image.decode()
          if (image.naturalWidth !== 384 || image.naturalHeight !== 256)
            throw new Error(`Expected upright JPEG dimensions for tag ${tag}`)
          const full = context(384, 256)
          full.drawImage(image, 0, 0)
          for (const [x, y, width, height] of regions) {
            const reference = full.getImageData(x, y, width, height).data
            const rect = context(width, height)
            rect.drawImage(image, x, y, width, height, 0, 0, width, height)
            const clipped = context(width, height)
            clipped.drawImage(image, -x, -y)
            const a = rect.getImageData(0, 0, width, height).data
            const b = clipped.getImageData(0, 0, width, height).data
            output.push([
              tag,
              x,
              y,
              width,
              height,
              yellow(reference),
              yellow(a),
              yellow(b),
              differences(reference, a),
              differences(reference, b),
            ])
          }
        } finally {
          URL.revokeObjectURL(image.src)
        }
      }
      return output
    }, fixtures)
    for (const row of rows) lines.push([engine.name(), browser.version(), ...row].join(','))
  } finally {
    await browser.close()
  }
}
console.log(lines.join('\n'))

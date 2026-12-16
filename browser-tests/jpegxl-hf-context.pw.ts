import { expect, test } from '@playwright/test'
import { jpegxlCodec } from '../src/codec-entries/jpegxl.ts'
import { JpegXlBitReader } from '../src/codecs/jpegxl-bitstream.ts'
import { inspectJpegXlSource, JpegXlCodestreamSource } from '../src/codecs/jpegxl-container.ts'
import { readJpegXlSourceFrameStructures } from '../src/codecs/jpegxl-decode.ts'
import { resolveJpegXlLimits } from '../src/codecs/jpegxl-limits.ts'
import { createImageLibrary } from '../src/index.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { MemorySource, readExactly } from '../src/source.ts'
import { exhaustiveJpegXl } from '../tests/helpers/jpegxl-parity.ts'

const groups = 192
const width = groups * 256

// One scanline keeps the photo's 192 groups and 285,120 HF contexts.
const compactStream = async () => {
  const pixels = new Uint8Array(width * 3)
  for (let x = 0; x < width; x++) {
    pixels[x * 3] = (x * 51) & 255
    pixels[x * 3 + 2] = ((x * 13) >>> 3) & 255
  }
  const images = createImageLibrary([jpegxlCodec])
  const bytes = await images
    .fromRaw(pixels, { width, height: 1, format: 'rgb8' })
    .jpegxl({ mode: 'lossy', distance: 1, effort: 1 })
    .toUint8Array()

  // The encoder can choose one shared histogram. Ensure the regression still exercises
  // a large map by checking the default quantization flag and histogram count in HFGlobal.
  const source = new MemorySource(bytes)
  const structure = await inspectJpegXlSource(source, resolveJpegXlLimits())
  const stream = new JpegXlCodestreamSource(source, structure)
  const [frame] = await readJpegXlSourceFrameStructures(stream, defaultImageLimits)
  const section = frame?.sections[1 + frame.dcGroupCount]
  if (!section) throw new Error('Missing JPEG XL HF global section')
  const reader = new JpegXlBitReader(await readExactly(stream, section.offset, 2))
  expect(reader.readBits(1)).toBe(1)
  expect(reader.readBits(Math.ceil(Math.log2(groups))) + 1).toBe(groups)
  return bytes
}

test('workbench decodes an effort-1 stream with a large HF context map', async ({ page }) => {
  const file = exhaustiveJpegXl
    ? 'tests/fixtures/jpegxl/m7-effort1-context-map/image.jxl'
    : { name: 'image.jxl', mimeType: 'image/jxl', buffer: Buffer.from(await compactStream()) }
  await page.goto('/jpeg-xl/convert/')
  await expect(page.locator('#jxl-status')).toContainText('inspected and decoded locally')
  await page.locator('#jxl-file').setInputFiles(file)
  await expect(page.locator('#jxl-status')).toContainText(
    'image.jxl inspected and decoded locally',
    { timeout: exhaustiveJpegXl ? 90_000 : 30_000 },
  )
  await expect(page.locator('#jxl-summary')).toContainText(
    exhaustiveJpegXl ? '4000 × 3000' : `${width} × 1`,
  )
  const preview = await page.locator('#jxl-preview').evaluate((element) => {
    if (!(element instanceof HTMLCanvasElement)) throw new Error('Expected preview canvas')
    const context = element.getContext('2d')
    if (!context) throw new Error('Expected preview pixels')
    const row = context.getImageData(0, 0, element.width, 1).data
    const blue: number[] = []
    for (let x = 130; x < element.width; x += 256) blue.push(row[x * 4 + 2] ?? 0)
    return { width: element.width, height: element.height, blue }
  })
  if (exhaustiveJpegXl) {
    expect(preview.width).toBeGreaterThan(0)
    expect(preview.height).toBeGreaterThan(0)
  } else {
    expect([preview.width, preview.height]).toEqual([width, 1])
    // The input repeats every eight groups. Independent histograms must reproduce
    // the same pattern across the entire row, including the highest context IDs.
    expect(new Set(preview.blue.slice(0, 8)).size).toBe(8)
    expect(preview.blue.slice(8)).toEqual(preview.blue.slice(0, -8))
  }
})

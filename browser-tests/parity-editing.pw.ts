import { expect, test } from '@playwright/test'
import { build } from 'esbuild'

declare const library: typeof import('../src/browser.ts')
declare const apng: typeof import('../src/browser-apng.ts')
declare const png: typeof import('../src/codec-entries/png.ts')
declare const drawing: typeof import('../src/drawing.ts')
declare const edits: typeof import('../src/filters.ts')
declare const svg: typeof import('../src/svg/index.ts')
declare const tags: typeof import('../src/photo-metadata.ts')
declare const rgba: typeof import('../src/rgba.ts')
declare const placeholder: typeof import('../src/placeholder.ts')
declare const geometry: typeof import('../src/geometry.ts')
declare const crops: typeof import('../src/smart-crop.ts')
test('renders edited APNG frames, gradients, color filters and XMP in separate browser bundles', async ({
  page,
}) => {
  for (const [entry, globalName] of [
    ['browser', 'library'],
    ['browser-apng', 'apng'],
    ['codec-entries/png', 'png'],
    ['drawing', 'drawing'],
    ['filters', 'edits'],
    ['svg/index', 'svg'],
    ['photo-metadata', 'tags'],
    ['rgba', 'rgba'],
    ['placeholder', 'placeholder'],
    ['geometry', 'geometry'],
    ['smart-crop', 'crops'],
  ] as const) {
    const built = await build({
      bundle: true,
      write: false,
      platform: 'browser',
      entryPoints: [`src/${entry}.ts`],
      globalName,
      format: 'iife',
    })
    await page.addScriptTag({ content: built.outputFiles[0]?.text ?? '' })
  }
  const report = await page.evaluate(async () => {
    const lib = library.createImageLibrary([png.pngCodec])
    const width = 12,
      height = 8
    const sink = new library.Uint8ArraySink()
    const frames = [11, 21, 31].map((v) => ({
      data: Uint8Array.from({ length: width * height * 4 }, (_, i) => (i % 4 === 3 ? 255 : v)),
      durationMs: 110,
    }))
    for await (const part of apng.encodePngAnimation(frames, { width, height, frameCount: 3 }))
      await sink.write(part)
    const gradient = drawing.linearGradient({ x: 0, y: 0 }, { x: 10, y: 0 }, [
      { offset: 0, color: 'red' },
      { offset: 1, color: 'blue' },
    ])
    const edge = drawing.linearGradient({ x: 0.2, y: 0.5 }, { x: 3.2, y: 0.5 }, [
      { offset: 0.1, color: 'red' },
      { offset: 0.1, color: 'blue' },
    ])
    const strip = new Uint8Array(8).fill(255)
    edge.paint(strip, -1, 0)
    const animation = await lib.open(sink.toUint8Array(), {
      animated: true,
      frameRange: { start: 1 },
      delayMs: [120, 130],
    })
    const output = await animation
      .resize({ width: 10, kernel: 'cubic' })
      .filter(edits.invert())
      .composite(drawing.path('M0 0H10V4H0Z', gradient))
      .png()
      .toUint8Array()
    const selected = await lib.open(output, { frame: 1 })
    const pixels = await selected.toRaw({ format: 'rgba8' })
    const paint = rgba.getPixelColor(pixels, 0, 1)
    const last = rgba.getPixelColor(pixels, 0, 5)
    const square = await crops.smartCrop(selected, { position: 'entropy', width: 5, height: 5 })
    const cropSource = new Uint8Array(11 * 11 * 3).fill(128)
    cropSource.set([30, 153, 162])
    const crop = await crops.smartCrop(
      lib.fromRaw(cropSource, { width: 11, height: 11, format: 'rgb8' }),
      { position: 'entropy', width: 15, height: 22 },
    )
    const still = await square.image
      .warp(geometry.rotateFixed(90))
      .filter(edits.tint('navy'))
      .png()
      .toUint8Array()
    const tagged = new library.Uint8ArraySink()
    await tags.writePhotoMetadata(still, tagged, { xmp: '<xmp/>' })
    const icon = svg.rasterizeSvg(
      '<svg width="8" height="8"><path d="M1 1H7V7H1V1Z" fill="none" stroke="red" stroke-width="2"/></svg>',
    )
    rgba.floodFill(icon, 3, 3, 0x00ff00ff)
    const faint = await lib
      .create({ width: 8, height: 8 })
      .composite(drawing.ellipse({ x: 0, y: 0, width: 8, height: 8 }, '#ff000001'))
      .toRaw()
    const alpha = await selected.removeAlpha().rotate(45).extractChannel('alpha').toRaw()
    return {
      paint,
      crop: crop.region,
      strip: [...strip],
      last,
      frames: (await (await lib.open(output)).metadata()).frames,
      center: rgba.getPixelColor(icon, 3, 3),
      corner: rgba.getPixelColor(icon, 0, 0),
      fill: rgba.getPixelColor(faint, 3, 3),
      rotatedCorner: alpha.data[0],
      xmp: await tags.readXmp(tagged.toUint8Array()),
      decoded: placeholder.decodeBlurHash('LEHV6nWB2yk8pyo0adR*.7kCMdnj', 8, 8).data[0],
    }
  })
  expect(report).toEqual({
    paint: 0xf2000dff,
    crop: { x: 1, y: 0, width: 8, height: 11 },
    strip: [255, 0, 0, 255, 0, 0, 255, 255],
    last: 0xe0e0e0ff,
    frames: 2,
    center: 0x00ff00ff,
    corner: 0xff0000ff,
    fill: 0xff000001,
    rotatedCorner: 0,
    xmp: '<xmp/>',
    decoded: 135,
  })
})

test('opts into 8-bit edits on a 16-bit PNG without changing the original', async ({ page }) => {
  for (const [entry, globalName] of [
    ['browser', 'library'],
    ['codec-entries/png', 'png'],
  ] as const) {
    const built = await build({
      bundle: true,
      write: false,
      platform: 'browser',
      entryPoints: [`src/${entry}.ts`],
      globalName,
      format: 'iife',
    })
    await page.addScriptTag({ content: built.outputFiles[0]?.text ?? '' })
  }
  const result = await page.evaluate(async () => {
    const images = library.createImageLibrary([png.pngCodec])
    const source = images.fromRaw(Uint16Array.of(65535, 32896, 257, 16448), {
      width: 1,
      height: 1,
      format: 'rgba16',
    })
    const photo = await images.open(await source.png().toUint8Array())
    const [edited, original] = await Promise.all([
      photo.to8Bit().ensureAlpha().extractChannel('alpha').toRaw(),
      photo.toRaw(),
    ])
    return [edited.format, ...edited.data, original.format, ...original.data]
  })
  expect(result).toEqual(['gray8', 64, 'rgba16', 65535, 32896, 257, 16448])
})

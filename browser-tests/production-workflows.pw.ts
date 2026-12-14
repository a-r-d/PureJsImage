import { expect, test } from '@playwright/test'
import { build } from 'esbuild'

declare const library: typeof import('../src/browser.ts')
declare const draw: typeof import('../src/drawing.ts')
declare const colors: typeof import('../src/rgba.ts')
declare const io: typeof import('../src/streams.ts')
declare const tags: typeof import('../src/jpeg-metadata.ts')
declare const jpegEntry: typeof import('../src/codec-entries/jpeg.ts')
declare const fonts: typeof import('../src/text/index.ts')
test('renders layers, bitmap text and shadows and round trips an annotated JPEG through Web Streams', async ({
  page,
}) => {
  for (const [entry, globalName] of [
    ['browser', 'library'],
    ['drawing', 'draw'],
    ['rgba', 'colors'],
    ['streams', 'io'],
    ['jpeg-metadata', 'tags'],
    ['codec-entries/jpeg', 'jpegEntry'],
    ['text/index', 'fonts'],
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
    const images = library.createImageLibrary([jpegEntry.jpegCodec])
    const canvas = images.create({ width: 16, height: 8 })
    const page = await images
      .fromRaw(Uint8Array.of(255), { width: 1, height: 1, format: 'gray8' })
      .toRaw()
    const font = fonts.loadBitmapFont(
      'info size=1\ncommon lineHeight=1 base=1 pages=1\nchar id=65 x=0 y=0 width=1 height=1 xoffset=0 yoffset=0 xadvance=1 page=0',
      [page],
    )
    const layers = colors.layers([
      { input: draw.rectangle({ x: 0, y: 0, width: 9, height: 5 }, 'red') },
      { input: draw.ellipse({ x: 9, y: 0, width: 5, height: 6 }, 'white') },
    ])
    const image = canvas
      .composite(layers)
      .composite(draw.dropShadow())
      .text('AA', {
        font,
        size: 2,
        letterSpacing: 1,
        color: '#00ff00',
        left: 0,
        top: 0,
        stroke: { color: '#ffffff', width: 1 },
      })
    const pixels = await image.toRaw()
    const chunks: Uint8Array<ArrayBuffer>[] = []
    const sink = io.webSink(
      new WritableStream<Uint8Array>({
        write(chunk) {
          chunks.push(Uint8Array.from(chunk))
        },
      }),
    )
    const info = await image
      .resize({ width: 64, height: 32, withoutEnlargement: 'clamp' })
      .jpeg()
      .toSink(tags.jpegMetadataSink(sink, { exif: { orientation: 6 }, dpi: 72 }), {
        resolveWithObject: true,
      })
    const source = await io.responseSource(new Response(new Blob(chunks)))
    const reopened = await images.open(source)
    const upright = await reopened.autoOrient().metadata()
    return {
      pixel: [...pixels.data.slice(0, 4)],
      width: info.width,
      height: info.height,
      rotated: upright.width,
      orientation: (await reopened.metadata()).orientation,
    }
  })
  expect(result).toEqual({
    pixel: [0, 255, 0, 255],
    width: 16,
    height: 8,
    rotated: 8,
    orientation: 6,
  })
})

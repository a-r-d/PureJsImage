import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import type { RasterBlock } from 'purejsimage/scientific'
import { selectDirectory } from './directory-input.ts'

type AstronomyConsumer = Pick<typeof import('purejsimage/browser'), 'Uint8ArraySink'> &
  Pick<typeof import('purejsimage/streams'), 'webSink'> &
  Pick<
    typeof import('purejsimage/scientific'),
    | 'ScientificReaderRegistry'
    | 'rasterSampleBytes'
    | 'readRasterSample'
    | 'renderScientificPlane'
    | 'renderSpectralComposite'
  > &
  Pick<typeof import('purejsimage/scientific/browser'), 'createScientificFileContext'> &
  Pick<typeof import('purejsimage/scientific/readers/fits'), 'fitsReader' | 'openFits'> &
  Pick<
    typeof import('purejsimage/scientific/writers/fits'),
    'encodeFits' | 'writeFits' | 'writeFitsGzip'
  > &
  Pick<typeof import('purejsimage/scientific/readers/asdf'), 'asdfReader'> &
  Pick<typeof import('purejsimage/scientific/readers/xisf'), 'xisfReader'> &
  Pick<typeof import('purejsimage/scientific/readers/astro-zarr'), 'createAstroZarrReader'>

test('reads astronomy files and a Zarr directory and writes FITS through public browser imports', async ({
  page,
}) => {
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
        export { Uint8ArraySink } from 'purejsimage/browser'
        export { webSink } from 'purejsimage/streams'
        export { ScientificReaderRegistry, rasterSampleBytes, readRasterSample, renderScientificPlane, renderSpectralComposite } from 'purejsimage/scientific'
        export { createScientificFileContext } from 'purejsimage/scientific/browser'
        export { fitsReader, openFits } from 'purejsimage/scientific/readers/fits'
        export { encodeFits, writeFits, writeFitsGzip } from 'purejsimage/scientific/writers/fits'
        export { asdfReader } from 'purejsimage/scientific/readers/asdf'
        export { xisfReader } from 'purejsimage/scientific/readers/xisf'
        export { createAstroZarrReader } from 'purejsimage/scientific/readers/astro-zarr'
      `,
    },
    tsconfigRaw: {}, // Resolve the built package without source aliases.
    platform: 'browser',
    format: 'esm',
    bundle: true,
    write: false,
  })
  const body = bundle.outputFiles[0]?.text
  if (!body) throw new Error('Missing astronomy consumer bundle')
  await page.route('/astronomy.js', (route) =>
    route.fulfill({ contentType: 'text/javascript', body }),
  )
  await page.route('/astronomy.html', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><input type="file" multiple><input type="file" webkitdirectory multiple>',
    }),
  )
  await page.goto('/astronomy.html')
  await page
    .locator('input:not([webkitdirectory])')
    .setInputFiles([
      'tests/fixtures/astro-tiles/astropy.fits.fz',
      'tests/fixtures/astro-tiles/astropy.fits.fz.gz',
      'tests/fixtures/astro-tiles/astropy-quantized.fits.fz',
      'tests/fixtures/fits/tables.fits',
      'tests/fixtures/asdf/observations.asdf',
      'tests/fixtures/xisf/uint16-rgb-zlib.xisf',
      'tests/fixtures/xisf/uint32-rgb-lz4hc.xisf',
      'tests/fixtures/xisf/float32-rgb-lz4.xisf',
      'tests/fixtures/xisf/float64-rgb-zstd.xisf',
    ])
  await selectDirectory(
    page.locator('input[webkitdirectory]'),
    'tests/fixtures/astro-zarr/equatorial.zarr',
  )

  const result = await page.evaluate(async (url) => {
    const app: AstronomyConsumer = await import(url)
    const files = Array.from(document.querySelectorAll('input')).flatMap((input) =>
      Array.from(input.files ?? []),
    )
    const file = (name: string): File => {
      const selected = files.find((entry) => (entry.webkitRelativePath || entry.name) === name)
      if (!selected) throw new Error(`Missing selected file ${name}`)
      return selected
    }
    const registry = new app.ScientificReaderRegistry([
      app.fitsReader,
      app.asdfReader,
      app.xisfReader,
      app.createAstroZarrReader({ arrayPath: 'flux' }),
    ])
    const open = (name: string) => registry.open(app.createScientificFileContext(file(name)))
    // Each selection is a packed block or a single row spanning several FITS tiles.
    const samples = async (blocks: AsyncIterable<RasterBlock>) => {
      const values: number[] = []
      for await (const block of blocks) {
        try {
          const { data, format } = block
          const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
          const size = app.rasterSampleBytes(format.sampleType)
          for (let i = 0; i < data.length; i += size) {
            values.push(app.readRasterSample(data, view, i, format.sampleType))
          }
        } finally {
          block.release?.()
        }
      }
      return values
    }

    const tiles = await app.openFits(file('astropy.fits.fz'))
    const rice = await tiles.openImage(1)
    const dataset = await (await open('astropy.fits.fz')).openDataset('hdu-1')
    const preview = await app.renderScientificPlane(dataset, {
      plane: { displayAxes: ['x', 'y'], fixedIndices: [{ axisId: 'axis-3', index: 1 }] },
      range: { mode: 'dataset' },
    })
    const rows: number[] = []
    for await (const row of preview.pixels) rows.push(...row.data)
    const double = await tiles.openImage(4)
    const zipped = await (await open('astropy.fits.fz.gz')).openDataset('hdu-5')
    const quantized = await (await app.openFits(file('astropy-quantized.fits.fz'))).openImage(3)
    const tables = await app.openFits(file('tables.fits'))
    const ascii = await tables.openTable(1)
    const binary = await tables.openTable(2)
    const image = { dimensions: [2, 2], values: Uint16Array.of(0, 32767, 32768, 65535) }
    const sparse = await app.encodeFits({
      dimensions: [2, 2, 1],
      header: { CTYPE3: 'FREQ', CRPIX3: 1, CRVAL3: 500, CDELT3: 1 },
      values: Float32Array.of(NaN, 2, NaN, 8),
    })
    const sparseDocument = await registry.open(
      app.createScientificFileContext(new File([sparse], 'sparse.fits')),
    )
    const source = await sparseDocument.openDataset('hdu-0')
    let active = 0
    const composite = await app.renderSpectralComposite(
      {
        descriptor: source.descriptor,
        async *readPlane(request) {
          active++
          try {
            yield* source.readPlane(request)
          } finally {
            active--
          }
        },
      },
      {
        red: 500,
        green: 500,
        blue: 500,
        spectralAxis: 'axis-3',
        plane: { displayAxes: ['x', 'y'], fixedIndices: [] },
        range: { mode: 'percentile', maxSamples: 2 },
      },
    )
    for await (const row of composite.pixels) {
      row.release?.()
      break
    }
    await sparseDocument.close?.()
    const encoded = await app.encodeFits(image)
    let scaledInt64Error: unknown
    try {
      await app.encodeFits({ dimensions: [1], values: BigInt64Array.of(1n), bscale: 0.5 })
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error)) throw error
      scaledInt64Error = error.code
    }
    const sink = new app.Uint8ArraySink()
    await app.writeFits(image, sink)
    for (const write of [app.writeFits, app.writeFitsGzip]) {
      const controller = new AbortController()
      const blocked = Promise.withResolvers<void>()
      const stream = new WritableStream<Uint8Array>({
        write() {
          queueMicrotask(() => controller.abort())
          return blocked.promise
        },
      })
      try {
        await write({ ...image, signal: controller.signal }, app.webSink(stream))
        throw new Error('Cancelled FITS write succeeded')
      } catch (error) {
        if (!(error instanceof Error) || error.name !== 'AbortError') throw error
        if (stream.locked) throw new Error('Cancelled FITS write retained the stream lock')
      } finally {
        blocked.resolve()
      }
    }
    const streamed = sink.toUint8Array()
    const reopened = await (await app.openFits(streamed)).openImage(0)
    const compressed = new Blob([encoded]).stream().pipeThrough(new CompressionStream('gzip'))
    const zippedOutput = await (
      await app.openFits(await new Response(compressed).arrayBuffer())
    ).openImage(0)

    const asdf = await open('observations.asdf')
    const cube = await asdf.openDataset('science/cube')
    const xisf = async (name: string) => {
      const rgb = await (await open(name)).openDataset('image-0')
      return samples(
        rgb.readPlane({
          displayAxes: ['x', 'y'],
          fixedIndices: [],
          x: 3,
          y: 2,
          width: 2,
          height: 2,
        }),
      )
    }
    const group = await registry.open(
      app.createScientificFileContext(file('equatorial.zarr/zarr.json'), {
        companions: files.filter((entry) =>
          entry.webkitRelativePath.startsWith('equatorial.zarr/'),
        ),
        readerId: 'purejsimage/astro-zarr',
      }),
    )
    try {
      const flux = await group.openDataset('flux')
      return {
        active,
        sparseRange: composite.ranges[0],
        rows,
        rice: await samples(rice.readPlane({ z: 1, t: 0, x: 2, y: 1, width: 4, height: 1 })),
        gzip2: await samples(double.readPlane({ z: 0, t: 0, y: 1, height: 1 })),
        zippedGzip1: await samples(
          zipped.readPlane({
            displayAxes: ['x', 'y'],
            fixedIndices: [],
            y: 1,
            height: 1,
          }),
        ),
        dither: await samples(quantized.readPlane({ z: 0, t: 0, width: 4, height: 1 })),
        ascii: await ascii.readRows({ start: 1, count: 1, columns: ['Epoch', 'Flux'] }),
        binary: await binary.readRows({ count: 1, columns: ['Name', 'Pixels', 'Waves'] }),
        sameBytes: encoded.length === streamed.length && encoded.every((b, i) => b === streamed[i]),
        scaledInt64Error,
        written: await samples(reopened.readPlane({ z: 0, t: 0 })),
        zippedWritten: await samples(zippedOutput.readPlane({ z: 0, t: 0 })),
        cube: await samples(
          cube.readPlane({
            displayAxes: ['x', 'y'],
            fixedIndices: [{ axisId: 'axis0', index: 1 }],
            x: 1,
            y: 1,
            width: 2,
            height: 2,
          }),
        ),
        zlib: await xisf('uint16-rgb-zlib.xisf'),
        lz4hc: await xisf('uint32-rgb-lz4hc.xisf'),
        lz4: await xisf('float32-rgb-lz4.xisf'),
        zstd: await xisf('float64-rgb-zstd.xisf'),
        wavelengths: flux.descriptor.axes.find((axis) => axis.id === 'wavelength')?.coordinates,
        flux: await samples(
          flux.readPlane({
            displayAxes: ['ra', 'dec'],
            fixedIndices: [{ axisId: 'wavelength', index: 1 }],
            x: 0,
            y: 1,
            width: 2,
            height: 2,
          }),
        ),
      }
    } finally {
      await group.close?.()
    }
  }, '/astronomy.js')

  expect(result.active).toBe(0)
  expect(result.sparseRange).toEqual({ min: 2, max: 8 })
  expect(result.rows).toEqual(
    Array.from({ length: 35 * 3 }, (_, i) => Math.round((Math.floor(i / 3) * 255) / 34)),
  )
  expect(result.rice).toEqual([32, 43, 54, 65])
  expect(result.gzip2).toEqual([1.0000000000000002, 0.25, 3.125, -10, Math.PI])
  expect(result.zippedGzip1).toEqual([1, 0.25, 3.125, -10, Math.fround(Math.PI)])
  expect(result.dither).toEqual([0, 4.4795637130737305, 8.63502025604248, 11.918919563293457])
  expect(result.ascii).toEqual([[51544.5, 101.25]])
  expect(result.binary).toEqual([['Vega', [255, 3, 1], [-5]]])
  expect(result.sameBytes).toBe(true)
  expect(result.scaledInt64Error).toBe('UNSUPPORTED_OPERATION')
  expect(result.written).toEqual([0, 32767, 32768, 65535])
  expect(result.zippedWritten).toEqual(result.written)
  expect(result.cube).toEqual([1.25, 1.5, 2.25, 2.5])
  const integers = [67, 68, 99, 100, 1067, 1068, 1099, 1100, 2067, 2068, 2099, 2100]
  const floats = [
    -7.90625, -7.875, -6.90625, -6.875, 23.34375, 23.375, 24.34375, 24.375, 54.59375, 54.625,
    55.59375, 55.625,
  ]
  expect(result.zlib).toEqual(integers)
  expect(result.lz4hc).toEqual(integers)
  expect(result.lz4).toEqual(floats)
  expect(result.zstd).toEqual(floats)
  expect(result.wavelengths).toEqual({ type: 'lookup', values: [500, 550] })
  expect(result.flux).toEqual([11, 12, 15, 16])
})

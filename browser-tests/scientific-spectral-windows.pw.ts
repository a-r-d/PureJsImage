import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { wdfMap } from '../benchmark/scientific/wdf-map.ts'
import { uncalibratedBcf } from '../tests/helpers/bcf.ts'

type Consumer = Pick<
  typeof import('purejsimage/scientific'),
  | 'ScientificReaderRegistry'
  | 'prepareSpectralWindows'
  | 'reduceSpectralRange'
  | 'imageSourceIdentity'
> &
  Pick<typeof import('purejsimage/scientific/readers/wdf'), 'wdfReader'> &
  Pick<typeof import('purejsimage/scientific/readers/bcf'), 'bcfReader'> &
  Pick<typeof import('purejsimage/scientific/readers/envi'), 'enviReader'>

test.beforeEach(async ({ page }) => {
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
      export { ScientificReaderRegistry, prepareSpectralWindows, reduceSpectralRange, imageSourceIdentity } from 'purejsimage/scientific'
      export { wdfReader } from 'purejsimage/scientific/readers/wdf'
      export { bcfReader } from 'purejsimage/scientific/readers/bcf'
      export { enviReader } from 'purejsimage/scientific/readers/envi'
      export { eigerReader } from 'purejsimage/scientific/readers/eiger'
      export { hspyReader } from 'purejsimage/scientific/readers/hspy'
      export { delmicReader } from 'purejsimage/scientific/readers/delmic'
      export { createEvidenceSession } from 'purejsimage/evidence'
      export { openMeasurement } from 'purejsimage/analysis/measurements'
      export { BlobSource } from 'purejsimage/browser'
    `,
    },
    tsconfigRaw: {},
    platform: 'browser',
    format: 'esm',
    bundle: true,
    write: false,
  })
  const body = bundle.outputFiles[0]?.text
  if (!body) throw new Error('Missing spectral consumer')
  await page.route('/windows.js', (route) =>
    route.fulfill({ contentType: 'text/javascript', body }),
  )
  await page.route('/windows.html', (route) =>
    route.fulfill({ contentType: 'text/html', body: '' }),
  )
  await page.goto('/windows.html')
})

test('reads raw BCF counts in a browser and declines a keV request', async ({ page }) => {
  const data = uncalibratedBcf(await readFile('tests/fixtures/scientific-containers/bcf-map.bcf'))
  await page.route('/map.bcf', (route) => route.fulfill({ body: Buffer.from(data) }))
  const result = await page.evaluate(async (url) => {
    const { bcfReader, ScientificReaderRegistry, prepareSpectralWindows }: Consumer = await import(
      url
    )
    const bytes = new Uint8Array(await (await fetch('/map.bcf')).arrayBuffer())
    const doc = await new ScientificReaderRegistry([bcfReader]).open({
      primary: {
        id: 'map',
        source: {
          size: bytes.length,
          async read(offset, length) {
            return bytes.subarray(offset, offset + length)
          },
        },
      },
      readerId: bcfReader.descriptor.id,
    })
    try {
      const map = await doc.openDataset('map/0')
      const counts: number[] = []
      for await (const block of map.readPlane({
        displayAxes: ['x', 'y'],
        fixedIndices: [{ axisId: 'energy', index: 0 }],
      })) {
        const view = new DataView(block.data.buffer, block.data.byteOffset)
        for (let i = 0; i < block.width * block.height; i++) counts.push(view.getUint32(4 * i))
        block.release?.()
      }
      try {
        prepareSpectralWindows(map, {
          spectralAxis: 'energy',
          unit: 'keV',
          selection: { displayAxes: ['x', 'y'], fixedIndices: [] },
          windows: [{ name: 'band', from: 0.25, to: 0.5, reduction: 'sum' }],
        })
      } catch (error) {
        return { counts, message: String(error) }
      }
      throw new Error('Expected a missing calibration error')
    } finally {
      await doc.close?.()
    }
  }, '/windows.js')
  expect(result.counts).toEqual([7, 8, 9, 1, 2, 3])
  expect(result.message).toMatch(/energy lacks numeric spectral calibration.*raw indices/)
})

test('reuses a Delmic chunk until the browser source identity changes', async ({ page }) => {
  type Hdf5Consumer = Consumer &
    Pick<typeof import('purejsimage/scientific/readers/delmic'), 'delmicReader'> &
    Pick<typeof import('purejsimage/evidence'), 'createEvidenceSession'>
  const body = await readFile('tests/fixtures/scientific-containers/odemis.h5')
  await page.route('/input.h5', (route) =>
    route.fulfill({ body, contentType: 'application/x-hdf5' }),
  )
  const result = await page.evaluate(async (url) => {
    const {
      delmicReader,
      ScientificReaderRegistry,
      prepareSpectralWindows,
      createEvidenceSession,
      imageSourceIdentity,
    }: Hdf5Consumer = await import(url)
    const input = await (await fetch('/input.h5')).blob()
    const session = createEvidenceSession()
    let revision = 1
    let rejected = false
    const doc = await new ScientificReaderRegistry([delmicReader]).open({
      primary: {
        id: 'recording',
        source: {
          size: input.size,
          [imageSourceIdentity]: () => ({
            kind: 'local-file',
            strength: 'weak',
            stability: 'metadata',
            size: input.size,
            nameOrPath: 'virtual.h5',
            lastModified: revision,
          }),
          async read(offset, length) {
            return new Uint8Array(await input.slice(offset, offset + length).arrayBuffer())
          },
        },
      },
      readerId: delmicReader.descriptor.id,
      hdf5ChunkCacheBytes: 192,
      evidence: session.context,
    })
    const sums: number[] = []
    try {
      const dataset = await doc.openDataset('/Acquisition1')
      for (const time of [0, 2]) {
        const job = prepareSpectralWindows(dataset, {
          spectralAxis: 'wavelength',
          unit: 'm',
          selection: { displayAxes: ['x', 'y'], fixedIndices: [{ axisId: 'time', index: time }] },
          windows: [{ name: 'band', from: 5e-7, to: 7.5e-7, reduction: 'sum' }],
        })
        for await (const tile of job.read()) {
          try {
            sums.push(...tile.data)
          } finally {
            tile.release()
          }
        }
        if (time === 2) {
          revision++
          try {
            for await (const tile of job.read()) tile.release()
          } catch (error) {
            if (!(error instanceof Error) || !/identity changed/.test(error.message)) throw error
            rejected = true
          }
        }
      }
    } finally {
      await doc.close?.()
    }
    const report = session.finalize()
    return {
      sums,
      rejected,
      inflations: report.operations.find((e) => e.operationId === 'hdf5-inflate')?.count,
      hits: report.physicalTransfers.cacheHits,
      retained: report.managedMemory.retainedCacheBytes,
    }
  }, '/windows.js')
  expect(result).toEqual({
    sums: [72, 75, 78, 81, 96, 99, 102, 105],
    rejected: true,
    inflations: 1,
    hits: 5,
    retained: 0,
  })
})

const hspy = process.env.PUREJSIMAGE_HSPY_CONTROL
if (hspy) {
  test('fits one HSpy spatial chunk under a 24-byte plane limit in either orientation', async ({
    page,
  }) => {
    type HspyConsumer = Consumer &
      Pick<typeof import('purejsimage/scientific/readers/hspy'), 'hspyReader'> &
      Pick<typeof import('purejsimage/evidence'), 'createEvidenceSession'>
    const body = await readFile(hspy)
    await page.route('/signal.hspy', (route) =>
      route.fulfill({ body, contentType: 'application/x-hdf5' }),
    )
    for (const transpose of [false, true]) {
      const result = await page.evaluate(async (swap) => {
        const url = '/windows.js'
        const {
          ScientificReaderRegistry,
          hspyReader,
          createEvidenceSession,
          prepareSpectralWindows,
        }: HspyConsumer = await import(url)
        const input = await (await fetch('/signal.hspy')).blob()
        const session = createEvidenceSession()
        const doc = await new ScientificReaderRegistry([hspyReader]).open({
          primary: {
            id: 'signal',
            source: {
              size: input.size,
              async read(offset, length) {
                return new Uint8Array(await input.slice(offset, offset + length).arrayBuffer())
              },
            },
          },
          readerId: hspyReader.descriptor.id,
          hdf5ChunkCacheBytes: 192,
          evidence: session.context,
        })
        const sums = new Array<number>(35)
        try {
          const job = prepareSpectralWindows(await doc.openDataset('compressed'), {
            spectralAxis: 'axis2',
            unit: 'eV',
            selection: {
              displayAxes: swap ? ['axis0', 'axis1'] : ['axis1', 'axis0'],
              fixedIndices: [],
            },
            windows: [{ name: 'sum', from: 10, to: 12.5, reduction: 'sum' }],
            limits: { maxReadBytes: 24 },
          })
          for await (const tile of job.read()) {
            try {
              for (let row = 0; row < tile.height; row++) {
                for (let col = 0; col < tile.width; col++) {
                  const x = swap ? tile.y + row : tile.x + col
                  const y = swap ? tile.x + col : tile.y + row
                  const p = row * tile.width + col
                  if (!tile.valid[p] || sums[y * 7 + x] !== undefined)
                    throw new Error('Invalid or repeated HSpy pixel')
                  sums[y * 7 + x] = tile.data[p] ?? NaN
                }
              }
            } finally {
              tile.release()
            }
          }
        } finally {
          await doc.close?.()
        }
        const report = session.finalize()
        return {
          sums,
          inflations: report.operations.find((e) => e.operationId === 'hdf5-inflate')?.count,
          peak: report.managedMemory.peakLiveBytes,
          retained: report.managedMemory.retainedCacheBytes,
        }
      }, transpose)
      // Independent h5py sums over the eleven channels, including -23 storage fill.
      expect(result).toEqual({
        sums: [
          308, 803, 1298, 1793, 2288, 2783, 3278, 1463, 1958, 2453, 2948, 3443, 3938, 4433, 2618,
          3113, 3608, 4103, 4598, 5093, 5588, 3773, 4268, 4763, 5258, 3633, 3962, 4291, 4928, 5423,
          5918, 6413, 4366, 4695, 5024,
        ],
        inflations: 11,
        peak: 192,
        retained: 0,
      })
    }
  })
}

test('keeps EIGER frame caches separate within one browser document budget', async ({ page }) => {
  type DetectorConsumer = Consumer &
    Pick<typeof import('purejsimage/scientific/readers/eiger'), 'eigerReader'> &
    Pick<typeof import('purejsimage/evidence'), 'createEvidenceSession'>
  for (const name of ['eiger_master.h5', 'eiger_data_000001.h5', 'eiger_data_000002.h5']) {
    const body = await readFile(`tests/fixtures/scientific-containers/${name}`)
    await page.route(`/${name}`, (route) =>
      route.fulfill({ body, contentType: 'application/x-hdf5' }),
    )
  }
  const result = await page.evaluate(async (url) => {
    const { eigerReader, ScientificReaderRegistry, createEvidenceSession }: DetectorConsumer =
      await import(url)
    const file = async (name: string) => {
      const data = new Uint8Array(await (await fetch(`/${name}`)).arrayBuffer())
      return {
        id: name,
        name,
        source: {
          size: data.length,
          async read(offset: number, length: number) {
            return data.subarray(offset, offset + length)
          },
        },
      }
    }
    const evidence = createEvidenceSession()
    const doc = await new ScientificReaderRegistry([eigerReader]).open({
      primary: await file('eiger_master.h5'),
      readerId: eigerReader.descriptor.id,
      companions: {
        async resolve(ref) {
          return ref.kind === 'relative-name' ? file(ref.name) : undefined
        },
      },
      hdf5ChunkCacheBytes: 80,
      evidence: evidence.context,
    })
    const counts: number[] = []
    try {
      const dataset = await doc.openDataset('frames')
      for (const index of [0, 2, 0, 2]) {
        for await (const block of dataset.readPlane({
          displayAxes: ['x', 'y'],
          fixedIndices: [{ axisId: 'frame', index }],
          x: 1,
          y: 1,
          width: 1,
          height: 1,
        })) {
          counts.push(new DataView(block.data.buffer, block.data.byteOffset).getUint16(0))
          block.release?.()
        }
      }
    } finally {
      await doc.close?.()
    }
    const report = evidence.finalize()
    return {
      counts,
      decodes: report.operations.find((e) => e.operationId === 'hdf5-lz4')?.count,
      hits: report.physicalTransfers.cacheHits,
      peak: report.managedMemory.peakLiveBytes,
      retained: report.managedMemory.retainedCacheBytes,
    }
  }, '/windows.js')
  expect(result).toEqual({ counts: [11, 211, 11, 211], decodes: 2, hits: 2, peak: 80, retained: 0 })
})

test('buffers neighboring rows of a single-band ENVI Blob', async ({ page }) => {
  const result = await page.evaluate(async (url) => {
    const { enviReader }: Consumer = await import(url)
    const header = new TextEncoder().encode(
      'ENVI\nsamples = 4\nlines = 3\nbands = 1\nheader offset = 0\nfile type = ENVI Standard\ndata type = 1\ninterleave = bsq\nbyte order = 0\n',
    )
    const blob = new Blob([Uint8Array.from({ length: 12 }, (_, i) => i)])
    const reads: number[] = []
    const doc = await enviReader.open({
      primary: {
        id: 'header',
        name: 'scene.hdr',
        source: {
          size: header.length,
          async read(offset, length) {
            return header.slice(offset, offset + length)
          },
        },
      },
      companions: {
        async resolve() {
          return {
            id: 'data',
            source: {
              size: blob.size,
              async read(offset, length) {
                reads.push(length)
                return new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer())
              },
            },
          }
        },
      },
    })
    try {
      const dataset = await doc.openDataset('raster')
      const pixels: number[] = []
      for await (const tile of dataset.readPlane({
        displayAxes: ['x', 'y'],
        fixedIndices: [{ axisId: 'channel', index: 0 }],
        x: 1,
        y: 1,
        width: 2,
        height: 2,
      })) {
        try {
          pixels.push(...tile.data)
        } finally {
          tile.release?.()
        }
      }
      return { reads, pixels }
    } finally {
      await doc.close?.()
    }
  }, '/windows.js')
  expect(result).toEqual({ reads: [12], pixels: [5, 6, 9, 10] })
})

test('reopens a WDF job with its recorded limits and reads only selected intervals', async ({
  page,
}) => {
  const { bytes } = wdfMap(6, 5, 12, 'y')
  await page.route('/map.wdf', (route) => route.fulfill({ body: Buffer.from(bytes) }))
  const result = await page.evaluate(async (url) => {
    const {
      openMeasurement,
      BlobSource,
    }: Pick<typeof import('purejsimage/analysis/measurements'), 'openMeasurement'> &
      Pick<typeof import('purejsimage/browser'), 'BlobSource'> = await import(url)
    const source = new BlobSource(await (await fetch('/map.wdf')).blob())
    const session = await openMeasurement(
      { kind: 'wdf', source },
      { limits: { maxExecutionBytes: 120, maxExecutionReads: 18 } },
    )
    try {
      const job = await session.plan({
        schemaVersion: 1,
        operation: 'peak-ratio',
        datasetId: 'image',
        spectralAxis: 'shift',
        unit: 'cm⁻¹',
        roi: { x: 2, y: 1, width: 3, height: 2 },
        peakA: { from: 500, to: 501 },
        backgroundA: { from: 502, to: 502 },
        peakB: { from: 504, to: 504 },
        backgroundB: { from: 507, to: 507 },
      })
      const replay = await openMeasurement({ kind: 'wdf', source }, { limits: job.limits })
      try {
        const controller = new AbortController()
        const pending = replay.run(job, { signal: controller.signal })
        controller.abort()
        const cancelled = await pending.then(
          () => false,
          (error: unknown) => error === controller.signal.reason,
        )
        const { observed, values, mask } = await replay.run(job, { embedSubset: true })
        return {
          cancelled,
          costs: job.withSubset,
          execution: observed.execution,
          live: observed.kernel.liveLeases,
          ratios: Array.from(values.slice(-6)),
          valid: Array.from(mask.slice(-6)),
        }
      } finally {
        await replay.close()
      }
    } finally {
      await session.close()
    }
  }, '/windows.js')
  expect(result).toMatchObject({
    cancelled: true,
    costs: { estimatedExecutionBytes: 120, estimatedExecutionReads: 18 },
    execution: { bytes: 120, reads: 18, largestRead: 12 },
    live: 0,
    ratios: [1, 1, 1, 1, 1, 1],
    valid: [1, 1, 1, 1, 1, 1],
  })
})

test('measures native WDF and ENVI spectra with bounded reads from browser Blobs', async ({
  page,
}) => {
  const { bytes, dataOffset, shiftOffset } = wdfMap(4, 3, 8, 'y')
  new DataView(bytes.buffer).setFloat32(shiftOffset + 7 * 4, 500.25, true)
  new DataView(bytes.buffer).setFloat32(dataOffset, -0, true)
  const result = await page.evaluate(
    async ({ url, map }) => {
      const {
        ScientificReaderRegistry,
        prepareSpectralWindows,
        reduceSpectralRange,
        enviReader,
        wdfReader,
      }: Consumer = await import(url)
      const registry = new ScientificReaderRegistry([wdfReader, enviReader])
      const lengths: number[] = []
      function source(blob: Blob) {
        return {
          size: blob.size,
          async read(offset: number, length: number) {
            lengths.push(length)
            return new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer())
          },
        }
      }
      function cube(order: 'bip' | 'bil' | 'bsq') {
        const header = new Blob([
          'ENVI\nsamples = 4\nlines = 3\nbands = 8\nheader offset = 3\nfile type = ENVI Standard\ndata type = 4\ninterleave = ' +
            order +
            '\nbyte order = 1\nwavelength = {500,501,502,503,504,505,506,507}\nwavelength units = nm\n',
        ])
        const values = new Uint8Array(3 + 4 * 3 * 8 * 4)
        const view = new DataView(values.buffer)
        for (let y = 0; y < 3; y++)
          for (let x = 0; x < 4; x++)
            for (let k = 0; k < 8; k++) {
              const index =
                order === 'bip'
                  ? (y * 4 + x) * 8 + k
                  : order === 'bil'
                    ? (y * 8 + k) * 4 + x
                    : (k * 3 + y) * 4 + x
              view.setFloat32(3 + 4 * index, x + 256 * y + k)
            }
        const data = source(new Blob([values]))
        return registry.open({
          primary: { id: 'header', name: 'map.hdr', source: source(header) },
          readerId: 'purejsimage/envi',
          companions: {
            async resolve() {
              return { id: 'data', source: data }
            },
          },
        })
      }
      const docs = [
        await registry.open({
          primary: { id: 'wdf', source: source(new Blob([new Uint8Array(map)])) },
          readerId: 'purejsimage/wdf',
        }),
        await cube('bip'),
        await cube('bil'),
        await cube('bsq'),
      ]
      const selection = {
        displayAxes: ['x', 'y'],
        fixedIndices: [],
        x: 1,
        y: 1,
        width: 3,
        height: 2,
      } as const
      const results = []
      for (const [i, doc] of docs.entries()) {
        try {
          const dataset = await doc.openDataset(i === 0 ? 'image' : 'raster')
          const spectralAxis = i === 0 ? 'shift' : 'channel'
          lengths.length = 0
          const request = {
            selection,
            spectralAxis,
            unit: i === 0 ? 'cm⁻¹' : 'nm',
            windows: [
              { name: 'peak', from: 501, to: 502, reduction: 'sum' },
              { name: 'mean', from: 504, to: 505, reduction: 'mean' },
            ],
            corrections: [{ name: 'net', peak: 'peak', background: 'mean' }],
            ratios: [{ name: 'ratio', numerator: 'net', denominator: 'mean' }],
            retainSamples: true,
          } as const
          let diagnostic = ''
          try {
            prepareSpectralWindows(dataset, {
              ...request,
              unit: 'https://private.invalid?signature=example',
            })
          } catch (error) {
            if (error instanceof Error) diagnostic = error.message
          }
          const measurement = prepareSpectralWindows(dataset, request)
          const planCalls = lengths.length
          const measured: number[] = []
          for await (const tile of measurement.read()) {
            try {
              if (!tile.valid.every((v) => v === 1) || tile.samples?.length !== 24)
                throw new Error('Unexpected samples')
              measured.push(...tile.data)
            } finally {
              tile.release()
            }
          }
          const requests = lengths.slice()
          lengths.length = 0
          const single = reduceSpectralRange(dataset, {
            spectralAxis,
            from: 501,
            to: 502,
            reduction: 'sum',
          })
          const sums: number[] = []
          for await (const block of single.readPlane(selection)) {
            try {
              const dv = new DataView(
                block.data.buffer,
                block.data.byteOffset,
                block.data.byteLength,
              )
              for (let y = 0; y < block.height; y++)
                for (let x = 0; x < block.width; x++)
                  sums.push(dv.getFloat64(y * block.stride + x * 8))
            } finally {
              block.release?.()
            }
          }
          const singleReads = lengths.slice()
          lengths.length = 0
          if (i >= 2) {
            const full = prepareSpectralWindows(dataset, {
              ...request,
              selection: { displayAxes: ['x', 'y'], fixedIndices: [] },
            })
            for await (const tile of full.read()) {
              try {
                if (tile.data[0] !== 3 || tile.data[11] !== 1033)
                  throw Error('Incorrect full plane')
              } finally {
                tile.release()
              }
            }
          }
          results.push({
            diagnostic,
            planCalls,
            requests,
            measured,
            sums,
            single: singleReads,
            joined: lengths.slice(),
          })
          if (i === 0) {
            const original = {
              descriptor: dataset.descriptor,
              readPlane: dataset.readPlane.bind(dataset),
            }
            const point = {
              spectralAxis,
              unit: 'cm⁻¹',
              selection: { ...selection, x: 0, y: 0, width: 1, height: 1 },
              windows: [{ name: 'one', from: 500, to: 500, reduction: 'integral' }],
            } as const
            const plans = [
              prepareSpectralWindows(dataset, point),
              prepareSpectralWindows(original, point),
            ]
            original.readPlane = () => {
              throw Error('Switched plane reader')
            }
            for (const prepared of plans) {
              let count = 0
              for await (const tile of prepared.read()) {
                try {
                  if (!Object.is(tile.data[0], -0) || tile.valid[0] !== 1)
                    throw Error('Lost the sign of a single stored sample')
                  count++
                } finally {
                  tile.release()
                }
              }
              if (count !== 1) throw Error('Expected one sample')
            }
            lengths.length = 0
            const split = reduceSpectralRange(dataset, {
              spectralAxis,
              from: 500,
              to: 500.25,
              reduction: 'sum',
            })
            for await (const block of split.readPlane(point.selection)) {
              try {
                const value = new DataView(block.data.buffer, block.data.byteOffset).getFloat64(0)
                if (value !== 7) throw Error('Incorrect disjoint sum')
              } finally {
                block.release?.()
              }
            }
            if (lengths.length !== 2 || lengths.some((n) => n !== 4))
              throw Error('Read unselected channels at a point')
          }
        } finally {
          await doc.close?.()
        }
      }
      return results
    },
    { url: '/windows.js', map: [...bytes] },
  )
  const v = [257, 258, 259, 513, 514, 515]
  const sums = v.map((p) => 2 * p + 3)
  const measured = [
    ...sums,
    ...v.map((p) => p + 4.5),
    ...v.map(() => -6),
    ...v.map((p) => -6 / (p + 4.5)),
  ]
  expect(result).toEqual([
    {
      diagnostic: 'Axis shift uses cm⁻¹. Specify windows in that unit.',
      planCalls: 0,
      requests: [52, 52, 52],
      single: [40, 40, 40],
      joined: [],
      sums,
      measured,
    },
    {
      diagnostic: 'Axis channel uses nm. Specify windows in that unit.',
      planCalls: 0,
      requests: [84, 84],
      single: [72, 72],
      joined: [],
      sums,
      measured,
    },
    ...[
      [32, 32, 32, 32, 32, 32],
      [96, 96],
    ].map((joined) => ({
      diagnostic: 'Axis channel uses nm. Specify windows in that unit.',
      planCalls: 0,
      requests: Array<number>(8).fill(12),
      single: Array<number>(4).fill(12),
      joined,
      sums,
      measured,
    })),
  ])
})

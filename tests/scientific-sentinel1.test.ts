import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { createScientificFileContext } from '../src/scientific/browser.ts'
import {
  type ScientificCompanionResolver,
  ScientificReaderRegistry,
} from '../src/scientific/reader.ts'
import { sentinel1Reader } from '../src/scientific/readers/sentinel1.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'
import { directoryFile, directoryPlane } from './helpers/scientific-directory.ts'
import {
  checkSlc,
  expectedSlc,
  slcContext,
  stripmap,
  iwPair,
  checkIwPair,
  iwStem,
} from './helpers/stripmap.ts'
import { complexTiff } from './helpers/complex-geotiff.ts'

const root = 'synthetic.SAFE/'
describe('Sentinel-1 IW annotation and stored burst samples', () => {
  const base = `tests/fixtures/iw-pair/${iwStem}`
  const xml = readFileSync(`${base}.xml`, 'utf8'),
    bytes = readFileSync(`${base}.tiff`)
  it('reads both sides of a burst boundary with independent validity bounds', async () => {
    const r = await checkIwPair(xml, bytes)
    expect(r.samples).toEqual([
      -2.5, 26.25, -1.5, 23.25, -0.5, 20.25, 3.5, 8.25, 4.5, 5.25, 5.5, 2.25,
    ])
    expect(r.layout).toMatchObject({
      linesPerBurst: 2,
      bursts: [
        { startLine: 0, firstValidSample: [-1, 1] },
        { startLine: 2, lastValidSample: [4, -1] },
      ],
    })
  })
  it.each([
    ['IW2', 'IW3'],
    ['>VV<', '>VH<'],
    ['>9876<', '>9877<'],
    ['>005<', '>006<'],
    ['burstList count="2"', 'burstList count="1"'],
    ['<linesPerBurst>2', '<linesPerBurst>1'],
    ['-1 5', '0 5'],
    ['2 -1', '6 -1'],
    ['2 -1', '5 -1'],
    ['2 -1', '2'],
    ['00.950000', '00.000000'],
  ])('rejects inconsistent %s', async (from, to) => {
    await expect(sentinel1Reader.open(iwPair(xml.replace(from, to), bytes))).rejects.toMatchObject({
      name: 'ImageError',
    })
  })
  it('requires a matching companion', async () => {
    const ctx = iwPair(xml, bytes)
    await expect(sentinel1Reader.open({ primary: ctx.primary })).rejects.toThrow('measurement')
    await expect(sentinel1Reader.open(iwPair(xml, complexTiff('float32', true)))).rejects.toThrow(
      'LZW',
    )
  })
})
const read = (file: string) => readFileSync(`tests/fixtures/scientific-containers/${root}${file}`)
const vv = 'annotation/s1a-iw-grd-vv.xml'
const vh = 'annotation/s1a-iw-grd-vh.xml'
const imageVV = 'measurement/s1a-iw-grd-vv.tiff'
const imageVH = 'measurement/s1a-iw-grd-vh.tiff'
const manifest = read('manifest.safe').toString()
const single = manifest
  .replace(/<xfdu:contentUnit [^>]*dmdID="noiseVH descVH">[\s\S]*?<\/xfdu:contentUnit>/u, '')
  .replace(/<dataObject ID="imageVH"[\s\S]*?<\/dataObject>/u, '')
  .replace(
    /<s1sarl1:transmitterReceiverPolarisation>VH<\/s1sarl1:transmitterReceiverPolarisation>/u,
    '',
  )
const source = (xml: string) => new MemorySource(Buffer.from(xml))
const primary = (xml: string) => ({
  id: 'manifest.safe',
  name: 'manifest.safe',
  source: source(xml),
})
const crop = { displayAxes: ['x', 'y'], fixedIndices: [], x: 1, y: 1, width: 2, height: 2 } as const

const store = (xml = manifest, overrides: Record<string, ImageSource | undefined> = {}) => {
  const paths: string[] = []
  const chunks = new Map<string, ImageSource | undefined>(
    [vv, vh, imageVV, imageVH].map((name) => [name, new MemorySource(read(name))]),
  )
  for (const [key, value] of Object.entries(overrides)) chunks.set(key, value)
  const companions: ScientificCompanionResolver = {
    async resolve(request) {
      if (request.kind !== 'relative-name') throw new Error('Expected a relative SAFE location')
      paths.push(request.name)
      const data = chunks.get(request.name)
      return data ? { id: request.name, name: request.name, source: data } : undefined
    },
  }
  return { context: { primary: primary(xml), companions }, paths }
}

// Simulate a full GRD TIFF with one row per strip. Populate only its tables
// and the last two samples, and fail if a read attempts to fetch a full frame.
const largeImage = () => {
  const width = 30000,
    height = 20000
  const tables = 160
  const header = Buffer.alloc(tables + height * 8)
  const size = header.length + width * height * 2
  header.write('II')
  header.writeUInt16LE(42, 2)
  header.writeUInt32LE(8, 4)
  const tags = [
    [256, 4, 1, width],
    [257, 4, 1, height],
    [258, 3, 1, 16],
    [259, 3, 1, 1],
    [262, 3, 1, 1],
    [273, 4, height, tables],
    [277, 3, 1, 1],
    [278, 4, 1, 1],
    [279, 4, height, tables + height * 4],
    [284, 3, 1, 1],
    [339, 3, 1, 1],
  ] as const
  header.writeUInt16LE(tags.length, 8)
  for (const [i, [tag, type, count, value]] of tags.entries()) {
    const start = 10 + i * 12
    header.writeUInt16LE(tag, start)
    header.writeUInt16LE(type, start + 2)
    header.writeUInt32LE(count, start + 4)
    header.writeUInt32LE(value, start + 8)
  }
  for (let y = 0; y < height; y++) {
    header.writeUInt32LE(header.length + y * width * 2, tables + 4 * y)
    header.writeUInt32LE(width * 2, tables + 4 * (height + y))
  }
  const reads: number[] = []
  const image: ImageSource = {
    size,
    async read(offset, length) {
      if (length > 2 * 1024 * 1024) throw new Error('Unexpected large read')
      reads.push(length)
      const data = Buffer.alloc(Math.min(length, size - offset))
      if (offset < header.length) header.copy(data, 0, offset, offset + length)
      if (offset + data.length === size && data.length >= 4) {
        data.writeUInt16LE(4095, data.length - 4)
        data.writeUInt16LE(65001, data.length - 2)
      }
      return data
    },
  }
  return { width, height, image, reads }
}

describe('Sentinel-1 SAFE GRD', () => {
  it('links measurement units through DMD references, sorts by declared polarization and reads raw digital numbers', async () => {
    const { context, paths } = store()
    const registry = new ScientificReaderRegistry([sentinel1Reader])
    await expect(registry.detect(context)).resolves.toMatchObject({
      reader: { id: 'purejsimage/sentinel1' },
    })
    expect(paths).toEqual([])
    const doc = await registry.open(context)
    expect(doc.datasets.map((d) => d.id)).toEqual(['VV', 'VH'])
    expect(doc.metadata).toMatchObject({
      missionId: 'S1A',
      productType: 'GRD',
      polarizations: ['VV', 'VH'],
      valueDomain: 'raw digital numbers',
      calibrationApplied: false,
    })
    expect(paths).toEqual([vh, imageVH, vv, imageVV])
    for (const [id, expected] of [
      ['VV', [6, 7, 10, 11]],
      ['VH', [106, 107, 110, 111]],
    ] as const) {
      const dataset = await doc.openDataset(id)
      expect(dataset.descriptor.metadata).toMatchObject({
        polarization: id,
        mode: 'IW',
        swath: 'IW',
        pass: 'Ascending',
        absoluteOrbitNumber: 101,
        incidenceAngleMidSwath: 32.75,
        rangePixelSpacing: 10,
        azimuthPixelSpacing: 12.5,
      })
      expect(dataset.descriptor.components).toMatchObject([{ id: 'dn', unit: 'DN' }])
      expect(dataset.descriptor.axes).toMatchObject([
        {
          id: 'x',
          length: 4,
          unit: 'm',
          coordinates: { origin: 0, step: 10 },
          calibration: { resourceId: id === 'VV' ? vv : vh },
        },
        { id: 'y', length: 3, unit: 'm', coordinates: { origin: 0, step: 12.5 } },
      ])
      const data = await directoryPlane(dataset, crop)
      expect([0, 2, 4, 6].map((i) => data.readUInt16BE(i))).toEqual(expected)
      await expect(directoryPlane(dataset, { ...crop, resolutionLevel: 1 })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      })
    }
    expect(doc.datasets[0]?.identity.resources.map((r) => r.id)).toEqual([
      vv,
      'manifest.safe',
      imageVV,
    ])
  })
  it('uses nested browser File names without opening auxiliary noise or calibration objects', async () => {
    const context = createScientificFileContext(directoryFile(`${root}manifest.safe`), {
      companions: [imageVH, imageVV, vh, vv].map((path) => directoryFile(root + path)),
    })
    const doc = await sentinel1Reader.open(context)
    const data = await directoryPlane(await doc.openDataset('VH'), crop)
    expect(data.readUInt16BE(6)).toBe(111)
  })
  it('reads the final samples of a 600 megapixel single-polarization product in bounded ranges', async () => {
    const { width, height, image, reads } = largeImage()
    const xml = read(vv)
      .toString()
      .replace('>4</numberOfSamples>', `>${width}</numberOfSamples>`)
      .replace('>3</numberOfLines>', `>${height}</numberOfLines>`)
    const { context, paths } = store(single, { [vv]: source(xml), [imageVV]: image })
    const doc = await sentinel1Reader.open(context)
    expect(paths).toEqual([vv, imageVV])
    const dataset = await doc.openDataset('VV')
    const data = await directoryPlane(dataset, { ...crop, x: width - 2, y: height - 1, height: 1 })
    expect([data.readUInt16BE(), data.readUInt16BE(2)]).toEqual([4095, 65001])
    expect(reads.reduce((a, b) => a + b, 0)).toBeLessThan(1048576)
  })
  it('rejects other missions, entity declarations and unsafe object names before resolving files', async () => {
    const mismatch = store(manifest.replace('/grd/', '/slc/'))
    await expect(sentinel1Reader.open(mismatch.context)).rejects.toThrow('product type')
    expect(mismatch.paths).toEqual([])
    for (const xml of [
      manifest.replaceAll('sentinel-1/sar', 'sentinel-2/sar'),
      manifest.replace('version="esa/safe', 'title="esa/safe'),
      manifest.replace('xfdu:XFDU', 'xfdu:XF<!-- comment -->DU'),
      `<outer>${manifest}</outer>`,
    ]) {
      const { context, paths } = store(xml)
      await expect(sentinel1Reader.probe(context)).resolves.toEqual({ confidence: 0 })
      await expect(sentinel1Reader.open(context)).rejects.toThrow()
      expect(paths).toEqual([])
    }
    for (const name of [
      '../other.xml',
      'annotation/../../other.xml',
      '/annotation/abs.xml',
      'https://example.org/x.xml',
      'annotation/a%2Fb.xml',
      'annotation\\bad.xml',
      'annotation/calibration/injected.xml',
    ]) {
      const { context, paths } = store(manifest.replace(`./${vv}`, name))
      await expect(sentinel1Reader.open(context)).rejects.toThrow()
      expect(paths).toEqual([])
    }
    await expect(
      sentinel1Reader.open(store(`<!DOCTYPE images>${manifest}`).context),
    ).rejects.toThrow('entity')
  })
  it('rejects ambiguous references, mismatched stems and duplicate or absent companions', async () => {
    for (const xml of [
      manifest.replace('dmdID="descVV"', 'dmdID="descVV descVH"'),
      manifest.replace('dmdID="descVV"', 'dmdID="descVH"'),
      manifest.replace('dmdID="descVV"', 'dmdID="missing"'),
      manifest.replace('ID="imageVH" repID', 'ID="imageVV" repID'),
      manifest.replace(vv, 'annotation/s1a-iw-grd-v.xml'),
      manifest.replace('>VH<', '>HH<'),
      manifest.replace('>VH<', '>VV<'),
    ]) {
      await expect(sentinel1Reader.open(store(xml).context)).rejects.toThrow()
    }
    for (const path of [vv, vh, imageVV, imageVH]) {
      await expect(
        sentinel1Reader.open(store(manifest, { [path]: undefined }).context),
      ).rejects.toThrow(path)
    }
    await expect(sentinel1Reader.open({ primary: primary(manifest) })).rejects.toThrow(
      'annotation and measurement',
    )
    const duplicate = {
      async resolve() {
        return { id: 'manifest.safe', source: new MemorySource(read(vh)) }
      },
    }
    await expect(
      sentinel1Reader.open({ primary: primary(manifest), companions: duplicate }),
    ).rejects.toThrow('Duplicate Sentinel-1 resource')
  })
  it('rejects mismatched annotation provenance, conflicting polarizations and cropped measurements', async () => {
    const original = read(vh).toString()
    for (const [before, after] of [
      ['>S1A<', '>S1B<'],
      ['>9876<', '>9877<'],
      ['>VH<', '>VV<'],
      ['>GRD<', '>SLC<'],
      ['00:00:00.000000', '00:00:01.000000'],
      ['>4<', '>5<'],
      ['>12.5<', '>0<'],
      ['>10<', '>0xa<'],
      ['>Ascending<', '>Descending<'],
      ['>32.75<', '>91<'],
      ['>Detected<', '>Complex<'],
      ['>12.5<', '>12.25<'],
    ] as const) {
      const { context } = store(manifest, { [vh]: source(original.replace(before, after)) })
      await expect(sentinel1Reader.open(context)).rejects.toThrow('Sentinel-1')
    }
  })
  it('rejects rotated, inverted and 8-bit TIFFs paired with a detected uint16 annotation', async () => {
    for (const [before, after, value] of [
      [284, 274, 6],
      [262, 262, 0],
      [258, 258, 8],
    ] as const) {
      const bytes = read(imageVV)
      const ifd = bytes.readUInt32LE(4)
      let entry = ifd + 2
      while (bytes.readUInt16LE(entry) !== before) entry += 12
      bytes.writeUInt16LE(after, entry)
      bytes.writeUInt16LE(value, entry + 8)
      const { context } = store(single, { [imageVV]: new MemorySource(bytes) })
      await expect(sentinel1Reader.open(context)).rejects.toThrow()
    }
  })
  it('checks XML budgets and propagates cancellation without resolving a companion', async () => {
    await expect(sentinel1Reader.open(store(' '.repeat(1048577)).context)).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
    const { context, paths } = store()
    await expect(
      sentinel1Reader.open({ ...context, signal: AbortSignal.abort(new Error('cancelled')) }),
    ).rejects.toThrow('cancelled')
    expect(paths).toEqual([])
  })
})

describe('Sentinel-1 stripmap SLC', () => {
  const product = (little = true) => stripmap(manifest, read(vv).toString(), little)
  it.each([true, false])(
    'keeps signed I/Q pairs and slant spacing (little endian %s)',
    async (little) => {
      expect(await checkSlc(product(little))).toEqual(expectedSlc)
    },
  )
  it('rejects detected and floating measurements and incompatible annotation fields', async () => {
    for (const bytes of [read(imageVV), complexTiff('float32', true)]) {
      const files = product()
      files.set('measurement/s1a-s2-slc-vv.tiff', bytes)
      await expect(sentinel1Reader.open(slcContext(files))).rejects.toThrow('complex int16')
    }
    for (const [before, after] of [
      ['>SM<', '>IW<'],
      ['>S2<', '>S3<'],
      ['Signed', 'Unsigned'],
      ['Complex', 'Detected'],
      ['Slant Range', 'Ground Range'],
      ['>SLC<', '>GRD<'],
    ] as const) {
      const files = product(),
        name = 'annotation/s1a-s2-slc-vv.xml'
      files.set(
        name,
        new TextEncoder().encode(new TextDecoder().decode(files.get(name)).replace(before, after)),
      )
      await expect(sentinel1Reader.open(slcContext(files))).rejects.toThrow('Sentinel-1')
    }
  })
})

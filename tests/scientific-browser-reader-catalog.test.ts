import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parseCapabilityManifest } from '../scripts/capability-manifest.ts'
import {
  candidateScientificBrowserReaders,
  loadCandidateScientificBrowserReaders,
  loadScientificBrowserReader,
  scientificBrowserReaderCatalog,
} from '../src/scientific/browser.ts'
import { selectScientificBrowserReaders } from '../src/scientific/browser-reader-catalog.ts'
import { ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { BufferedSource, MemorySource } from '../src/source.ts'

const manifest = parseCapabilityManifest(
  JSON.parse(readFileSync('capabilities/manifest.json', 'utf8')),
)

describe('generated browser scientific reader catalog', () => {
  it('skips only complete XML prolog entries and never joins fragments into a root', () => {
    const ids = (xml: string) =>
      candidateScientificBrowserReaders({ header: new TextEncoder().encode(xml) }).map(
        ({ id }) => id,
      )
    const prolog = '<?xml version="1.0"?>\n<!-- <SpimData/> -->\n<?style data?>'
    expect(ids(`${prolog}<xfdu:XFDU version="test">`)).toEqual(['purejsimage/sentinel1'])
    expect(ids(`${prolog}<VTKFile type="ImageData">`)).toEqual(['purejsimage/vti'])
    for (const xml of ['<VT<!-- -->KFile/>', '<VT<?data?>KFile/>', '<!-- <VTKFile/>']) {
      expect(ids(xml)).not.toContain('purejsimage/vti')
    }
  })

  it('recognizes local store metadata by leaf name and keeps byte signatures authoritative', () => {
    for (const [name, id] of [
      ['sample.n5/attributes.json', 'n5'],
      ['info', 'neuroglancer'],
    ] as const) {
      const ids = (header: Uint8Array) =>
        candidateScientificBrowserReaders({ name, header }).map((entry) => entry.id)
      expect(ids(new TextEncoder().encode('  {'))).toEqual([`purejsimage/${id}`])
      expect(ids(Uint8Array.of(147, 78, 85, 77, 80, 89))).toEqual(['purejsimage/npy'])
    }
  })
  it('matches every authoritative manifest reader and package export', () => {
    expect(scientificBrowserReaderCatalog).toHaveLength(manifest.scientificReaders.length)
    expect(
      scientificBrowserReaderCatalog.map(({ id, packageExport }) => ({ id, packageExport })),
    ).toEqual(manifest.scientificReaders.map(({ id, packageExport }) => ({ id, packageExport })))
  })

  it('uses extensions and media types only to bound candidate chunks', () => {
    expect(candidateScientificBrowserReaders({ name: 'capture.MIB' }).map(({ id }) => id)).toEqual([
      'purejsimage/mib',
    ])
    expect(
      candidateScientificBrowserReaders({ name: 'ambiguous.emd' }).map(({ id }) => id),
    ).toEqual(['purejsimage/ncem-emd', 'purejsimage/velox-emd'])
    expect(candidateScientificBrowserReaders({ name: 'extensionless' })).toHaveLength(
      scientificBrowserReaderCatalog.length,
    )
    expect(
      candidateScientificBrowserReaders({ readerId: 'purejsimage/digital-micrograph' }).map(
        ({ id }) => id,
      ),
    ).toEqual(['purejsimage/digital-micrograph'])
  })

  it('keeps shared-container dialects available under generic names and MIME types', async () => {
    for (const [file, name, mediaType, id] of [
      ['stack.lsm', 'renamed.tif', 'image/tiff', 'lsm'],
      ['height.jpk', 'capture', 'image/x-tiff', 'jpk'],
      ['velox-stream.zip', 'scan.zip', 'application/zip', 'velox-emd'],
      ['velox-stream.emd', 'renamed.h5', 'application/x-hdf5', 'velox-emd'],
      ['camera.flir.jpg', 'capture.jpe', 'application/octet-stream', 'flir'],
      ['anatomy.mgz', 'scan.MGH.GZ', 'application/gzip', 'mgh'],
      ['anatomy.mgz', 'scan.gz', 'application/gzip', 'mgh'],
      ['scan.h5oina', 'SCAN.H5OINA?token=1', 'application/x-hdf5', 'h5oina'],
      ['coordinates.h5', 'scan', 'application/x-hdf5', 'hdf5'],
      ['volume.bdv.h5', 'scan.BDV.H5?token=1', 'application/octet-stream', 'bdv'],
      ['spectra.zspy', 'scan.ZSPY.ZIP#result', 'application/zip', 'zspy'],
      ['image06.ozx', 'image.ome.zarr.zip?x=1', 'application/zip', 'ome-zarr'],
      ['image06.ozx', 'image', 'application/vnd.ome.zarr; version=0.6', 'ome-zarr'],
      ['slide.ndpi', 'scan', 'IMAGE/X-NDPI; version=1', 'ndpi'],
      ['field.cube', 'scan', 'Chemical/X-Gaussian-Cube; charset=utf-8', 'gaussian-cube'],
      ['field.cube', 'https://example.invalid/FIELD.CUBE?x=1#slice', 'text/plain', 'gaussian-cube'],
    ] as const) {
      const bytes = readFileSync(`tests/fixtures/scientific-containers/${file}`)
      const hints = { name, mediaType }
      const readers = await loadCandidateScientificBrowserReaders({
        ...hints,
        header: bytes.subarray(0, 2048),
      })
      expect(readers.length, name).toBeLessThan(16)
      const { reader } = await new ScientificReaderRegistry(readers).detect({
        primary: { id: file, ...hints, source: new MemorySource(bytes) },
      })
      expect(reader.id, name).toBe(`purejsimage/${id}`)
    }
  })

  it('finds extensionless acquisitions, VASP basenames and unnamed JSON array metadata', async () => {
    for (const [file, name, id] of [
      ['charge.chgcar', 'folder/CHGCAR', 'chgcar'],
      ['charge.chgcar', 'CHGCAR.nospin', 'chgcar'],
      ['density.dsn6', 'renamed.tif', 'dsn6'],
      ['density.dsn6', 'map', 'dsn6'],
      ['detector.mar3450', 'acquisition', 'mar345'],
      ['sample-array.zarr/zarr.json', 'array', 'zarr'],
      ['sample-v2.zarr/.zarray', 'folder/.ZARRAY', 'zarr'],
      ['sample.n5/attributes.json', 'array', 'n5'],
      ['sample.precomputed/info', 'array', 'neuroglancer'],
    ] as const) {
      const bytes = readFileSync(`tests/fixtures/scientific-containers/${file}`)
      const readers = await loadCandidateScientificBrowserReaders({
        name,
        header: bytes.subarray(0, 2048),
      })
      expect(readers.length, file).toBeLessThan(16)
      const { reader } = await new ScientificReaderRegistry(readers).detect({
        primary: { id: file, name, source: new MemorySource(bytes) },
      })
      expect(reader.id, file).toBe(`purejsimage/${id}`)
    }
  })

  it('preserves alternate signatures until the probes validate the source', async () => {
    const bytes = Uint8Array.from(readFileSync('tests/fixtures/scientific-containers/stack.lsm'))
    // An unrelated float 3.0 at this offset looks like an SPE version word.
    new DataView(bytes.buffer).setFloat32(1992, 3, true)
    const readers = await loadCandidateScientificBrowserReaders({ header: bytes.subarray(0, 2048) })
    const { reader } = await new ScientificReaderRegistry(readers).detect({
      primary: { id: 'slide', source: new MemorySource(bytes) },
    })
    expect(reader.id).toBe('purejsimage/lsm')
    const events = new TextEncoder().encode('% date 2023-10-19\n% evt 3.0\n% end\n')
    const evt = await loadCandidateScientificBrowserReaders({ header: events })
    expect(evt.map(({ descriptor }) => descriptor.id)).toEqual(['purejsimage/evt3'])
    for (const [id, bytes] of [
      ['tia-ser', [73, 73, 0x97, 1]],
      ['tia-emi', [74, 75, 0, 2, 0, 0, 0, 0]],
    ] as const) {
      const header = Uint8Array.from(bytes)
      expect(
        candidateScientificBrowserReaders({ name: 'scan.tif', header }).map((r) => r.id),
      ).toEqual([`purejsimage/${id}`])
    }
  })

  it('loads the explicit first-party reader implementation without an aggregate import', async () => {
    const reader = await loadScientificBrowserReader('purejsimage/mib')
    expect(reader.descriptor.id).toBe('purejsimage/mib')
    const candidates = await loadCandidateScientificBrowserReaders({ name: 'example.dm4' })
    expect(candidates.map(({ descriptor }) => descriptor.id)).toEqual([
      'purejsimage/digital-micrograph',
    ])
  })

  it('fails closed for an unknown explicit reader', async () => {
    expect(() => candidateScientificBrowserReaders({ readerId: 'example/unknown' })).toThrow(
      /not in the browser catalog/u,
    )
    await expect(loadScientificBrowserReader('example/unknown')).rejects.toThrow(
      /not in the browser catalog/u,
    )
  })

  it('shortlists by content in a 200-entry catalog without letting the file name select a decoder', async () => {
    const [first] = scientificBrowserReaderCatalog
    if (!first) throw new Error('Empty scientific catalog')
    const catalog = [...scientificBrowserReaderCatalog]
    for (let i = catalog.length; i < 200; i++) {
      catalog.push({ ...first, id: `other/reader-${i}`, extensions: [`reader-${i}`] })
    }
    const header = readFileSync('tests/fixtures/scientific-containers/coordinates.npy').subarray(
      0,
      128,
    )
    for (const name of [
      'array',
      'array.tif',
      'array.reader-199',
      'https://host.invalid/file?token=x',
    ]) {
      const selected = selectScientificBrowserReaders(catalog, { name, header })
      expect(selected.map(({ id }) => id)).toEqual(['purejsimage/npy'])
    }
    expect(
      selectScientificBrowserReaders(catalog, { header: new Uint8Array(100) }).length,
    ).toBeLessThan(16)
    expect(
      selectScientificBrowserReaders(catalog, { header, readerId: 'other/reader-199' })[0]?.id,
    ).toBe('other/reader-199')
    const readers = await loadCandidateScientificBrowserReaders({ name: 'array.tif', header })
    // A hint is never proof. The registry still rejects a source with different bytes.
    await expect(
      new ScientificReaderRegistry(readers).detect({
        primary: { id: 'bogus', source: new MemorySource(new Uint8Array(128)) },
      }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_FORMAT' })
  })

  it('shares a bounded prefix between candidate selection and final byte validation', async () => {
    const file = readFileSync('tests/fixtures/scientific-containers/raman.wdf')
    const reads: number[][] = []
    const source = new BufferedSource(
      {
        size: 10_000_000_000,
        async read(offset, length) {
          reads.push([offset, length])
          const data = new Uint8Array(length)
          data.set(file.subarray(offset, offset + length))
          return data
        },
      },
      4096,
    )
    const readers = await loadCandidateScientificBrowserReaders({
      header: await source.read(0, 2048),
    })
    const detection = await new ScientificReaderRegistry(readers).detect({
      primary: { id: 'remote', source },
    })
    expect(detection.reader.id).toBe('purejsimage/wdf')
    expect(detection.stats).toMatchObject({ readers: 1, reads: 1, bytes: 4 })
    expect(reads).toEqual([[0, 4096]])
  })

  it('keeps dialects of shared containers together and uses available companion names', async () => {
    const header = readFileSync('tests/fixtures/scientific-containers/coordinates.h5').subarray(
      0,
      2048,
    )
    const ids = (name: string) =>
      candidateScientificBrowserReaders({ name, header }).map(({ id }) => id)
    expect(ids('unknown.emd')).toEqual(['purejsimage/ncem-emd', 'purejsimage/velox-emd'])
    expect(ids('unknown')).toContain('purejsimage/hdf5')
    expect(ids('unknown')).not.toContain('purejsimage/npy')
    const raw = candidateScientificBrowserReaders({
      name: 'folder/data.bin',
      header: new Uint8Array(512),
      companionNames: ['folder/data.hdr'],
    })
    expect(raw.map(({ id }) => id)).toEqual(['purejsimage/envi'])
    const merlin = candidateScientificBrowserReaders({
      name: 'folder/detector.mib',
      header: new TextEncoder().encode('MQ1,1,384,1,128,128,U16,'),
      companionNames: ['folder/detector.hdr'],
    })
    expect(merlin.map(({ id }) => id)).toEqual(['purejsimage/mib'])
    expect(
      candidateScientificBrowserReaders({
        name: 'data.img',
        header: Uint8Array.of(66, 77, 1, 0),
        companionNames: ['data.hdr'],
      }).map(({ id }) => id),
    ).toEqual(['purejsimage/envi'])
    const xml = new TextEncoder().encode('<?xml version="1.0"?><!-- <SpimData/> --><unrelated/>')
    const readers = await loadCandidateScientificBrowserReaders({ header: xml, name: 'label.xml' })
    await expect(
      new ScientificReaderRegistry(readers).detect({
        primary: { id: 'xml', name: 'label.xml', source: new MemorySource(xml) },
      }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_FORMAT' })
  })

  it('identifies shared TIFF, HDF5 and MATLAB profiles under both default budgets', async () => {
    const all = new ScientificReaderRegistry(await loadCandidateScientificBrowserReaders())
    for (const [name, id] of [
      ['stack.lsm', 'lsm'],
      ['areas.scn', 'scn'],
      ['scanimage.tif', 'scanimage'],
      ['philips.tiff', 'philips-tiff'],
      ['eiger_master.h5', 'eiger'],
      ['scan.h5oina', 'h5oina'],
      ['radar.pvol.h5', 'odim-h5'],
      ['coordinates.h5', 'hdf5'],
      ['scales.mnc', 'minc2'],
      ['level5.mat', 'mat5'],
      ['camera.flir.jpg', 'flir'],
      ['adsc.img', 'smv'],
    ] as const) {
      const bytes = readFileSync(`tests/fixtures/scientific-containers/${name}`)
      const primary = { id: name, name, source: new MemorySource(bytes) }
      const selected = await loadCandidateScientificBrowserReaders({
        name,
        header: bytes.subarray(0, 2048),
      })
      expect(selected.length).toBeLessThan(16)
      for (const registry of [all, new ScientificReaderRegistry(selected)]) {
        const { reader, stats } = await registry.detect({ primary })
        expect(reader.id, name).toBe(`purejsimage/${id}`)
        expect(stats.bytes).toBeLessThanOrEqual(65536)
        expect(stats.readers).toBeLessThanOrEqual(64)
      }
    }
  })
})

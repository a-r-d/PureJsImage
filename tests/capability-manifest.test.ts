import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { capabilityClaims, readCapabilityManifest } from '../scripts/capability-manifest.ts'
import type { ImageCodec } from '../src/codec.ts'
import { avifCodec } from '../src/codecs/avif.ts'
import { bmpCodec } from '../src/codecs/bmp.ts'
import { gifCodec } from '../src/codecs/gif.ts'
import { hdrCodec } from '../src/codecs/hdr.ts'
import { heifCodec } from '../src/codecs/heif.ts'
import { icoCodec } from '../src/codecs/ico.ts'
import { jpegCodec } from '../src/codecs/jpeg.ts'
import { jpeg2000Codec } from '../src/codecs/jpeg2000.ts'
import { jpegxlCodec } from '../src/codecs/jpegxl.ts'
import { netpbmCodec } from '../src/codecs/netpbm.ts'
import { pngCodec } from '../src/codecs/png.ts'
import { qoiCodec } from '../src/codecs/qoi.ts'
import { tgaCodec } from '../src/codecs/tga.ts'
import { tiffCodec } from '../src/codecs/tiff.ts'
import { webpCodec } from '../src/codecs/webp.ts'
import type { ScientificReaderDescriptor } from '../src/scientific/reader.ts'
import { aperioSvsReaderDescriptor } from '../src/scientific/readers/aperio-svs.ts'
import { asdfReaderDescriptor } from '../src/scientific/readers/asdf.ts'
import { astroZarrReaderDescriptor } from '../src/scientific/readers/astro-zarr.ts'
import { blockfileReaderDescriptor } from '../src/scientific/readers/blockfile.ts'
import { bmpReaderDescriptor } from '../src/scientific/readers/bmp.ts'
import { cbfReaderDescriptor } from '../src/scientific/readers/cbf.ts'
import { dicomReaderDescriptor } from '../src/scientific/readers/dicom.ts'
import { digitalMicrographReaderDescriptor } from '../src/scientific/readers/digital-micrograph.ts'
import { digitalSurfReaderDescriptor } from '../src/scientific/readers/digital-surf.ts'
import { ebsdTextReaderDescriptor } from '../src/scientific/readers/ebsd-text.ts'
import { emsaReaderDescriptor } from '../src/scientific/readers/emsa.ts'
import { enviReaderDescriptor } from '../src/scientific/readers/envi.ts'
import { fitsReaderDescriptor } from '../src/scientific/readers/fits.ts'
import { gsfReaderDescriptor } from '../src/scientific/readers/gsf.ts'
import { igorBinaryWaveReaderDescriptor } from '../src/scientific/readers/igor-binary-wave.ts'
import { jp2ReaderDescriptor } from '../src/scientific/readers/jp2.ts'
import { jpegReaderDescriptor } from '../src/scientific/readers/jpeg.ts'
import { metaImageReaderDescriptor } from '../src/scientific/readers/meta-image.ts'
import { mibReaderDescriptor } from '../src/scientific/readers/mib.ts'
import { mrcReaderDescriptor } from '../src/scientific/readers/mrc.ts'
import { nanonisSxmReaderDescriptor } from '../src/scientific/readers/nanonis-sxm.ts'
import { ncemEmdReaderDescriptor } from '../src/scientific/readers/ncem-emd.ts'
import { niftiReaderDescriptor } from '../src/scientific/readers/nifti.ts'
import { npyReaderDescriptor } from '../src/scientific/readers/npy.ts'
import { imzmlReaderDescriptor } from '../src/scientific/readers/imzml.ts'
import { nanonis3dsReaderDescriptor } from '../src/scientific/readers/nanonis-3ds.ts'
import { lsmReaderDescriptor } from '../src/scientific/readers/lsm.ts'
import { scnReaderDescriptor } from '../src/scientific/readers/scn.ts'
import { pds4ReaderDescriptor } from '../src/scientific/readers/pds4.ts'
import { eigerReaderDescriptor } from '../src/scientific/readers/eiger.ts'
import { flirReaderDescriptor } from '../src/scientific/readers/flir.ts'
import { edfReaderDescriptor } from '../src/scientific/readers/edf.ts'
import { smvReaderDescriptor } from '../src/scientific/readers/smv.ts'
import { sdtReaderDescriptor } from '../src/scientific/readers/sdt.ts'
import { scanImageReaderDescriptor } from '../src/scientific/readers/scanimage.ts'
import { h5oinaReaderDescriptor } from '../src/scientific/readers/h5oina.ts'
import { philipsTiffReaderDescriptor } from '../src/scientific/readers/philips-tiff.ts'
import { mghReaderDescriptor } from '../src/scientific/readers/mgh.ts'
import { speReaderDescriptor } from '../src/scientific/readers/spe.ts'
import { ptuReaderDescriptor } from '../src/scientific/readers/ptu.ts'
import { odimH5ReaderDescriptor } from '../src/scientific/readers/odim-h5.ts'
import { mat5ReaderDescriptor } from '../src/scientific/readers/mat5.ts'
import { sifReaderDescriptor } from '../src/scientific/readers/sif.ts'
import { afniReaderDescriptor } from '../src/scientific/readers/afni.ts'
import { minc2ReaderDescriptor } from '../src/scientific/readers/minc2.ts'
import { chgcarReaderDescriptor } from '../src/scientific/readers/chgcar.ts'
import { xsfReaderDescriptor } from '../src/scientific/readers/xsf.ts'
import { openDxReaderDescriptor } from '../src/scientific/readers/opendx.ts'
import { vtiReaderDescriptor } from '../src/scientific/readers/vti.ts'
import { parRecReaderDescriptor } from '../src/scientific/readers/par-rec.ts'
import { ebspReaderDescriptor } from '../src/scientific/readers/ebsp.ts'
import { gwyReaderDescriptor } from '../src/scientific/readers/gwy.ts'
import { nanoscopeReaderDescriptor } from '../src/scientific/readers/nanoscope.ts'
import { microManagerReaderDescriptor } from '../src/scientific/readers/micro-manager.ts'
import { segyReaderDescriptor } from '../src/scientific/readers/segy.ts'
import { n5ReaderDescriptor } from '../src/scientific/readers/n5.ts'
import { neuroglancerReaderDescriptor } from '../src/scientific/readers/neuroglancer.ts'
import { dvReaderDescriptor } from '../src/scientific/readers/dv.ts'
import { evt3ReaderDescriptor } from '../src/scientific/readers/evt3.ts'
import { pds3ReaderDescriptor } from '../src/scientific/readers/pds3.ts'
import { grib2ReaderDescriptor } from '../src/scientific/readers/grib2.ts'
import { vicarReaderDescriptor } from '../src/scientific/readers/vicar.ts'
import { dsn6ReaderDescriptor } from '../src/scientific/readers/dsn6.ts'
import { nidReaderDescriptor } from '../src/scientific/readers/nid.ts'
import { jpkReaderDescriptor } from '../src/scientific/readers/jpk.ts'
import { zarrReaderDescriptor } from '../src/scientific/readers/zarr.ts'
import { metroproReaderDescriptor } from '../src/scientific/readers/metropro.ts'
import { mar345ReaderDescriptor } from '../src/scientific/readers/mar345.ts'
import { sfrmReaderDescriptor } from '../src/scientific/readers/sfrm.ts'
import { isis3ReaderDescriptor } from '../src/scientific/readers/isis3.ts'
import { nexradLevel2ReaderDescriptor } from '../src/scientific/readers/nexrad-level2.ts'
import { oirReaderDescriptor } from '../src/scientific/readers/oir.ts'
import { eerReaderDescriptor } from '../src/scientific/readers/eer.ts'
import { sentinel1ReaderDescriptor } from '../src/scientific/readers/sentinel1.ts'
import { ventanaReaderDescriptor } from '../src/scientific/readers/ventana.ts'
import { miraxReaderDescriptor } from '../src/scientific/readers/mirax.ts'
import { wdfReaderDescriptor } from '../src/scientific/readers/wdf.ts'
import { empadReaderDescriptor } from '../src/scientific/readers/empad.ts'
import { gaussianCubeReaderDescriptor } from '../src/scientific/readers/gaussian-cube.ts'
import { bcfReaderDescriptor } from '../src/scientific/readers/bcf.ts'
import { zspyReaderDescriptor } from '../src/scientific/readers/zspy.ts'
import { delmicReaderDescriptor } from '../src/scientific/readers/delmic.ts'
import { hspyReaderDescriptor } from '../src/scientific/readers/hspy.ts'
import { matReaderDescriptor } from '../src/scientific/readers/mat.ts'
import { bdvReaderDescriptor } from '../src/scientific/readers/bdv.ts'
import { hdf5ReaderDescriptor } from '../src/scientific/readers/hdf5.ts'
import { npzReaderDescriptor } from '../src/scientific/readers/npz.ts'
import { imsReaderDescriptor } from '../src/scientific/readers/ims.ts'
import { lifReaderDescriptor } from '../src/scientific/readers/lif.ts'
import { nd2ReaderDescriptor } from '../src/scientific/readers/nd2.ts'
import { cziReaderDescriptor } from '../src/scientific/readers/czi.ts'
import { netcdf4ReaderDescriptor } from '../src/scientific/readers/netcdf4.ts'
import { nexusReaderDescriptor } from '../src/scientific/readers/nexus.ts'
import { ndpiReaderDescriptor } from '../src/scientific/readers/ndpi.ts'
import { nrrdReaderDescriptor } from '../src/scientific/readers/nrrd.ts'
import { omeTiffReaderDescriptor } from '../src/scientific/readers/ome-tiff.ts'
import { omeZarrReaderDescriptor } from '../src/scientific/readers/ome-zarr.ts'
import { pngReaderDescriptor } from '../src/scientific/readers/png.ts'
import { rplReaderDescriptor } from '../src/scientific/readers/rpl.ts'
import { tiaEmiReaderDescriptor } from '../src/scientific/readers/tia-emi.ts'
import { tiaSerReaderDescriptor } from '../src/scientific/readers/tia-ser.ts'
import { tiffReaderDescriptor } from '../src/scientific/readers/tiff.ts'
import { veloxEmdReaderDescriptor } from '../src/scientific/readers/velox-emd.ts'
import { webpReaderDescriptor } from '../src/scientific/readers/webp.ts'
import { x3pReaderDescriptor } from '../src/scientific/readers/x3p.ts'
import { xisfReaderDescriptor } from '../src/scientific/readers/xisf.ts'
import codecCapabilityExpectations from './generated/capability-expectations.json' with {
  type: 'json',
}

const runtimeCodecs: readonly ImageCodec[] = [
  jpegCodec,
  jpegxlCodec,
  pngCodec,
  webpCodec,
  bmpCodec,
  tiffCodec,
  gifCodec,
  icoCodec,
  jpeg2000Codec,
  avifCodec,
  hdrCodec,
  netpbmCodec,
  qoiCodec,
  tgaCodec,
  heifCodec,
]

const runtimeScientificReaders: readonly ScientificReaderDescriptor[] = [
  gsfReaderDescriptor,
  enviReaderDescriptor,
  fitsReaderDescriptor,
  asdfReaderDescriptor,
  xisfReaderDescriptor,
  astroZarrReaderDescriptor,
  mrcReaderDescriptor,
  cbfReaderDescriptor,
  pngReaderDescriptor,
  jpegReaderDescriptor,
  webpReaderDescriptor,
  bmpReaderDescriptor,
  jp2ReaderDescriptor,
  tiffReaderDescriptor,
  omeTiffReaderDescriptor,
  omeZarrReaderDescriptor,
  aperioSvsReaderDescriptor,
  dicomReaderDescriptor,
  digitalMicrographReaderDescriptor,
  tiaEmiReaderDescriptor,
  tiaSerReaderDescriptor,
  ncemEmdReaderDescriptor,
  veloxEmdReaderDescriptor,
  nanonisSxmReaderDescriptor,
  igorBinaryWaveReaderDescriptor,
  digitalSurfReaderDescriptor,
  x3pReaderDescriptor,
  rplReaderDescriptor,
  emsaReaderDescriptor,
  nrrdReaderDescriptor,
  metaImageReaderDescriptor,
  niftiReaderDescriptor,
  npyReaderDescriptor,
  imzmlReaderDescriptor,
  nanonis3dsReaderDescriptor,
  lsmReaderDescriptor,
  scnReaderDescriptor,
  pds4ReaderDescriptor,
  eigerReaderDescriptor,
  flirReaderDescriptor,
  edfReaderDescriptor,
  smvReaderDescriptor,
  sdtReaderDescriptor,
  scanImageReaderDescriptor,
  h5oinaReaderDescriptor,
  philipsTiffReaderDescriptor,
  mghReaderDescriptor,
  speReaderDescriptor,
  ptuReaderDescriptor,
  odimH5ReaderDescriptor,
  mat5ReaderDescriptor,
  sifReaderDescriptor,
  afniReaderDescriptor,
  minc2ReaderDescriptor,
  chgcarReaderDescriptor,
  xsfReaderDescriptor,
  openDxReaderDescriptor,
  vtiReaderDescriptor,
  parRecReaderDescriptor,
  ebspReaderDescriptor,
  gwyReaderDescriptor,
  nanoscopeReaderDescriptor,
  microManagerReaderDescriptor,
  segyReaderDescriptor,
  n5ReaderDescriptor,
  neuroglancerReaderDescriptor,
  dvReaderDescriptor,
  evt3ReaderDescriptor,
  pds3ReaderDescriptor,
  grib2ReaderDescriptor,
  vicarReaderDescriptor,
  dsn6ReaderDescriptor,
  nidReaderDescriptor,
  jpkReaderDescriptor,
  zarrReaderDescriptor,
  metroproReaderDescriptor,
  mar345ReaderDescriptor,
  sfrmReaderDescriptor,
  isis3ReaderDescriptor,
  nexradLevel2ReaderDescriptor,
  oirReaderDescriptor,
  eerReaderDescriptor,
  sentinel1ReaderDescriptor,
  ventanaReaderDescriptor,
  miraxReaderDescriptor,
  wdfReaderDescriptor,
  empadReaderDescriptor,
  gaussianCubeReaderDescriptor,
  bcfReaderDescriptor,
  zspyReaderDescriptor,
  delmicReaderDescriptor,
  hspyReaderDescriptor,
  matReaderDescriptor,
  bdvReaderDescriptor,
  hdf5ReaderDescriptor,
  npzReaderDescriptor,
  imsReaderDescriptor,
  lifReaderDescriptor,
  nd2ReaderDescriptor,
  cziReaderDescriptor,
  netcdf4ReaderDescriptor,
  nexusReaderDescriptor,
  ndpiReaderDescriptor,
  blockfileReaderDescriptor,
  mibReaderDescriptor,
  ebsdTextReaderDescriptor,
]

describe('generated codec capability contract', () => {
  it('matches published decode and encode support to the codec implementations', () => {
    const codecsByFormat = new Map(runtimeCodecs.map((codec) => [codec.format, codec]))
    expect([...codecsByFormat.keys()].sort()).toEqual(
      codecCapabilityExpectations.codecs.map(({ format }) => format).sort(),
    )

    for (const expectation of codecCapabilityExpectations.codecs) {
      const codec = codecsByFormat.get(expectation.format)
      if (!codec) throw new Error(`Missing runtime codec for ${expectation.format}`)
      expect(codec.createDecoder !== undefined, `${expectation.id} decoder`).toBe(
        expectation.decoder,
      )
      expect(codec.createEncoder !== undefined, `${expectation.id} encoder`).toBe(
        expectation.encoder,
      )
    }
  })

  it('backs every published implementation with repository test evidence', () => {
    for (const expectation of codecCapabilityExpectations.codecs) {
      expect(expectation.evidence.length, `${expectation.id} evidence`).toBeGreaterThan(0)
      for (const path of expectation.evidence) {
        const source = readFileSync(path, 'utf8')
        expect(source, `${expectation.id} evidence in ${path}`).toMatch(
          /\b(?:it|test)(?:\.each)?\(/,
        )
      }
    }
  })

  it('requires every codec to declare its independent lossy-pixel validation contract', async () => {
    const manifest = await readCapabilityManifest()
    for (const codec of manifest.codecs) {
      const validation = codec.lossyPixelValidation
      if (validation.status === 'not-applicable') {
        expect(validation.rationale, `${codec.id} lossy validation rationale`).not.toBe('')
        continue
      }
      expect(validation.oracle, `${codec.id} lossy oracle`).not.toBe('')
      expect(validation.tolerance, `${codec.id} lossy tolerance`).not.toBe('')
      expect(validation.evidence.length, `${codec.id} lossy oracle evidence`).toBeGreaterThan(0)
      for (const path of validation.evidence) {
        expect(
          readFileSync(path, 'utf8').length,
          `${codec.id} lossy evidence in ${path}`,
        ).toBeGreaterThan(0)
      }
    }
  })

  it('resolves local evidence links from the generated pages in docs/codecs', async () => {
    const manifest = await readCapabilityManifest()
    for (const { supportFile } of manifest.codecs) {
      const directory = dirname(supportFile)
      expect(directory).toBe('docs/codecs')
      const page = readFileSync(supportFile, 'utf8')
      for (const [, path] of page.matchAll(/\]\(([^):#\s]+)(?:#[^)]*)?\)/g)) {
        if (path)
          expect(existsSync(resolve(directory, path)), `${supportFile} → ${path}`).toBe(true)
      }
    }
  })

  it('lists common static JPEG XL decoding with stable lossless and exact transcode', async () => {
    const manifest = await readCapabilityManifest()
    const jpegxl = manifest.codecs.find(({ id }) => id === 'jpegxl')
    if (!jpegxl) throw new Error('Missing JPEG XL capability manifest')

    expect(jpegxl.packageFormat).toBe('jpegxl')
    const readme = readFileSync('README.md', 'utf8')
    expect(readme).toContain(`| [JPEG XL](${jpegxl.supportFile}) | Yes | Yes |`)
    expect(readme).toContain('| [AVIF](docs/codecs/avif-codec-support.md) | Yes | Yes |')
    const page = readFileSync('docs-astro/src/pages/codecs.astro', 'utf8')
    expect(page).toContain('<strong>JPEG XL</strong>')
    expect(page).toContain('<summary>JPEG XL format limits</summary>')
    expect(page).toContain('<summary>JPEG XL memory use</summary>')
    expect(page).not.toContain('Future WASM codec providers')

    const llmsGuide = readFileSync('docs-astro/public/llms.txt', 'utf8')
    expect(llmsGuide).toContain('### JPEG XL')
    expect(llmsGuide).toContain("from 'purejsimage/codecs/jpegxl'")
    expect(codecCapabilityExpectations.codecs).toContainEqual(
      expect.objectContaining({ id: 'jpegxl', format: 'jpegxl', decoder: true, encoder: true }),
    )
  })

  it('keeps corrected PNG and WebP metadata claims in the authoritative manifest', async () => {
    const manifest = await readCapabilityManifest()
    for (const id of ['png', 'webp']) {
      const codec = manifest.codecs.find((candidate) => candidate.id === id)
      if (!codec) throw new Error(`Missing ${id} capability manifest`)
      const implemented = capabilityClaims(codec.document)
        .filter(({ status }) => status === 'supported')
        .map(({ text }) => text)
        .join('\n')
      expect(implemented).toContain('ICC')
      expect(implemented).toContain('EXIF')
      expect(implemented).toContain('preserv')
    }
  })

  it('documents the implemented lossless WebP size controls', async () => {
    const manifest = await readCapabilityManifest()
    const webp = manifest.codecs.find(({ id }) => id === 'webp')
    if (!webp) throw new Error('Missing WebP capability manifest')
    expect(webp.boundary).not.toContain('not yet size-competitive')
    expect(webp.recommendation).toContain('effort 6')
    expect(webp.recommendation).toContain('lossless WebP can be larger than PNG')
    expect(webp.document).toContain('For photographs, prefer lossy WebP')
    expect(webp.document).toContain('- [x] Spatially varying Huffman entropy groups')
    expect(webp.document).toContain(
      '- [x] Cross-color and packed color-indexing transform selection',
    )
    expect(webp.document).toContain('- [x] Near-lossless preprocessing')
  })
})

describe('generated scientific reader capability contract', () => {
  it('matches every published reader descriptor and package export', async () => {
    const manifest = await readCapabilityManifest()
    const descriptors = new Map(
      runtimeScientificReaders.map((descriptor) => [descriptor.id, descriptor]),
    )
    expect([...descriptors.keys()].sort()).toEqual(
      manifest.scientificReaders.map(({ id }) => id).sort(),
    )
    const packageValue: unknown = JSON.parse(readFileSync('package.json', 'utf8'))
    if (
      typeof packageValue !== 'object' ||
      packageValue === null ||
      !('exports' in packageValue) ||
      typeof packageValue.exports !== 'object' ||
      packageValue.exports === null
    ) {
      throw new Error('package.json exports are missing')
    }
    for (const reader of manifest.scientificReaders) {
      const descriptor = descriptors.get(reader.id)
      if (descriptor === undefined) throw new Error(`Missing runtime reader ${reader.id}`)
      expect(descriptor).toMatchObject({
        id: reader.id,
        version: reader.version,
        format: reader.format,
        extensions: reader.extensions,
        mediaTypes: reader.mediaTypes,
      })
      const packageKey = `.${reader.packageExport.slice('purejsimage'.length)}`
      expect(packageKey in packageValue.exports, reader.packageExport).toBe(true)
    }
  })

  it('backs reader claims with repository evidence and fixture provenance', async () => {
    const manifest = await readCapabilityManifest()
    for (const reader of manifest.scientificReaders) {
      for (const path of reader.evidence) {
        expect(readFileSync(path, 'utf8'), `${reader.id} evidence in ${path}`).toMatch(
          /\b(?:it|test)(?:\.each)?\(/,
        )
      }
      for (const path of reader.fixtures) {
        expect(
          readFileSync(path).byteLength,
          `${reader.id} fixture evidence in ${path}`,
        ).toBeGreaterThan(0)
      }
    }
  })
})

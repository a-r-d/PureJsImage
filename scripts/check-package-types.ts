import { spawnSync } from 'node:child_process'
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import packageJson from '../package.json' with { type: 'json' }
import { checkJpegXlPackageBoundary } from './check-jpegxl-package-boundary.ts'
import { checkMeasurementCli } from './check-measurement-cli.ts'
import {
  assertPortableInputs,
  buildPackedBrowser,
  checkBrowserExports,
} from './check-packed-browser.ts'

const repositoryRoot = dirname(dirname(fileURLToPath(import.meta.url)))
const fixtureRoot = join(repositoryRoot, 'test-fixtures/packed-package-consumer')

interface CommandResult {
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
}

const execute = (
  command: string,
  arguments_: readonly string[],
  cwd: string,
  environment: Readonly<Record<string, string>>,
): CommandResult => {
  const result = spawnSync(command, arguments_, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...environment },
  })
  if (result.error) throw result.error
  return { status: result.status, stdout: result.stdout, stderr: result.stderr }
}

const run = (
  command: string,
  arguments_: readonly string[],
  cwd: string,
  environment: Readonly<Record<string, string>>,
): string => {
  const result = execute(command, arguments_, cwd, environment)
  if (result.status === 0) return result.stdout
  throw new Error(
    `${command} ${arguments_.join(' ')} exited with status ${result.status ?? 'unknown'}\n${result.stdout}${result.stderr}`,
  )
}

const expectBuildFailure = async (
  entryPoint: string,
  consumerDirectory: string,
  expectedText: RegExp,
): Promise<void> => {
  try {
    await build({
      absWorkingDir: consumerDirectory,
      bundle: true,
      entryPoints: [entryPoint],
      format: 'esm',
      logLevel: 'silent',
      platform: 'browser',
      write: false,
    })
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error)
    if (expectedText.test(text)) return
    throw new Error(`Bundle failed for an unexpected reason: ${text}`)
  }
  throw new Error(`Expected browser bundle ${entryPoint} to fail`)
}

const assertPortableBundle = async (
  entryPoint: string,
  consumerDirectory: string,
  options: Readonly<{
    readonly requiredPackageInputs?: readonly RegExp[]
    readonly rejectPrivateGeoInputs?: boolean
    readonly rejectHdrInputs?: boolean
  }> = {},
): Promise<number> => {
  const result = await build({
    absWorkingDir: consumerDirectory,
    bundle: true,
    entryPoints: [entryPoint],
    format: 'esm',
    logLevel: 'silent',
    metafile: true,
    platform: 'browser',
    write: false,
  })
  assertPortableInputs(result.metafile)
  const inputs = Object.keys(result.metafile.inputs)
  const output = result.outputFiles[0]?.text
  if (output === undefined) throw new Error(`Browser bundle ${entryPoint} produced no output`)
  if (/\bnode:[a-z0-9_/-]+/iu.test(output)) {
    throw new Error(`Packed browser bundle ${entryPoint} contains a Node built-in specifier`)
  }
  if (
    options.rejectPrivateGeoInputs === true &&
    inputs.some((input) => /node_modules\/purejsimage\/src\//u.test(input))
  ) {
    throw new Error(`Packed browser bundle ${entryPoint} contains a private Geo implementation`)
  }
  if (
    options.rejectHdrInputs === true &&
    inputs.some((input) => /node_modules\/purejsimage\/dist\/hdr\//u.test(input))
  ) {
    throw new Error(`Packed browser bundle ${entryPoint} contains the opt-in HDR entry`)
  }
  for (const required of options.requiredPackageInputs ?? []) {
    if (!inputs.some((input) => required.test(input))) {
      throw new Error(`Packed browser bundle ${entryPoint} omitted ${required.source}`)
    }
  }
  return output.length
}

const packedFiles = (output: string): readonly string[] => {
  const parsed: unknown = JSON.parse(output)
  if (!Array.isArray(parsed) || parsed.length !== 1) throw new Error('Unexpected npm pack report')
  const report: unknown = parsed[0]
  if (report === null || typeof report !== 'object' || !('files' in report)) {
    throw new Error('npm pack report omitted files')
  }
  const files: unknown = report.files
  if (!Array.isArray(files)) throw new Error('npm pack report files must be an array')
  return files.map((entry) => {
    if (entry === null || typeof entry !== 'object' || !('path' in entry)) {
      throw new Error('npm pack report contained an invalid file')
    }
    const path: unknown = entry.path
    if (typeof path !== 'string') throw new Error('npm pack file path must be a string')
    if (path === packageJson.bin.purejsimage && process.platform !== 'win32') {
      if (!('mode' in entry) || entry.mode !== 0o755)
        throw new Error('Packed measurement CLI must be executable (0755)')
    }
    return path
  })
}

const temporaryDirectory = await mkdtemp(join(tmpdir(), 'purejsimage-package-types-'))
try {
  const environment = {
    npm_config_cache: join(temporaryDirectory, 'npm-cache'),
    npm_config_dry_run: 'false',
  }
  const packReport = run(
    'npm',
    ['pack', '--json', '--ignore-scripts', '--pack-destination', temporaryDirectory],
    repositoryRoot,
    environment,
  )
  const files = packedFiles(packReport)
  for (const expected of [
    'dist/index.js',
    'dist/browser.js',
    'dist/hdr/index.js',
    'dist/hdr/index.d.ts',
    'dist/worker.js',
    'dist/worker.d.ts',
    'dist/node-apng.js',
    'dist/browser-apng.js',
    'dist/browser-apng.d.ts',
    'dist/placeholder.js',
    'dist/placeholder.d.ts',
    'dist/similarity.js',
    'dist/similarity.d.ts',
    'dist/node-streams.js',
    'dist/node-streams.d.ts',
    'dist/streams.js',
    'dist/streams.d.ts',
    'dist/drawing.js',
    'dist/drawing.d.ts',
    'dist/jpeg-metadata.js',
    'dist/photo-metadata.js',
    'dist/jpeg-metadata.d.ts',
    'dist/photo-metadata.d.ts',
    'dist/output.js',
    'dist/output.d.ts',
    'dist/statistics.js',
    'dist/statistics.d.ts',
    'dist/geometry.js',
    'dist/geometry.d.ts',
    'dist/filters.js',
    'dist/filters.d.ts',
    'dist/rgba.js',
    'dist/rgba.d.ts',
    'dist/svg/index.js',
    'dist/svg/index.d.ts',
    'dist/smart-crop.js',
    'dist/encode-to-size.js',
    'dist/smart-crop.d.ts',
    'dist/encode-to-size.d.ts',
    'dist/variants.js',
    'dist/variants.d.ts',
    'dist/text/index.js',
    'dist/text/index.d.ts',
    'dist/codec-entries/jpegxl.js',
    'dist/codec-entries/jpegxl.d.ts',
    'dist/jpegxl.js',
    'dist/jpegxl.d.ts',
    'dist/codec-entries/web.js',
    'dist/scientific/index.js',
    'dist/scientific/node.js',
    'dist/scientific/readers/all.js',
    'dist/scientific/readers/aperio-svs.js',
    'dist/scientific/readers/blockfile.js',
    'dist/scientific/readers/cbf.js',
    'dist/scientific/readers/digital-micrograph.js',
    'dist/scientific/readers/digital-surf.js',
    'dist/scientific/readers/ebsd-text.js',
    'dist/scientific/readers/minc1.js',
    'dist/scientific/readers/arina.js',
    'dist/scientific/readers/grib1.js',
    'dist/scientific/readers/datx.js',
    'dist/scientific/readers/lext.js',
    'dist/scientific/readers/opdx.js',
    'dist/scientific/readers/jobin-yvon.js',
    'dist/scientific/readers/trivista.js',
    'dist/scientific/readers/spx.js',
    'dist/scientific/readers/elid.js',
    'dist/scientific/readers/semper.js',
    'dist/scientific/readers/tvips.js',
    'dist/scientific/readers/hamamatsu-img.js',
    'dist/scientific/readers/kcd.js',
    'dist/scientific/readers/ge-detector.js',
    'dist/scientific/readers/fit2d.js',
    'dist/scientific/readers/fit2d-mask.js',
    'dist/scientific/readers/mpa.js',
    'dist/scientific/readers/panta-rhei.js',
    'dist/scientific/readers/al3d.js',
    'dist/scientific/readers/bcrf.js',
    'dist/scientific/readers/frt.js',
    'dist/scientific/readers/mdt.js',
    'dist/scientific/readers/mi.js',
    'dist/scientific/readers/opd.js',
    'dist/scientific/readers/plu.js',
    'dist/scientific/readers/plux.js',
    'dist/scientific/readers/vk.js',
    'dist/scientific/readers/sdf.js',
    'dist/scientific/readers/emsa.js',
    'dist/scientific/readers/igor-binary-wave.js',
    'dist/scientific/readers/nanonis-sxm.js',
    'dist/scientific/readers/x3p.js',
    'dist/scientific/readers/tia-emi.js',
    'dist/scientific/readers/tia-ser.js',
    'dist/scientific/readers/ncem-emd.js',
    'dist/scientific/readers/velox-emd.js',
    'dist/scientific/readers/envi.js',
    'dist/scientific/readers/fits.js',
    'dist/scientific/readers/asdf.js',
    'dist/scientific/readers/xisf.js',
    'dist/scientific/readers/astro-zarr.js',
    'dist/scientific/writers/asdf.js',
    'dist/scientific/writers/xisf.js',
    'dist/scientific/writers/fits.js',
    'dist/scientific/ome-zarr/index.js',
    'dist/scientific/ome-zarr/node.js',
    'dist/scientific/astronomy/index.js',
    'dist/scientific/fits-tan.js',
    'dist/scientific/readers/gsf.js',
    'dist/scientific/readers/mrc.js',
    'dist/scientific/readers/meta-image.js',
    'dist/scientific/readers/mib.js',
    'dist/scientific/readers/dicom.js',
    'dist/scientific/readers/nifti.js',
    'dist/scientific/readers/npy.js',
    'dist/scientific/readers/imzml.js',
    'dist/scientific/readers/nanonis-3ds.js',
    'dist/scientific/readers/lsm.js',
    'dist/scientific/readers/scn.js',
    'dist/scientific/readers/pds4.js',
    'dist/scientific/readers/eiger.js',
    'dist/scientific/readers/flir.js',
    'dist/scientific/readers/edf.js',
    'dist/scientific/readers/smv.js',
    'dist/scientific/readers/sdt.js',
    'dist/scientific/readers/scanimage.js',
    'dist/scientific/readers/h5oina.js',
    'dist/scientific/readers/philips-tiff.js',
    'dist/scientific/readers/mgh.js',
    'dist/scientific/readers/spe.js',
    'dist/scientific/readers/ptu.js',
    'dist/scientific/readers/odim-h5.js',
    'dist/scientific/readers/mat5.js',
    'dist/scientific/readers/sif.js',
    'dist/scientific/readers/afni.js',
    'dist/scientific/readers/minc2.js',
    'dist/scientific/readers/chgcar.js',
    'dist/scientific/readers/xsf.js',
    'dist/scientific/readers/opendx.js',
    'dist/scientific/readers/vti.js',
    'dist/scientific/readers/par-rec.js',
    'dist/scientific/readers/ebsp.js',
    'dist/scientific/readers/gwy.js',
    'dist/scientific/readers/nanoscope.js',
    'dist/scientific/readers/micro-manager.js',
    'dist/scientific/readers/segy.js',
    'dist/scientific/readers/n5.js',
    'dist/scientific/readers/neuroglancer.js',
    'dist/scientific/readers/dv.js',
    'dist/scientific/readers/evt3.js',
    'dist/scientific/readers/pds3.js',
    'dist/scientific/readers/grib2.js',
    'dist/scientific/readers/vicar.js',
    'dist/scientific/readers/dsn6.js',
    'dist/scientific/readers/nid.js',
    'dist/scientific/readers/jpk.js',
    'dist/scientific/readers/zarr.js',
    'dist/scientific/readers/metropro.js',
    'dist/scientific/readers/mar345.js',
    'dist/scientific/readers/sfrm.js',
    'dist/scientific/readers/isis3.js',
    'dist/scientific/readers/nexrad-level2.js',
    'dist/scientific/readers/oir.js',
    'dist/scientific/readers/eer.js',
    'dist/scientific/readers/sentinel1.js',
    'dist/scientific/readers/ventana.js',
    'dist/scientific/readers/mirax.js',
    'dist/scientific/readers/wdf.js',
    'dist/scientific/readers/empad.js',
    'dist/scientific/readers/gaussian-cube.js',
    'dist/scientific/readers/bcf.js',
    'dist/scientific/readers/zspy.js',
    'dist/scientific/readers/delmic.js',
    'dist/scientific/readers/hspy.js',
    'dist/scientific/readers/mat.js',
    'dist/scientific/readers/bdv.js',
    'dist/scientific/readers/hdf5.js',
    'dist/scientific/readers/npz.js',
    'dist/scientific/readers/ims.js',
    'dist/scientific/readers/lif.js',
    'dist/scientific/readers/nd2.js',
    'dist/scientific/readers/czi.js',
    'dist/scientific/readers/netcdf4.js',
    'dist/scientific/readers/nexus.js',
    'dist/scientific/readers/ndpi.js',
    'dist/scientific/readers/nrrd.js',
    'dist/scientific/readers/ome-tiff.js',
    'dist/scientific/readers/ome-zarr.js',
    'dist/scientific/readers/png.js',
    'dist/scientific/readers/rpl.js',
    'dist/scientific/readers/tiff.js',
    'dist/scientific/readers/jpeg.js',
    'dist/scientific/readers/webp.js',
    'dist/scientific/readers/bmp.js',
    'dist/scientific/readers/jp2.js',
    'dist/geo/index.js',
    'dist/geo/index.d.ts',
    'dist/geo/browser.js',
    'dist/geo/browser.d.ts',
    'dist/geo/readers/index.js',
    'dist/geo/readers/all.js',
    'dist/geo/readers/geotiff.js',
    'dist/geo/readers/geotiff.d.ts',
    'dist/geo/readers/geozarr/index.js',
    'dist/geo/readers/geozarr/index.d.ts',
    'dist/geo/readers/geozarr/node.js',
    'dist/geo/readers/world-file.js',
    'dist/geo/readers/world-file-node.js',
    'dist/geo/readers/envi.js',
    'dist/geo/readers/esri-ascii-grid.js',
    'dist/geo/readers/srtm-hgt.js',
    'dist/geo/readers/netcdf.js',
    'dist/geo/readers/netcdf4.js',
    'dist/geo/readers/surfer.js',
    'dist/geo/readers/grass-ascii.js',
    'dist/geo/readers/gxf.js',
    'dist/geo/readers/isg.js',
    'dist/geo/readers/leveller.js',
    'dist/geo/readers/terragen.js',
    'dist/geo/readers/jdem.js',
    'dist/geo/readers/byn.js',
    'dist/geo/readers/gtx.js',
    'dist/geo/readers/ntv2.js',
    'dist/geo/readers/rmf.js',
    'dist/geo/readers/hfa.js',
    'dist/geo/readers/bag.js',
    'dist/geo/readers/nitf.js',
    'dist/geo/readers/pcidsk.js',
    'dist/geo/readers/bsb.js',
    'dist/geo/readers/ehdr.js',
    'dist/geo/readers/ers.js',
    'dist/geo/readers/lan.js',
    'dist/geo/readers/pcraster.js',
    'dist/geo/readers/lcp.js',
    'dist/geo/readers/nwt-grc.js',
    'dist/geo/readers/nwt-grd.js',
    'dist/geo/readers/iris.js',
    'dist/geo/readers/usgsdem.js',
    'dist/geo/readers/dted.js',
    'dist/geo/readers/sentinel2.js',
    'dist/geo/readers/landsat.js',
    'dist/geo/conventions/geozarr/index.js',
    'dist/operations/index.js',
    'dist/analysis/index.js',
    'dist/analysis/four-d-stem.js',
    'dist/analysis/measurements/index.js',
    'dist/analysis/measurements/node.js',
    'dist/analysis/measurements/cli.js',
    'dist/analysis/project-entry.js',
    'dist/analysis/results.js',
    'dist/analysis/roi-entry.js',
    'dist/analysis/runtime.js',
    'dist/extensions/index.js',
    'dist/sources/http-range.js',
    'dist/evidence.js',
    'dist/evidence.d.ts',
  ]) {
    if (!files.includes(expected)) throw new Error(`Packed package omitted ${expected}`)
  }
  if (files.some((path) => path.startsWith('src/'))) {
    throw new Error('Packed package must not expose source files')
  }
  if (
    files.some((path) =>
      /jpegxl-lab-codec|jpegxl-development-decisions|decision-replay\.patch/u.test(path),
    )
  ) {
    throw new Error('Packed package must not include JPEG XL decision replay files')
  }
  for (const entry of [
    './analysis/measurements',
    './analysis/measurements/node',
    './hdr',
    './worker',
    './apng',
    './placeholder',
    './similarity',
    './output',
    './jpeg-metadata',
    './photo-metadata',
    './drawing',
    './streams',
    './streams/node',
    './statistics',
    './geometry',
    './filters',
    './rgba',
    './svg',
    './smart-crop',
    './encode-to-size',
    './variants',
    './text',
    './codecs/jpegxl',
    './jpegxl',
    './geo',
    './geo/browser',
    './geo/readers/geotiff',
    './geo/readers/geozarr',
  ]) {
    if (!(entry in packageJson.exports)) throw new Error(`Package exports omit ${entry}`)
  }
  for (const internal of [
    './tiff/types',
    './zarr/core',
    './geo/readers/geotiff/parser',
    './geo/conventions/geozarr/proj',
  ]) {
    if (internal in packageJson.exports) {
      throw new Error(`Package exports expose internal implementation ${internal}`)
    }
  }
  for (const path of files.filter(
    (candidate) => candidate.startsWith('dist/scientific/') && candidate.endsWith('.d.ts'),
  )) {
    const declaration = await readFile(join(repositoryRoot, path), 'utf8')
    if (/Labeled[A-Z]|\bV2\b|dataset-v2|public-v2/u.test(declaration)) {
      throw new Error(`Packed scientific declaration ${path} exposes migration-history vocabulary`)
    }
  }
  const runtimeDeclaration = await readFile(
    join(repositoryRoot, 'dist/analysis/tile-runtime.d.ts'),
    'utf8',
  )
  if (runtimeDeclaration.includes('reserveOperationWorkingBytes')) {
    throw new Error('Packed analysis runtime exposes the removed raw working-memory reservation')
  }

  const tarball = join(temporaryDirectory, `purejsimage-${packageJson.version}.tgz`)
  await checkMeasurementCli(tarball)
  const consumerDirectory = join(temporaryDirectory, 'consumer')
  await mkdir(consumerDirectory)
  await writeFile(
    join(consumerDirectory, 'package.json'),
    `${JSON.stringify({ name: 'purejsimage-type-consumer', private: true, type: 'module' }, null, 2)}\n`,
  )
  await writeFile(
    join(consumerDirectory, 'tsconfig.json'),
    `${JSON.stringify(
      {
        compilerOptions: {
          allowImportingTsExtensions: true,
          lib: ['ES2024', 'DOM', 'DOM.Iterable'],
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          noEmit: true,
          skipLibCheck: false,
          strict: true,
          types: [],
        },
        include: [
          'index.ts',
          'runtime.ts',
          'measurement/index.ts',
          'measurement/memory-zarr.ts',
          'browser.ts',
          'hdr.ts',
          'text.ts',
          'jpegxl-codec.ts',
          'jpegxl-specialized.ts',
          'worker.ts',
          'geo-showcase.ts',
          'geo-showcase-data.ts',
          'geo-showcase-worker.ts',
          'geo-showcase-runner.ts',
          'import-effects.ts',
        ],
      },
      null,
      2,
    )}\n`,
  )
  await writeFile(
    join(consumerDirectory, 'index.ts'),
    `import { BufferSink, createImageLibrary, MemorySource } from 'purejsimage'
import type { NodeImageLibraryOptions } from 'purejsimage'
import { createImageLibrary as createBrowserImageLibrary } from 'purejsimage/browser'
import { variants, explainVariants, encodeWithBudget } from 'purejsimage/variants'
import { encodeToSize } from 'purejsimage/encode-to-size'
import { encodePngAnimation } from 'purejsimage/apng'
import { createPlaceholder } from 'purejsimage/placeholder'
import { hammingDistance, perceptualHash } from 'purejsimage/similarity'
import { toBase64, toDataURL } from 'purejsimage/output'
import {nodeSource,nodeSink} from 'purejsimage/streams/node'
export const streamAdapters={nodeSource,nodeSink}
import { border, extend, affine, skew, fisheye, displace } from 'purejsimage/geometry'
import { stats, histogram, normalize, otsu, palette } from 'purejsimage/statistics'
import { adjust, convolve, dilate, erode, median, type ImageFilter } from 'purejsimage/filters'
import { getPixelColor, intToRGBA, mask, roundCorners, roundedMask } from 'purejsimage/rgba'
import { rasterizeSvg } from 'purejsimage/svg'
import { keepPhotoCredits } from 'purejsimage/codecs/jpeg'
import { smartCrop, trim, trimTransparent } from 'purejsimage/smart-crop'
import { allWebCodecs } from 'purejsimage/codecs/web'
import { jpegxlCodec } from 'purejsimage/codecs/jpegxl'
import { inspectJpegXl } from 'purejsimage/jpegxl'
import type { JpegXlInspection } from 'purejsimage/jpegxl'
import { createPngCodec, pngCodec } from 'purejsimage/codecs/png'
export { defaultTiffCalibrationProfiles, digitalMicrographTiffCalibrationProfile, geoTiffProfile, imageJTiffCalibrationProfile, inspectCog, standardTiffCalibrationProfile, tiffCompressionCapabilities } from 'purejsimage/tiff'
export type { CogInspection, TiffCalibrationProfileValue, TiffCompressionCapability } from 'purejsimage/tiff'
import { createScientificLibrary, normalizeScientificDatasetDescriptor, normalizeScientificSeriesReadRequest, rasterBlockToNumericTile } from 'purejsimage/scientific'
import type { ScientificReader, ScientificSeriesBlock, ScientificSeriesReadRequest } from 'purejsimage/scientific'
export { createImageCodecScientificReader, readScientificSeriesFromPlane } from 'purejsimage/scientific'
export type { ScientificSeriesBlock }
import { adaptScientificDatasetToGeo, canonicalizeGeoTargetGrid, createGeoGridGeometry, createNormalizedDifferencePlan as createGeoNormalizedDifferencePlan, geoSpatialReferenceToScientific, proposeGeoTargetGrid } from 'purejsimage/geo'
import type { GeoCoordinateTransformProvider, GeoExactIntegerNoData, GeoRasterDataset, GeoRasterDescriptor, GeoRasterView, GeoReprojectReadRequest, GeoReprojectionNoData, GeoSpatialReference, GeoTargetGrid } from 'purejsimage/geo'
import { geoReaders } from 'purejsimage/geo/readers/all'
import { geoTiffReader } from 'purejsimage/geo/readers/geotiff'
import { geoZarrReader, openGeoZarrHttp, openGeoZarrObjectStore } from 'purejsimage/geo/readers/geozarr'
import type { GeoZarrDocument, GeoZarrStructuralReport } from 'purejsimage/geo/readers/geozarr'
import { openGeoZarrDirectory } from 'purejsimage/geo/readers/geozarr/node'
import { openWorldFileHttp, worldFileReader } from 'purejsimage/geo/readers/world-file'
import { openWorldFilePath } from 'purejsimage/geo/readers/world-file/node'
import { geoEnviReader } from 'purejsimage/geo/readers/envi'
import { esriAsciiGridReader } from 'purejsimage/geo/readers/esri-ascii-grid'
import { srtmHgtReader } from 'purejsimage/geo/readers/srtm-hgt'
import { geoNetCdfReader } from 'purejsimage/geo/readers/netcdf'
import { geoNetCdf4Reader } from 'purejsimage/geo/readers/netcdf4'
import { surferReader } from 'purejsimage/geo/readers/surfer'
import { grassAsciiReader } from 'purejsimage/geo/readers/grass-ascii'
import { gxfReader } from 'purejsimage/geo/readers/gxf'
import { isgReader } from 'purejsimage/geo/readers/isg'
import { levellerReader } from 'purejsimage/geo/readers/leveller'
import { terragenReader } from 'purejsimage/geo/readers/terragen'
import { jdemReader } from 'purejsimage/geo/readers/jdem'
import { bynReader } from 'purejsimage/geo/readers/byn'
import { gtxReader } from 'purejsimage/geo/readers/gtx'
import { ntv2Reader } from 'purejsimage/geo/readers/ntv2'
import { rmfReader } from 'purejsimage/geo/readers/rmf'
import { hfaReader } from 'purejsimage/geo/readers/hfa'
import { bagReader } from 'purejsimage/geo/readers/bag'
import { nitfReader } from 'purejsimage/geo/readers/nitf'
import { pcidskReader } from 'purejsimage/geo/readers/pcidsk'
import { bsbReader, renderBsbRgba } from 'purejsimage/geo/readers/bsb'
import { ehdrReader } from 'purejsimage/geo/readers/ehdr'
import { ersReader } from 'purejsimage/geo/readers/ers'
import { lanReader } from 'purejsimage/geo/readers/lan'
import { pcrasterReader } from 'purejsimage/geo/readers/pcraster'
import { lcpReader } from 'purejsimage/geo/readers/lcp'
import { nwtGrcReader } from 'purejsimage/geo/readers/nwt-grc'
import { nwtGrdReader } from 'purejsimage/geo/readers/nwt-grd'
import { irisReader } from 'purejsimage/geo/readers/iris'
import { usgsDemReader } from 'purejsimage/geo/readers/usgsdem'
import { dtedReader } from 'purejsimage/geo/readers/dted'
import { sentinel2Reader } from 'purejsimage/geo/readers/sentinel2'
import { landsatReader } from 'purejsimage/geo/readers/landsat'
import type { CfGridMappingDefinition, GeoNetCdfReaderLimits } from 'purejsimage/geo/readers/netcdf'
import { geoZarrConventionRegistry, parseGeoZarrConventionMetadata } from 'purejsimage/geo/conventions/geozarr'
import type { GeoZarrConventionMetadata } from 'purejsimage/geo/conventions/geozarr'
import { encodeGsf, gsfReader } from 'purejsimage/scientific/readers/gsf'
export { aperioSvsReader, createAperioSvsReader } from 'purejsimage/scientific/readers/aperio-svs'
export type { AperioSvsLimits, AperioSvsReaderOptions } from 'purejsimage/scientific/readers/aperio-svs'
export { cbfReader } from 'purejsimage/scientific/readers/cbf'
export { createDigitalMicrographReader, digitalMicrographReader } from 'purejsimage/scientific/readers/digital-micrograph'
export type { DigitalMicrographReaderLimits, DigitalMicrographReaderOptions } from 'purejsimage/scientific/readers/digital-micrograph'
export { createDigitalSurfReader, digitalSurfReader } from 'purejsimage/scientific/readers/digital-surf'
export { createIgorBinaryWaveReader, igorBinaryWaveReader } from 'purejsimage/scientific/readers/igor-binary-wave'
export { createNanonisSxmReader, nanonisSxmReader } from 'purejsimage/scientific/readers/nanonis-sxm'
export { createX3pReader, x3pReader } from 'purejsimage/scientific/readers/x3p'
export { createRplReader, rplReader } from 'purejsimage/scientific/readers/rpl'
export { createEmsaReader, emsaReader } from 'purejsimage/scientific/readers/emsa'
export { createNrrdReader, nrrdReader } from 'purejsimage/scientific/readers/nrrd'
export { createMetaImageReader, metaImageReader } from 'purejsimage/scientific/readers/meta-image'
export { createDicomReader, dicomReader } from 'purejsimage/scientific/readers/dicom'
export type { DicomFileMetaConformance, DicomReaderOptions } from 'purejsimage/scientific/readers/dicom'
export { createNiftiReader, niftiReader } from 'purejsimage/scientific/readers/nifti'
export { createNpyReader, npyReader } from 'purejsimage/scientific/readers/npy'
export { imzmlReader } from 'purejsimage/scientific/readers/imzml'
export { nanonis3dsReader } from 'purejsimage/scientific/readers/nanonis-3ds'
export { lsmReader } from 'purejsimage/scientific/readers/lsm'
export { scnReader } from 'purejsimage/scientific/readers/scn'
export { pds4Reader } from 'purejsimage/scientific/readers/pds4'
export { eigerReader } from 'purejsimage/scientific/readers/eiger'
export { flirReader } from 'purejsimage/scientific/readers/flir'
export { edfReader } from 'purejsimage/scientific/readers/edf'
export { smvReader } from 'purejsimage/scientific/readers/smv'
export { sdtReader } from 'purejsimage/scientific/readers/sdt'
export { scanImageReader } from 'purejsimage/scientific/readers/scanimage'
export { h5oinaReader } from 'purejsimage/scientific/readers/h5oina'
export { philipsTiffReader } from 'purejsimage/scientific/readers/philips-tiff'
export { mghReader } from 'purejsimage/scientific/readers/mgh'
export { speReader } from 'purejsimage/scientific/readers/spe'
export { ptuReader } from 'purejsimage/scientific/readers/ptu'
export { odimH5Reader } from 'purejsimage/scientific/readers/odim-h5'
export { mat5Reader } from 'purejsimage/scientific/readers/mat5'
export { sifReader } from 'purejsimage/scientific/readers/sif'
export { afniReader } from 'purejsimage/scientific/readers/afni'
export { minc2Reader } from 'purejsimage/scientific/readers/minc2'
export { chgcarReader } from 'purejsimage/scientific/readers/chgcar'
export { xsfReader } from 'purejsimage/scientific/readers/xsf'
export { openDxReader } from 'purejsimage/scientific/readers/opendx'
export { vtiReader } from 'purejsimage/scientific/readers/vti'
export { parRecReader } from 'purejsimage/scientific/readers/par-rec'
export { ebspReader } from 'purejsimage/scientific/readers/ebsp'
export { gwyReader } from 'purejsimage/scientific/readers/gwy'
export { nanoscopeReader } from 'purejsimage/scientific/readers/nanoscope'
export { microManagerReader } from 'purejsimage/scientific/readers/micro-manager'
export { segyReader } from 'purejsimage/scientific/readers/segy'
export { n5Reader } from 'purejsimage/scientific/readers/n5'
export { neuroglancerReader } from 'purejsimage/scientific/readers/neuroglancer'
export { dvReader } from 'purejsimage/scientific/readers/dv'
export { evt3Reader } from 'purejsimage/scientific/readers/evt3'
export { pds3Reader } from 'purejsimage/scientific/readers/pds3'
export { grib2Reader } from 'purejsimage/scientific/readers/grib2'
export { vicarReader } from 'purejsimage/scientific/readers/vicar'
export { dsn6Reader } from 'purejsimage/scientific/readers/dsn6'
export { nidReader } from 'purejsimage/scientific/readers/nid'
export { jpkReader } from 'purejsimage/scientific/readers/jpk'
export { zarrReader } from 'purejsimage/scientific/readers/zarr'
export { metroproReader } from 'purejsimage/scientific/readers/metropro'
export { mar345Reader } from 'purejsimage/scientific/readers/mar345'
export { sfrmReader } from 'purejsimage/scientific/readers/sfrm'
export { isis3Reader } from 'purejsimage/scientific/readers/isis3'
export { nexradLevel2Reader } from 'purejsimage/scientific/readers/nexrad-level2'
export { oirReader } from 'purejsimage/scientific/readers/oir'
export { eerReader } from 'purejsimage/scientific/readers/eer'
export { sentinel1Reader } from 'purejsimage/scientific/readers/sentinel1'
export { ventanaReader } from 'purejsimage/scientific/readers/ventana'
export { miraxReader } from 'purejsimage/scientific/readers/mirax'
export { wdfReader } from 'purejsimage/scientific/readers/wdf'
export { empadReader } from 'purejsimage/scientific/readers/empad'
export { gaussianCubeReader } from 'purejsimage/scientific/readers/gaussian-cube'
export { bcfReader } from 'purejsimage/scientific/readers/bcf'
export { createZspyReader, zspyReader } from 'purejsimage/scientific/readers/zspy'
export { delmicReader } from 'purejsimage/scientific/readers/delmic'
export { hspyReader } from 'purejsimage/scientific/readers/hspy'
export { matReader } from 'purejsimage/scientific/readers/mat'
export { bdvReader } from 'purejsimage/scientific/readers/bdv'
export { openHdf5File, hdf5Reader } from 'purejsimage/scientific/readers/hdf5'
export { npzReader } from 'purejsimage/scientific/readers/npz'
export { imsReader } from 'purejsimage/scientific/readers/ims'
export { lifReader } from 'purejsimage/scientific/readers/lif'
export { nd2Reader } from 'purejsimage/scientific/readers/nd2'
export { cziReader } from 'purejsimage/scientific/readers/czi'
export { createNetcdf4Reader, netcdf4Reader } from 'purejsimage/scientific/readers/netcdf4'
export { nexusReader } from 'purejsimage/scientific/readers/nexus'
export { ndpiReader } from 'purejsimage/scientific/readers/ndpi'
export { blockfileReader, createBlockfileReader } from 'purejsimage/scientific/readers/blockfile'
export { createMibReader, mibReader } from 'purejsimage/scientific/readers/mib'
export { createEbsdTextReader, ebsdTextReader } from 'purejsimage/scientific/readers/ebsd-text'
export { minc1Reader } from 'purejsimage/scientific/readers/minc1'
export { arinaReader } from 'purejsimage/scientific/readers/arina'
export { grib1Reader } from 'purejsimage/scientific/readers/grib1'
export { datxReader } from 'purejsimage/scientific/readers/datx'
export { lextReader } from 'purejsimage/scientific/readers/lext'
export { opdxReader } from 'purejsimage/scientific/readers/opdx'
export { jobinYvonReader } from 'purejsimage/scientific/readers/jobin-yvon'
export { trivistaReader } from 'purejsimage/scientific/readers/trivista'
export { spxReader } from 'purejsimage/scientific/readers/spx'
export { elidReader } from 'purejsimage/scientific/readers/elid'
export { semperReader } from 'purejsimage/scientific/readers/semper'
export { tvipsReader } from 'purejsimage/scientific/readers/tvips'
export { hamamatsuImgReader } from 'purejsimage/scientific/readers/hamamatsu-img'
export { kcdReader } from 'purejsimage/scientific/readers/kcd'
export { geDetectorReader } from 'purejsimage/scientific/readers/ge-detector'
export { fit2dReader } from 'purejsimage/scientific/readers/fit2d'
export { fit2dMaskReader } from 'purejsimage/scientific/readers/fit2d-mask'
export { mpaReader } from 'purejsimage/scientific/readers/mpa'
export { pantaRheiReader } from 'purejsimage/scientific/readers/panta-rhei'
export { al3dReader } from 'purejsimage/scientific/readers/al3d'
export { bcrfReader } from 'purejsimage/scientific/readers/bcrf'
export { frtReader } from 'purejsimage/scientific/readers/frt'
export { mdtReader } from 'purejsimage/scientific/readers/mdt'
export { miReader } from 'purejsimage/scientific/readers/mi'
export { opdReader } from 'purejsimage/scientific/readers/opd'
export { pluReader } from 'purejsimage/scientific/readers/plu'
export { pluxReader } from 'purejsimage/scientific/readers/plux'
export { vkReader } from 'purejsimage/scientific/readers/vk'
export { sdfReader } from 'purejsimage/scientific/readers/sdf'
export { createTiaSerReader, tiaSerReader } from 'purejsimage/scientific/readers/tia-ser'
export type { TiaSerReaderLimits, TiaSerReaderOptions } from 'purejsimage/scientific/readers/tia-ser'
export { createTiaEmiReader, tiaEmiReader } from 'purejsimage/scientific/readers/tia-emi'
export type { TiaEmiReaderLimits, TiaEmiReaderOptions } from 'purejsimage/scientific/readers/tia-emi'
export { createNcemEmdReader, ncemEmdReader } from 'purejsimage/scientific/readers/ncem-emd'
export type { NcemEmdReaderOptions } from 'purejsimage/scientific/readers/ncem-emd'
export { createVeloxEmdReader, veloxEmdReader } from 'purejsimage/scientific/readers/velox-emd'
export type { VeloxEmdReaderLimits, VeloxEmdReaderOptions } from 'purejsimage/scientific/readers/velox-emd'
export { enviReader } from 'purejsimage/scientific/readers/envi'
export { fitsReader } from 'purejsimage/scientific/readers/fits'
export { asdfReader } from 'purejsimage/scientific/readers/asdf'
export { xisfReader } from 'purejsimage/scientific/readers/xisf'
export { astroZarrReader } from 'purejsimage/scientific/readers/astro-zarr'
export { encodeAsdf } from 'purejsimage/scientific/writers/asdf'
export { encodeXisf } from 'purejsimage/scientific/writers/xisf'
export { encodeFits, writeFits } from 'purejsimage/scientific/writers/fits'
export { preflightOmeZarrStack, writeOmeZarrStack, type OmeZarrSink } from 'purejsimage/scientific/writers/ome-zarr'
export { createOmeZarrDirectorySink } from 'purejsimage/scientific/writers/ome-zarr/node'
export { fitsTileDecoders, openXradioImage, astroPlane, asAstroSource, createCelestialWcs, reprojectSky, mosaicSky, registerStars, stackFrames, aperturePhotometry, fitsSpectralCube, spectralMoments, luptonRgb, openSer, projectHips } from 'purejsimage/scientific/astronomy'
export { createFitsTanProjection } from 'purejsimage/scientific/fits-tan'
export { mrcReader } from 'purejsimage/scientific/readers/mrc'
export { jpegReader } from 'purejsimage/scientific/readers/jpeg'
export { pngReader } from 'purejsimage/scientific/readers/png'
export { webpReader } from 'purejsimage/scientific/readers/webp'
export { bmpReader } from 'purejsimage/scientific/readers/bmp'
export { jp2Reader } from 'purejsimage/scientific/readers/jp2'
export { createTiffReader, tiffReader } from 'purejsimage/scientific/readers/tiff'
export {
  feiSemTiffCalibrationProfile,
  zeissSemTiffCalibrationProfile,
} from 'purejsimage/tiff'
export type { TiffReaderOptions } from 'purejsimage/scientific/readers/tiff'
export * as allScientificReaders from 'purejsimage/scientific/readers/all'
import { createExtensionHost } from 'purejsimage/extensions'
import { createOperationDefinition, createOperationProvider, createValueTypeDefinition } from 'purejsimage/operations'
import { analysisGaussianBlurOperationId, createAnalysisController, createBuiltInAnalysisBundle, createNormalizedDifferencePlan, createRasterTargetGridPlan, hashAnalysisGraph, normalizeRoi, summarizeResult } from 'purejsimage/analysis'
import type { AnalysisGraph, AnalysisProjectV1, NumericRasterGrid, RasterCoordinateTransformDescriptor, Roi } from 'purejsimage/analysis'
export { createFourDStemAnalysisBundle, fourDStemOperationParameters, scanDiffractionReductionOperationId, virtualDetectorMapOperationId } from 'purejsimage/analysis/4d-stem'
export type { DetectorRoi, FourDStemAxisRoles, NavigationRoi } from 'purejsimage/analysis/4d-stem'
export { createMeasurementBundle, openMeasurement, parseMeasurementRequest, verifyMeasurement } from 'purejsimage/analysis/measurements'
export type { MeasurementPlan, MeasurementRequest, MeasurementSession } from 'purejsimage/analysis/measurements'
export { openMeasurementFile, readMeasurementDirectory, writeMeasurementDirectory } from 'purejsimage/analysis/measurements/node'
import { canonicalTileKey, createTileRuntime } from 'purejsimage/analysis/runtime'
import type { TileRequest, TileSource } from 'purejsimage/analysis/runtime'
import { createAnalysisResultValueTypeRegistry, validateScalarResult } from 'purejsimage/analysis/results'
import { createRoiLineSamplingPlan, createRoiMask, createRoiValueTypeRegistry } from 'purejsimage/analysis/roi'
import { computeAnalysisProjectHashes, normalizeAnalysisProjectV1, validateAnalysisProjectV1 } from 'purejsimage/analysis/project'
import { getImageSourceIdentity } from 'purejsimage/scientific'
export { rasterToPixels } from 'purejsimage/scientific'
export { omeTiffReader } from 'purejsimage/scientific/readers/ome-tiff'
export { createOmeZarrReader, omeZarrReader } from 'purejsimage/scientific/readers/ome-zarr'
export { createOmeZarrHttpContext, createScientificFileContext } from 'purejsimage/scientific/browser'
export { createScientificPathContext } from 'purejsimage/scientific/node'
export { openAperioSvs } from 'purejsimage/pathology'
export { HttpRangeSource } from 'purejsimage/sources/http-range'
export { createEvidenceSession, explainImage, instrumentImageSource } from 'purejsimage/evidence'
import { explainImage } from 'purejsimage/evidence'
export type { EvidenceContext, ExecutionEvidenceReport, ImageExecutionPlanDescription } from 'purejsimage/evidence'
export { computeAnalysisProjectHashes, normalizeAnalysisProjectV1, validateAnalysisProjectV1 }
export type { AnalysisProjectV1 }

const nodeOptions: NodeImageLibraryOptions = { temporaryFiles: true }
const nodeImages = createImageLibrary([pngCodec, jpegxlCodec], nodeOptions)
const browserImages = createBrowserImageLibrary([pngCodec, jpegxlCodec])
export const recovery = createBrowserImageLibrary([createPngCodec({ invalidPaletteIndex: 'opaque-black', maxExtraInflatedBytes: 4 })])
export const limitedAnimation = (data: Uint8Array) =>
  recovery.open(data, { animated: true, limits: { maxAnimationPixels: 10_000_000 } })
export const inspectJpegXlInput = (input: Uint8Array): Promise<JpegXlInspection> =>
  inspectJpegXl(input)
export const jpegXlNativePipeline = async (input: Uint8Array) =>
  (await nodeImages.open(input, { colorOutput: 'preserve' })).crop({ x: 0, y: 0, width: 1, height: 1 }).resize({ width: 2, height: 2 }).jpegxl().toBuffer()
export const jpegXlHdrRgbaDisplayPipeline = async (hdrRgbaJxl: Uint8Array) =>
  (await browserImages.open(hdrRgbaJxl, { colorOutput: 'srgb', hdrOutput: 'tone-map-srgb', alphaOutput: 'straight' })).autoOrient().resize({ width: 320 }).png().toUint8Array()
export const jpegXlPrecisionPlan = async (input: Uint8Array) =>
  explainImage((await nodeImages.open(input)).jpegxl())
export const webImages = createImageLibrary(allWebCodecs)
export const distort = async (input: Uint8Array) =>
  (await webImages.open(input)).warp(affine([1,0,0,1],{dx:2})).warp(skew({x:5})).warp(fisheye())
    .warp(displace({width:1,height:1,format:'gray8',data:Uint8Array.of(128)})).png().toUint8Array()
export const makeCanvas = async () => {
  const canvas = webImages.create({width:32,height:32,background:'#884422'})
    .warp(extend({left:2})).warp(border(1)).ensureAlpha().composite(roundedMask({radius:3}))
  const cropped = (await trim(canvas)).image
  const result = await cropped.flatten().png().toBuffer({ resolveWithObject: true })
  const bytes: Uint8Array = await cropped.removeAlpha().png().toBuffer({ resolveWithObject: false })
  return [result.info.width, result.data, bytes, await toBase64(cropped.png()), await toDataURL(cropped.extractChannel('alpha').png())]
}
export const analyze = async (input: Uint8Array) => {
  const image = (await webImages.open(input)).filter(adjust({ gamma: 2, contrast: 0.1 }))
  const result = await stats(image, {colors:4})
  const normalized = await normalize(image, {mode:'luma', lower:1, upper:99})
  return [result.channels[0]?.mean, (await histogram(image)).luma, await palette(image),
    await (await otsu(normalized)).png().toUint8Array()]
}
export const cleanup = async (input: Uint8Array, filter: ImageFilter = median()) =>
  (await webImages.open(input)).filter(filter).filter(erode()).filter(dilate())
    .filter(convolve({width:3,height:1,kernel:[1,2,1]})).png().toUint8Array()
export const roundedAvatar = async (input: Uint8Array, stencil: Uint8Array) => {
  const photo = await webImages.open(input, { limits: { maxWebpHuffmanBytes: 2 * 1024 * 1024 } })
  const pixels = await photo.toRaw({ format: 'rgba8' })
  const matte = await (await webImages.open(stencil)).toRaw({ format: 'rgba8' })
  mask(pixels, matte, { channel: 'luminance' })
  return roundCorners(pixels, { radius: { topLeft: 8, bottomRight: 12 } })
}
const science = createScientificLibrary({ readers: [gsfReader] })
export type GeoConsumerContracts = {
  readonly dataset: GeoRasterDataset
  readonly descriptor: GeoRasterDescriptor
  readonly view: GeoRasterView
  readonly spatialReference: GeoSpatialReference
  readonly targetGrid: GeoTargetGrid
  readonly transformProvider: GeoCoordinateTransformProvider
  readonly reprojectRead: GeoReprojectReadRequest
  readonly exactIntegerNoData: GeoExactIntegerNoData
  readonly reprojectionNoData: GeoReprojectionNoData
}
export { adaptScientificDatasetToGeo, createGeoGridGeometry, geoSpatialReferenceToScientific }
export const geoReaderCount = geoReaders.length
export const geoTiffReaderId = geoTiffReader.descriptor.id
export const geoZarrReaderId = geoZarrReader.descriptor.id
export const geoNetCdfReaderId = geoNetCdfReader.descriptor.id
export const geoNetCdf4ReaderId = geoNetCdf4Reader.descriptor.id
export { openGeoZarrDirectory, openGeoZarrHttp, openGeoZarrObjectStore }
export { surferReader, grassAsciiReader, gxfReader, isgReader, levellerReader, terragenReader, jdemReader, rmfReader, hfaReader, bagReader, nitfReader, pcidskReader, bsbReader, renderBsbRgba, ehdrReader, ersReader, lanReader, pcrasterReader, lcpReader, nwtGrcReader, nwtGrdReader, irisReader, usgsDemReader, dtedReader, sentinel2Reader, landsatReader, bynReader, gtxReader, ntv2Reader }
export { esriAsciiGridReader, geoEnviReader, openWorldFileHttp, openWorldFilePath, srtmHgtReader, worldFileReader }
export type { GeoZarrDocument, GeoZarrStructuralReport }
export type GeoNetCdfConsumerContracts = {
  readonly limits: GeoNetCdfReaderLimits
  readonly mapping: CfGridMappingDefinition
}
export const geoZarrConventionCount = geoZarrConventionRegistry.length
export type GeoZarrConsumerMetadata = GeoZarrConventionMetadata
export const parseGeoZarrConsumerMetadata = parseGeoZarrConventionMetadata
const geoConsumerCrs: GeoSpatialReference = {
  schemaVersion: 1,
  coordinateSystemType: 'projected',
  authority: 'EPSG', code: 32618, name: 'WGS 84 / UTM zone 18N',
  formalAxes: [],
  applicationAxes: { x: { name: 'easting' }, y: { name: 'northing' } },
  evidence: [], state: 'complete', diagnostics: [],
}
export const geoConsumerTargetGrid = proposeGeoTargetGrid({
  crs: geoConsumerCrs,
  bounds: { minX: 0, minY: 0, maxX: 2, maxY: 2 },
  width: 2, height: 2, origin: 'upper-left', pixelRegistration: 'pixel-is-area',
  sampleType: 'float32', noData: { kind: 'nan' },
  bandLayout: { componentCount: 1, layout: 'interleaved', sourceBands: [0] },
})
export const geoConsumerTargetGridKey = canonicalizeGeoTargetGrid(geoConsumerTargetGrid)
export const geoNormalizedDifference = createGeoNormalizedDifferencePlan(
  { name: 'red', valueMode: 'raw' },
  { name: 'nir', valueMode: 'raw' },
)
const extensionReader: ScientificReader = {
  descriptor: {
    id: 'example.science/readers/cube',
    version: '1.0.0',
    format: 'Example cube',
    extensions: ['cube'],
    mediaTypes: ['application/x-example-cube'],
    capabilities: {},
  },
  probe: async () => ({ confidence: 0 }),
  open: async () => { throw new Error('compile-only reader') },
}
const extensionValue = createValueTypeDefinition({
  descriptor: { id: 'example.science.data.cube', version: 1, title: 'Example cube' },
})
const extensionOperation = createOperationDefinition({
  descriptor: {
    id: 'example.science.analysis.mean', version: 1, title: 'Mean', category: 'analysis', tags: [],
    inputs: [{ name: 'cube', valueType: { id: 'example.science.data.cube', version: 1 } }],
    outputs: [],
    parameters: { type: 'object', properties: {}, closed: true },
    execution: 'reduction', reproducibility: { class: 'backend-stable' },
  },
})
const extensionProvider = createOperationProvider({
  descriptor: {
    id: 'example.science.reference', version: 1, kind: 'reference', buildFingerprint: 'example-1',
  },
  prepare: async () => [],
})
const extensionHost = createExtensionHost({
  extensions: [{
    descriptor: { id: 'example.science', version: 1, apiVersion: 1 },
    readers: [extensionReader], valueTypes: [extensionValue], operations: [extensionOperation],
    providers: [extensionProvider],
  }],
})
export const extensionCapabilities = extensionHost.manifest
export const analysisValueTypes = createAnalysisResultValueTypeRegistry().capabilitySnapshot.valueTypes
export const scalarSummary = summarizeResult(validateScalarResult({
  kind: 'scalar', valueType: 'purejsimage.result.scalar', value: 12, nanPolicy: 'forbid', unit: 'K',
}))
const emptyGraph: AnalysisGraph = { schemaVersion: 1, inputs: [], nodes: [], outputs: [] }
export const analysisController = createAnalysisController({
  operations: extensionHost.operations,
  valueTypes: extensionHost.valueTypes,
  providers: extensionHost.providers,
  library: { version: '0.9.0', buildFingerprint: 'consumer-build' },
})
export const emptyGraphHash = hashAnalysisGraph(emptyGraph)
export const emptyWorkspace = analysisController.createWorkspace(emptyGraph)
const rasterGrid: NumericRasterGrid = {
  schemaVersion: 1,
  crs: 'EPSG:32616',
  width: 2,
  height: 2,
  affine: [1, 0, 0, 0, -1, 2],
  pixelInterpretation: 'area',
  extent: [0, 0, 2, 2],
  sampleType: 'float32',
  noData: { kind: 'nan' },
  resampling: 'bilinear',
}
const rasterTransform: RasterCoordinateTransformDescriptor = {
  id: 'consumer.transform',
  version: '1',
  accuracy: { kind: 'exact' },
}
export const normalizedDifference = createNormalizedDifferencePlan(
  { name: 'nir', valueMode: 'scaled', scale: 0.0001, offset: 0 },
  { name: 'red', valueMode: 'scaled', scale: 0.0001, offset: 0 },
)
export const targetGridPlan = createRasterTargetGridPlan({
  sourceGrid: rasterGrid,
  targetGrid: { ...rasterGrid, crs: 'EPSG:4326' },
  transform: rasterTransform,
})
export const memoryIdentity = getImageSourceIdentity(new MemorySource(Uint8Array.of(1)))
const tileRequest: TileRequest = {
  address: {
    cacheClass: 'source', namespace: 'consumer',
    dataset: {
      semantic: { kind: 'session-dataset', id: 'consumer' },
      generation: 0, sessionId: 'consumer-session',
    },
    displayAxes: ['x', 'y'], fixedIndices: [], resolutionLevel: 0,
    x: 0, y: 0, width: 1, height: 1,
  },
  priority: 'visible', signal: new AbortController().signal,
}
const tileSource: TileSource = {
  tileKey: canonicalTileKey,
  estimate: () => ({
    outputRetainedBytes: 1, peakWorkingBytes: 1, retainedAuxiliaryBytes: 0,
  }),
  readTile: async () => ({
    tile: {
      x: 0, y: 0, width: 1, height: 1, sampleType: 'uint8', componentCount: 1,
      layout: 'interleaved', rowStrideElements: 1, data: Uint8Array.of(1), release() {},
    },
  }),
}
export const tileRuntime = createTileRuntime({ limits: { maxCacheBytes: 1024 } })
export const tileRead = tileRuntime.request(tileSource, tileRequest)
const roiDatasetDescriptor = {
  schemaVersion: 1 as const,
  axes: [
    { id: 'x', kind: 'space' as const, length: 4, coordinates: { type: 'index' as const } },
    { id: 'y', kind: 'space' as const, length: 3, coordinates: { type: 'index' as const } },
  ],
  sampleType: 'uint8' as const,
  components: [{ id: 'value', kind: 'scalar' as const }],
  capabilities: {
    regionReads: true,
    resolutionLevels: false,
    planeReads: { kind: 'any-axis-pair' },
  },
}
const normalizedRoiDataset = normalizeScientificDatasetDescriptor(roiDatasetDescriptor)
const spectrumDescriptor = normalizeScientificDatasetDescriptor({
  schemaVersion: 1,
  axes: [{
    id: 'energy', kind: 'spectral', length: 4,
    unit: 'eV', coordinates: { type: 'linear', origin: 100, step: 0.5 },
  }],
  sampleType: 'uint16',
  components: [{ id: 'intensity', kind: 'intensity', unit: 'counts' }],
  capabilities: {
    regionReads: true, resolutionLevels: false, planeReads: { kind: 'none' },
    seriesReads: { kind: 'axes', axes: ['energy'] },
  },
})
const spectrumRequest = {
  axisId: 'energy', fixedIndices: [], start: 1, length: 2,
} satisfies ScientificSeriesReadRequest
export const normalizedSpectrumRequest = normalizeScientificSeriesReadRequest(
  spectrumDescriptor,
  spectrumRequest,
)
export const builtInAnalysis = createBuiltInAnalysisBundle({
  descriptor: normalizedRoiDataset, runtime: tileRuntime, tileWidth: 2, tileHeight: 2,
})
export const gaussianDescription = builtInAnalysis.operations.get(analysisGaussianBlurOperationId, 1)?.descriptor
export const polygonRoi: Roi = normalizeRoi({
  schemaVersion: 1, id: 'selection', axisIds: ['x', 'y'], fixedIndices: [],
  coordinateSpace: 'pixel',
  geometry: { kind: 'polygon', points: [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 1, y: 2 }] },
}, normalizedRoiDataset)
export const roiValues = createRoiValueTypeRegistry(normalizedRoiDataset).capabilitySnapshot
export const roiMask = createRoiMask(polygonRoi, normalizedRoiDataset, {
  plane: { width: 4, height: 3 }, tile: { x: 0, y: 0, width: 2, height: 2 },
})
export const roiLine = createRoiLineSamplingPlan(normalizeRoi({
  ...polygonRoi,
  id: 'line',
  geometry: { kind: 'line-segment', start: { x: 0.5, y: 0.5 }, end: { x: 2.5, y: 0.5 } },
}, normalizedRoiDataset), normalizedRoiDataset, {
  spacing: 1, spacingSpace: 'pixel', interpolation: 'bilinear',
})

export const encodeNode = async (input: Uint8Array): Promise<Uint8Array> =>
  (await nodeImages.open(input)).png().toBuffer()
export const encodeBrowser = async (input: Uint8Array): Promise<Uint8Array> =>
  (await browserImages.open(input)).png().toUint8Array()
export const preview = async (input: Uint8Array) =>
  createPlaceholder((await webImages.open(input)).autoOrient())
export const compare = async (input: Uint8Array, previous: string): Promise<number> =>
  hammingDistance(previous, await perceptualHash((await webImages.open(input)).autoOrient()))
export const firstPixel = async (input: Uint8Array) =>
  intToRGBA(getPixelColor(await (await webImages.open(input)).toRaw({ format: 'rgba8' }), 0, 0))
export const credit = async (input: Uint8Array) =>
  keepPhotoCredits(await webImages.open(input), ['copyright']).jpeg().toBuffer()
export const icon = (source: string) => {
  const pixels = rasterizeSvg(source)
  return browserImages.fromRaw(pixels.data, pixels).png().toUint8Array()
}
export const canvasAnimation = (frame: ImageData) =>
  encodePngAnimation([{ data: frame.data, durationMs: 100 }], {
    width: frame.width, height: frame.height, frameCount: 1,
  })
export const makeVariants = async (input: Uint8Array): Promise<{ small: Uint8Array, streamed: undefined }> => {
  const image = await browserImages.open(input)
  await explainVariants(image, { small: { width: 64, format: 'png' } })
  return variants(image, {
    small: { width: 64, format: 'png' },
    streamed: { width: 128, format: 'png', sink: new BufferSink() },
  })
}
export const boundedThumbnail = async (input: Uint8Array): Promise<Uint8Array> => {
  const image = (await webImages.open(input)).resize({ width: 640 }).jpeg()
  const budget = { maxWorkingBytes: 64 * 1024 * 1024 }
  if (!(await explainImage(image, budget)).workingMemory?.fits) throw new Error('Too large')
  return encodeWithBudget(image, budget)
}
export const pixels = async (rgba: Uint8Array, canvas: HTMLCanvasElement): Promise<ImageData> => {
  const image = webImages.fromRaw(rgba, { width: 1, height: 1, format: 'rgba8' })
  const result: import('purejsimage').RawPixels = await image.toRaw()
  if (result.format === 'rgba8') console.log(result.data.byteLength)
  const browser = createBrowserImageLibrary([])
  return browser.fromImageData(await browser.fromCanvas(canvas).toImageData()).toImageData()
}
export const smartThumbnail = async (input: Uint8Array): Promise<Uint8Array> => {
  const image = await webImages.open(input)
  const crop = await smartCrop(image, { width: 128, height: 128 })
  if ((await trimTransparent(image)).empty) throw new Error('Empty')
  return crop.image.png({quantize:{ colors: 64, dither: 0.5 }}).toBuffer()
}
export const mmsAttachment = async (input: Uint8Array): Promise<Uint8Array> => {
  const image = (await webImages.open(input)).resize({ width: 1024 }).jpeg()
  return (await encodeToSize(image, { maxBytes: 500_000 })).data
}
export const collected: Uint8Array = new BufferSink().toBuffer()
export const nativeTile = rasterBlockToNumericTile({
  x: 0,
  y: 0,
  width: 1,
  height: 1,
  stride: 2,
  format: { sampleType: 'uint16', channels: 1, planar: false },
  data: Uint8Array.of(0, 1),
})
export const openScientific = async () => {
  const document = await science.open({
    primary: {
      id: 'surface',
      source: new MemorySource(encodeGsf({ width: 1, height: 1, values: [1] })),
    },
  })
  const summaries = document.datasets
  const dataset = await document.openDataset(summaries[0]?.id ?? 'surface')
  return { summaries, dataset }
}
`,
  )
  await writeFile(
    join(consumerDirectory, 'text.ts'),
    `import { createImageLibrary } from 'purejsimage/browser'
import { pngCodec } from 'purejsimage/codecs/png'
import { loadFont, measureText, type TextFont } from 'purejsimage/text'
export async function caption(fontBytes: ArrayBuffer, imageBytes: Uint8Array) {
  const font: TextFont = loadFont(fontBytes)
  const image = await createImageLibrary([pngCodec]).open(imageBytes)
  const { width } = measureText('Caption', { font, size: 32 })
  return image.text('Caption', { font, size: 32, maxWidth: width }).png().toUint8Array()
}
`,
  )
  await writeFile(
    join(consumerDirectory, 'hdr.ts'),
    `import { assembleGainMapJpeg, inspectGainMapImage, normalizeGainMapMetadata, openGainMapImage } from 'purejsimage/hdr'
import type { GainMapComponentPreview, GainMapMetadata, GainMapProbeInspection, OpenedGainMapImage } from 'purejsimage/hdr'

export { inspectGainMapImage, normalizeGainMapMetadata, openGainMapImage }
export type { GainMapComponentPreview, GainMapMetadata, GainMapProbeInspection, OpenedGainMapImage }

export const exerciseHdrTypes = async (input: Uint8Array): Promise<Readonly<{
  originalBase: Uint8Array
  originalGainMap: Uint8Array
  preview: GainMapComponentPreview
  jpeg: Uint8Array
  avif: Uint8Array
  renderedBytes: number
}>> => {
  await inspectGainMapImage(input)
  const image = await openGainMapImage(input)
  try {
    const transformed = image.autoOrient().crop({ x: 0, y: 0, width: 1, height: 1 })
    const [originalBase, originalGainMap, preview] = await Promise.all([
      transformed.extractOriginalBase(),
      transformed.extractOriginalGainMap(),
      transformed.previewTransformedComponents(),
    ])
    let renderedBytes = 0
    for await (const block of transformed.render({ displayBoost: 4 })) {
      renderedBytes += block.data.byteLength
      block.release?.()
    }
    const jpeg = await transformed.jpeg({ metadataMode: 'dual' })
    const avif = await transformed.avif()
    await assembleGainMapJpeg({
      baseJpeg: originalBase,
      gainMapJpeg: originalGainMap,
      metadata: image.inspection().metadata,
    })
    return { originalBase, originalGainMap, preview, jpeg, avif, renderedBytes }
  } finally {
    image.close()
  }
}

export const browserHdrDownload = async (file: File): Promise<Blob> => {
  const image = await openGainMapImage(file)
  try {
    const bytes = await image.jpeg({ metadataMode: 'dual' })
    const copy = new ArrayBuffer(bytes.byteLength)
    new Uint8Array(copy).set(bytes)
    return new Blob([copy], { type: 'image/jpeg' })
  } finally {
    image.close()
  }
}
`,
  )
  await writeFile(
    join(consumerDirectory, 'hdr-node.ts'),
    `import { readFile, writeFile } from 'node:fs/promises'
import { openGainMapImage } from 'purejsimage/hdr'

export const transformHdrFile = async (input: string, output: string): Promise<void> => {
  const image = await openGainMapImage(new Uint8Array(await readFile(input)))
  try {
    await writeFile(output, await image.resize({ width: 1200, height: 800 }).jpeg())
  } finally {
    image.close()
  }
}
`,
  )
  await writeFile(
    join(consumerDirectory, 'jpegxl-codec.ts'),
    `import { jpegxlCodec } from 'purejsimage/codecs/jpegxl'
export const jpegXlCodecFormat = jpegxlCodec.format
export const jpegXlEncoderFormats = jpegxlCodec.encoderPixelFormats
`,
  )
  await writeFile(
    join(consumerDirectory, 'jpegxl-display.ts'),
    await readFile('examples/jpegxl-display.ts', 'utf8'),
  )
  await writeFile(
    join(consumerDirectory, 'jpegxl-m5.ts'),
    `import { createImageLibrary } from 'purejsimage'
import { jpegxlCodec } from 'purejsimage/codecs/jpegxl'
import { pngCodec } from 'purejsimage/codecs/png'
const images = createImageLibrary([jpegxlCodec, pngCodec])
export async function native(input: Uint8Array): Promise<Uint8Array> {
  return (await images.open(input)).jpegxl({effort:7,maxWorkingBytes:268435456,maxOutputBytes:134217728}).toUint8Array()
}

export async function slowJpegXl(input: Uint8Array): Promise<Uint8Array> {
  return (await images.open(input)).jpegxl({mode:'lossy',distance:3,effort:9}).toUint8Array()
}
export async function hlgStorage(input: Uint8Array): Promise<Uint8Array> {
  return (await images.open(input)).convertPixelFormat({format:'rgb16'}).jpegxl().toUint8Array()
}
export async function grayAlpha(input: Uint8Array): Promise<Uint8Array> {
  return (await images.open(input)).jpegxl().toUint8Array()
}
export async function straighten(input: Uint8Array): Promise<Uint8Array> {
  return (await images.open(input,{alphaOutput:'straight'})).convertPixelFormat({format:'rgba16'}).png().toUint8Array()
}
export async function sourceProfile(input: Uint8Array): Promise<Uint8Array> {
  return (await images.open(input,{colorOutput:'preserve'})).autoOrient().keepIcc().png().toUint8Array()
}
`,
  )
  await writeFile(
    join(consumerDirectory, 'jpegxl-specialized.ts'),
    `import { inspectJpegReconstructionEligibility, inspectJpegXl, reconstructJpegFromJpegXl, transcodeJpegToJpegXl } from 'purejsimage/jpegxl'
import type { JpegReconstructionEligibility, JpegTranscodeResult, JpegXlInspection, TranscodeJpegToJpegXlOptions } from 'purejsimage/jpegxl'

export const inspectJpegXlInput = (input: Uint8Array): Promise<JpegXlInspection> => inspectJpegXl(input)
export const inspectJpegInput = (input: Uint8Array): Promise<JpegReconstructionEligibility> =>
  inspectJpegReconstructionEligibility(input)
export const transcodeJpeg = (
  input: Uint8Array,
  options: Readonly<TranscodeJpegToJpegXlOptions> = { reconstruction: 'required' },
): Promise<JpegTranscodeResult> => transcodeJpegToJpegXl(input, options)
export const reconstructJpeg = (input: Uint8Array): Promise<Uint8Array> =>
  reconstructJpegFromJpegXl(input)
`,
  )

  for (const name of [
    'runtime.ts',
    'browser.ts',
    'worker.ts',
    'private-import.ts',
    'browser-node-import.ts',
    'import-effects.ts',
    'geo-showcase.ts',
    'geo-showcase-worker.ts',
  ]) {
    await copyFile(join(fixtureRoot, name), join(consumerDirectory, name))
  }
  const cogFixture = await readFile(
    join(repositoryRoot, 'tests/fixtures/cog/subifd-deflate-rotated.tif'),
  )
  await writeFile(
    join(consumerDirectory, 'geo-showcase-data.ts'),
    `export const cogFixtureBytes = Uint8Array.from(${JSON.stringify([...cogFixture])})\n`,
  )
  await writeFile(
    join(consumerDirectory, 'geo-showcase-runner.ts'),
    `import { runGeoConsumerProof } from './geo-showcase.js'\nconsole.log(JSON.stringify(await runGeoConsumerProof((step) => console.error(step))))\n`,
  )

  const demo = join(repositoryRoot, 'examples/verified-measurements')
  await mkdir(join(consumerDirectory, 'measurement'))
  for (const file of [
    'index.ts',
    'check.ts',
    'memory-zarr.ts',
    'export-stack.ts',
    'spectral-windows.ts',
    'hdf5-cache.ts',
    'raman.json',
    'eds.json',
    'ndvi.json',
  ])
    await copyFile(join(demo, file), join(consumerDirectory, 'measurement', file))
  await cp(join(repositoryRoot, 'tests/fixtures/optical'), join(consumerDirectory, 'optical'), {
    recursive: true,
  })
  for (const file of ['raman.wdf', 'bcf-map.bcf', 'channels.lif', 'signal.nxs'])
    await copyFile(
      join(repositoryRoot, 'tests/fixtures/scientific-containers', file),
      join(consumerDirectory, file),
    )
  run(
    'npm',
    ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--no-package-lock', tarball],
    consumerDirectory,
    environment,
  )
  await checkJpegXlPackageBoundary(join(consumerDirectory, 'node_modules/purejsimage/dist/codecs'))
  await buildPackedBrowser(consumerDirectory)
  await checkBrowserExports(consumerDirectory, Object.keys(packageJson.exports))
  // A dedicated worker has OffscreenCanvas but no document or HTML elements.
  await writeFile(
    join(consumerDirectory, 'tsconfig.worker.json'),
    JSON.stringify({
      extends: './tsconfig.json',
      compilerOptions: { lib: ['ES2024', 'WebWorker'] },
      include: ['browser.ts', 'worker.ts', 'measurement/index.ts', 'measurement/memory-zarr.ts'],
    }),
  )
  // Node supplies File and Blob. A shared example must not need canvas types.
  await writeFile(
    join(consumerDirectory, 'tsconfig.measurement-node.json'),
    JSON.stringify({
      extends: './tsconfig.json',
      compilerOptions: {
        lib: ['ES2024'],
        types: ['node'],
        typeRoots: [join(repositoryRoot, 'node_modules/@types')],
      },
      include: ['measurement/*.ts'],
    }),
  )
  for (const project of [
    'tsconfig.json',
    'tsconfig.worker.json',
    'tsconfig.measurement-node.json',
  ]) {
    run(
      process.execPath,
      [resolve(repositoryRoot, 'node_modules/typescript/bin/tsc'), '--project', project],
      consumerDirectory,
      environment,
    )
  }

  const browserBytes = await assertPortableBundle('browser.ts', consumerDirectory, {
    rejectHdrInputs: true,
    requiredPackageInputs: [
      /node_modules\/purejsimage\/dist\/browser-apng\.js$/u,
      /node_modules\/purejsimage\/dist\/placeholder\.js$/u,
      /node_modules\/purejsimage\/dist\/similarity\.js$/u,
      /node_modules\/purejsimage\/dist\/streams\.js$/u,
      /node_modules\/purejsimage\/dist\/drawing\.js$/u,
      /node_modules\/purejsimage\/dist\/jpeg-metadata\.js$/u,
      /node_modules\/purejsimage\/dist\/photo-metadata\.js$/u,
      /node_modules\/purejsimage\/dist\/output\.js$/u,
      /node_modules\/purejsimage\/dist\/statistics\.js$/u,
      /node_modules\/purejsimage\/dist\/geometry\.js$/u,
      /node_modules\/purejsimage\/dist\/filters\.js$/u,
      /node_modules\/purejsimage\/dist\/rgba\.js$/u,
      /node_modules\/purejsimage\/dist\/svg\/index\.js$/u,
    ],
  })
  const workerBytes = await assertPortableBundle('worker.ts', consumerDirectory)
  await assertPortableBundle('text.ts', consumerDirectory, {
    requiredPackageInputs: [/node_modules\/purejsimage\/dist\/text\/index\.js$/u],
  })
  const hdrBytes = await assertPortableBundle('hdr.ts', consumerDirectory, {
    requiredPackageInputs: [/node_modules\/purejsimage\/dist\/hdr\/index\.js$/u],
  })
  const jpegXlCodecBytes = await assertPortableBundle('jpegxl-codec.ts', consumerDirectory, {
    requiredPackageInputs: [/node_modules\/purejsimage\/dist\/codec-entries\/jpegxl\.js$/u],
  })
  const jpegXlSpecializedBytes = await assertPortableBundle(
    'jpegxl-specialized.ts',
    consumerDirectory,
    {
      requiredPackageInputs: [/node_modules\/purejsimage\/dist\/jpegxl\.js$/u],
    },
  )
  const geoWorkerBytes = await assertPortableBundle('geo-showcase-worker.ts', consumerDirectory, {
    requiredPackageInputs: [
      /node_modules\/purejsimage\/dist\/geo\/index\.js$/u,
      /node_modules\/purejsimage\/dist\/geo\/browser\.js$/u,
      /node_modules\/purejsimage\/dist\/geo\/readers\/geotiff\.js$/u,
      /node_modules\/purejsimage\/dist\/geo\/readers\/geozarr\/index\.js$/u,
    ],
    rejectPrivateGeoInputs: true,
  })
  await expectBuildFailure(
    'private-import.ts',
    consumerDirectory,
    /not exported|could not resolve/iu,
  )
  await expectBuildFailure('browser-node-import.ts', consumerDirectory, /node:|built into node/iu)

  await assertPortableBundle('measurement/index.ts', consumerDirectory)
  await assertPortableBundle('measurement/memory-zarr.ts', consumerDirectory)
  const exportStack = (...args: string[]) =>
    run(
      process.execPath,
      ['measurement/export-stack.ts', ...args, '--report'],
      consumerDirectory,
      environment,
    )
  exportStack('create', 'lif', 'channels.lif', 'Scan', 'source.zarr')
  exportStack('create', 'ome-zarr', 'source.zarr/.zgroup', 'image', 'complete.zarr')
  // Stop the local copy one chunk short. Rebind using another path in a fresh process.
  const original = join(consumerDirectory, 'complete.zarr')
  const partial = join(consumerDirectory, 'partial.zarr')
  await cp(original, partial, { recursive: true })
  const corner = '0/2/1/0/0'
  await rm(join(partial, '.zgroup'))
  await rm(join(partial, corner))
  await cp(join(consumerDirectory, 'source.zarr'), join(consumerDirectory, 'moved.zarr'), {
    recursive: true,
  })
  const resumed: unknown = JSON.parse(
    exportStack('resume', 'ome-zarr', 'moved.zarr/.zgroup', 'image', 'partial.zarr'),
  )
  if (
    !resumed ||
    typeof resumed !== 'object' ||
    !('reusedChunks' in resumed) ||
    resumed.reusedChunks !== 5
  )
    throw new Error('The packed writer did not reuse five verified chunks after moving the input')
  for (const key of ['.zgroup', 'purejsimage.json', corner]) {
    if (!(await readFile(join(original, key))).equals(await readFile(join(partial, key))))
      throw new Error(`The packed writer changed ${key} after resuming`)
  }
  run(
    process.execPath,
    ['measurement/check.ts', 'raman.wdf', 'bcf-map.bcf', 'optical'],
    consumerDirectory,
    environment,
  )
  run(
    process.execPath,
    ['measurement/spectral-windows.ts', 'raman.wdf'],
    consumerDirectory,
    environment,
  )
  run(process.execPath, ['measurement/hdf5-cache.ts', 'signal.nxs'], consumerDirectory, environment)

  const runtimeBundle = join(consumerDirectory, 'runtime.mjs')
  await build({
    absWorkingDir: consumerDirectory,
    bundle: true,
    entryPoints: ['runtime.ts'],
    format: 'esm',
    logLevel: 'silent',
    outfile: runtimeBundle,
    platform: 'node',
  })
  const runtimeOutput = run(
    process.execPath,
    [runtimeBundle],
    consumerDirectory,
    environment,
  ).trim()
  const runtimeReport: unknown = JSON.parse(runtimeOutput)
  if (
    runtimeReport === null ||
    typeof runtimeReport !== 'object' ||
    !('provider' in runtimeReport) ||
    runtimeReport.provider !== 'purejsimage.analysis.reference'
  ) {
    throw new Error(`Unexpected packed runtime report: ${runtimeOutput}`)
  }

  const geoRuntimeBundle = join(consumerDirectory, 'geo-showcase-runner.mjs')
  await build({
    absWorkingDir: consumerDirectory,
    bundle: true,
    entryPoints: ['geo-showcase-runner.ts'],
    format: 'esm',
    logLevel: 'silent',
    outfile: geoRuntimeBundle,
    platform: 'node',
  })
  const geoRuntimeOutput = run(
    process.execPath,
    [geoRuntimeBundle],
    consumerDirectory,
    environment,
  ).trim()
  const geoReport: unknown = JSON.parse(geoRuntimeOutput)
  if (
    geoReport === null ||
    typeof geoReport !== 'object' ||
    !('cog' in geoReport) ||
    geoReport.cog === null ||
    typeof geoReport.cog !== 'object' ||
    !('identityStable' in geoReport.cog) ||
    geoReport.cog.identityStable !== true ||
    !('identityChanged' in geoReport.cog) ||
    geoReport.cog.identityChanged !== true ||
    !('geozarr' in geoReport) ||
    geoReport.geozarr === null ||
    typeof geoReport.geozarr !== 'object' ||
    !('values' in geoReport.geozarr) ||
    JSON.stringify(geoReport.geozarr.values) !== '[12,13,15,16]'
  ) {
    throw new Error(`Unexpected packed Geo consumer report: ${geoRuntimeOutput}`)
  }

  const importEffectsBundle = join(consumerDirectory, 'import-effects.mjs')
  await build({
    absWorkingDir: consumerDirectory,
    bundle: true,
    entryPoints: ['import-effects.ts'],
    format: 'esm',
    logLevel: 'silent',
    outfile: importEffectsBundle,
    platform: 'node',
  })
  const importEffectsOutput = run(
    process.execPath,
    [importEffectsBundle],
    consumerDirectory,
    environment,
  ).trim()
  if (importEffectsOutput !== 'Packed imports are inert') {
    throw new Error(`Unexpected packed import-effects report: ${importEffectsOutput}`)
  }

  console.log(
    `Packed consumer OK (${files.length.toLocaleString()} files; browser ${browserBytes.toLocaleString()} bytes; worker ${workerBytes.toLocaleString()} bytes; HDR ${hdrBytes.toLocaleString()} bytes; JPEG XL codec ${jpegXlCodecBytes.toLocaleString()} bytes; JPEG XL specialized ${jpegXlSpecializedBytes.toLocaleString()} bytes; Geo worker ${geoWorkerBytes.toLocaleString()} bytes)`,
  )
} finally {
  await rm(temporaryDirectory, { force: true, recursive: true })
}

import { readFile, writeFile } from 'node:fs/promises'
import { readCapabilityManifest } from './capability-manifest.ts'

const outputPath = 'src/scientific/browser-reader-catalog.generated.ts'
const checkOnly = process.argv.includes('--check')

interface PackageExportTarget {
  readonly import?: string
  readonly default?: string
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

const packageExports = (value: unknown): Readonly<Record<string, PackageExportTarget>> => {
  if (!isRecord(value) || !isRecord(value.exports)) {
    throw new Error('package.json exports must be an object')
  }
  const exports: Record<string, PackageExportTarget> = {}
  for (const [key, target] of Object.entries(value.exports)) {
    if (!isRecord(target)) throw new Error(`Package export ${key} must be an object`)
    const imported = target.import
    const fallback = target.default
    if (imported !== undefined && typeof imported !== 'string') {
      throw new Error(`Package export ${key} import target must be a string`)
    }
    if (fallback !== undefined && typeof fallback !== 'string') {
      throw new Error(`Package export ${key} default target must be a string`)
    }
    exports[key] = {
      ...(imported === undefined ? {} : { import: imported }),
      ...(fallback === undefined ? {} : { default: fallback }),
    }
  }
  return exports
}

const manifest = await readCapabilityManifest()
const parsedPackage: unknown = JSON.parse(await readFile('package.json', 'utf8'))
const exports = packageExports(parsedPackage)

const entries = manifest.scientificReaders.map((reader) => {
  const exportKey = `./${reader.packageExport.slice('purejsimage/'.length)}`
  const target = exports[exportKey]
  const path = target?.import ?? target?.default
  if (path === undefined) throw new Error(`${reader.packageExport} is not exported by package.json`)
  const match = path.match(/^\.\/dist\/scientific\/readers\/([a-z0-9-]+)\.js$/u)
  if (match === null) {
    throw new Error(`${reader.packageExport} has an unexpected browser loader target: ${path}`)
  }
  const moduleName = match[1]
  if (moduleName === undefined) throw new Error(`Missing module name for ${reader.id}`)
  return { reader, moduleName }
})

// These signatures only shortlist modules. A reader still has to validate the file.
// Keep shared containers together so a byte signature never chooses a dialect.
const signatures: [number, number[], string[]][] = []
const add = (pattern: string | number[], readers: string[], offset = 0) => {
  const bytes = typeof pattern === 'string' ? [...new TextEncoder().encode(pattern)] : pattern
  const ids = readers.map((name) => {
    const entry = entries.find(({ moduleName }) => moduleName === name)
    if (!entry) throw new Error(`No scientific reader for signature ${name}`)
    return entry.reader.id
  })
  signatures.push([offset, bytes, ids])
}
add([147, 78, 85, 77, 80, 89], ['npy'])
add([137, 80, 78, 71, 13, 10, 26, 10], ['png'])
add([255, 216, 255], ['jpeg', 'flir', 'mirax'])
add([0, 0, 0, 12, 106, 80, 32, 32], ['jp2'])
add('WEBP', ['webp'], 8)
add('BM', ['bmp'])
add('ZISRAWFILE', ['czi'])
// EVT3 can begin with other fields such as the acquisition date.
add('% ', ['evt3'])
add('AR2V0006', ['nexrad-level2'])
add('FORMAT :', ['sfrm'])
add('Object = IsisCube', ['isis3'])
add([136, 27, 3, 111], ['metropro'])
add('GRIB', ['grib1', 'grib2'])
add('CDF', ['minc1'])
add('VCA DATA', ['opdx'])
add('PDS_VERSION_ID', ['pds3'])
add('ODL_VERSION_ID', ['pds3'])
add('OLYMPUSRAWFORMAT', ['oir'])
add('WDF1', ['wdf'])
add('Andor Technology Multi-Channel File', ['sif'])
add('MATLAB 5.0 MAT-file', ['mat5'])
add([80, 81, 84, 84, 84, 82, 0, 0], ['ptu'])
add([0, 0, 0, 1], ['mgh'])
add([73, 73, 0x97, 1], ['tia-ser'])
add([74, 75, 0, 2, 0, 0, 0, 0], ['tia-emi'])
add([0, 0, 64, 64], ['spe'], 1992)
add('Grid dim=', ['nanonis-3ds'])
add('*IDENTIFICATION', ['sdt'], 42)
add('AAMVHFSS', ['bcf'])
add('ND2 FILE SIGNATURE CHUNK NAME01!', ['nd2'], 16)
add([60, 0, 76, 0, 77, 0, 83, 0, 68, 0, 97, 0], ['lif'], 13)
add('LBLSIZE=', ['vicar'])
add(':-)', ['dsn6'])
for (const offset of [64, 128]) add('mar research', ['mar345'], offset)
add('[DataSet]', ['nid'])
add('GWYP', ['gwy'])
add('\\*File list', ['nanoscope'])
add('Gwyddion Simple Field 1.0', ['gsf'])
add(':NANONIS_VERSION:', ['nanonis-sxm'])
add('DIGITAL SURF', ['digital-surf'])
add('DSCOMPRESSED', ['digital-surf'])
add('IMGBLO', ['blockfile'])
add('ADEPT', ['ge-detector'])
add('\\$FFF_START:', ['fit2d'])
add('M\0\0\0A\0\0\0S\0\0\0K\0\0\0', ['fit2d-mask'])
add('AliconaImaging', ['al3d'])
add('f\0i\0l\0e\0f\0o\0r\0m\0a\0t\0', ['bcrf'])
add('FRTM_GLIDERV1.00', ['frt'])
add([1, 176, 147, 255], ['mdt'])
add([1, 0, 68, 105, 114, 101, 99, 116, 111, 114, 121], ['opd'])
add('fileType      Image', ['mi'])
for (const magic of ['VK3_', 'VK4_', 'VK6']) add(magic, ['vk'])
for (const magic of ['aISO-1.0', 'bISO-1.0']) add(magic, ['sdf'])
add('MQ1,', ['mib'])
add('XISF0100', ['xisf'])
add('#ASDF ', ['asdf'])
add('SIMPLE  =', ['fits'])
add('NRRD000', ['nrrd'])
add('DICM', ['dicom'], 128)
add('MAP ', ['mrc'], 208)
add('n+1', ['nifti'], 344)
add('n+2', ['nifti'], 4)
add([31, 139, 8], ['nifti', 'fits', 'mgh'])
add([80, 75, 3, 4], ['npz', 'x3p', 'ome-zarr', 'zspy', 'velox-emd', 'panta-rhei', 'plux'])
const tiff = [
  'lext',
  'eer',
  'ventana',
  'jpk',
  'micro-manager',
  'philips-tiff',
  'scanimage',
  'lsm',
  'scn',
  'tiff',
  'ome-tiff',
  'aperio-svs',
  'ndpi',
]
for (const version of [42, 43]) {
  add([73, 73, version, 0], tiff)
  add([77, 77, 0, version], tiff)
}
const hdf5 = [
  'arina',
  'datx',
  'minc2',
  'odim-h5',
  'h5oina',
  'eiger',
  'hdf5',
  'bdv',
  'ncem-emd',
  'velox-emd',
  'ims',
  'netcdf4',
  'nexus',
  'hspy',
  'delmic',
  'mat',
]
for (const offset of [0, 512, 1024]) add([137, 72, 68, 70, 13, 10, 26, 10], hdf5, offset)

add([0xa0, 0xc0], ['dv'], 96)
add([0xc0, 0xa0], ['dv'], 96)

const source = [
  '// Generated from capabilities/manifest.json and package.json.',
  '// Run npm run scientific:reader-catalog:generate. Do not edit directly.',
  '',
  "import type { ScientificBrowserReaderCatalogEntry } from './browser-reader-catalog.ts'",
  '',
  'export const generatedScientificSignatures: readonly [number, number[], string[]][] = [',
  ...signatures.map((entry) => `  ${JSON.stringify(entry)},`),
  ']',
  '',
  'const entries: readonly ScientificBrowserReaderCatalogEntry[] =',
  `${JSON.stringify(
    entries.map(({ reader }) => ({
      id: reader.id,
      version: reader.version,
      format: reader.format,
      packageExport: reader.packageExport,
      extensions: reader.extensions,
      mediaTypes: reader.mediaTypes,
      resourceModel: reader.resourceModel,
      datasetKinds: reader.datasetKinds,
      directRangeReads: reader.directRangeReads,
      boundary: reader.boundary,
    })),
    null,
    2,
  )}`,
  '',
  'export const generatedScientificBrowserReaderCatalog = Object.freeze(',
  '  entries.map((entry) => Object.freeze({',
  '    ...entry,',
  '    extensions: Object.freeze(entry.extensions),',
  '    mediaTypes: Object.freeze(entry.mediaTypes),',
  '    datasetKinds: Object.freeze(entry.datasetKinds),',
  '  })),',
  ')',
  '',
  'export const importGeneratedScientificReaderModule = (id: string): Promise<unknown> => {',
  '  switch (id) {',
  ...entries.map(
    ({ reader, moduleName }) =>
      `    case ${JSON.stringify(reader.id)}: return import('./readers/${moduleName}.ts')`,
  ),
  '    default: return Promise.reject(new Error(`Unknown generated scientific reader $' + '{id}`))',
  '  }',
  '}',
  '',
].join('\n')

const current = await readFile(outputPath, 'utf8').catch(() => undefined)
if (checkOnly) {
  if (current !== source) throw new Error(`${outputPath} is stale`)
} else if (current !== source) {
  await writeFile(outputPath, source)
}

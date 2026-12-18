import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import packageJson from '../package.json' with { type: 'json' }
import { scientificReaderFamilies } from './bundle-size.ts'
import {
  type CapabilityLevel,
  type CapabilityManifest,
  type CodecCapability,
  capabilityClaims,
  readCapabilityManifest,
  type ScientificReaderCapability,
} from './capability-manifest.ts'
import { type GeoCapabilityManifest, readGeoCapabilityManifest } from './geo-capability-manifest.ts'

const checkOnly = process.argv.includes('--check')
const generatedMarkdownNotice =
  '<!-- Generated from capabilities/manifest.json by npm run capabilities:generate. Do not edit directly. -->'

// Braces are escaped too: the Astro codec page reads them as template expressions.
const html = (value: string): string =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll('{', '&#123;')
    .replaceAll('}', '&#125;')

const replaceRegion = (source: string, name: string, replacement: string): string => {
  const start = `<!-- capabilities:${name}:start -->`
  const end = `<!-- capabilities:${name}:end -->`
  const startIndex = source.indexOf(start)
  const endIndex = source.indexOf(end)
  if (startIndex < 0 || endIndex < startIndex) {
    throw new Error(`Missing generated capability region ${name}`)
  }
  const contentStart = startIndex + start.length
  const endLineStart = source.lastIndexOf('\n', endIndex - 1) + 1
  const endIndent = source.slice(endLineStart, endIndex)
  return `${source.slice(0, contentStart)}\n${replacement.trimEnd()}\n${endIndent}${source.slice(endIndex)}`
}

const publicCodecs = (codecs: readonly CodecCapability[]): readonly CodecCapability[] =>
  codecs.filter(({ packageFormat }) => packageFormat !== undefined)

// Web formats lead the README lists. The other codecs keep manifest order.
const webCodecIds: readonly string[] = ['jpeg', 'png', 'webp', 'avif', 'jpegxl', 'gif']

const scientificFormatAnchors: Readonly<Record<string, string>> = {
  'Common raster and whole-slide': 'common-raster-whole-slide',
  'Electron microscopy': 'electron-microscopy',
  'AFM, SPM, and surface metrology': 'afm-spm-surface-metrology',
  'Medical and volume interchange': 'medical-volume-interchange',
  Astronomy: 'astronomy',
  'Weather, radar and satellite': 'weather-radar-satellite',
  'Spectroscopy and detector interchange': 'spectroscopy-detector-interchange',
  'Raw numeric interchange': 'raw-numeric-interchange',
}

const webCodecs = (stableCodecs: readonly CodecCapability[]): readonly CodecCapability[] =>
  webCodecIds.map((id) => {
    const codec = stableCodecs.find((candidate) => candidate.id === id)
    if (!codec) throw new Error(`README web codec ${id} is not a stable codec`)
    return codec
  })

const otherCodecs = (stableCodecs: readonly CodecCapability[]): readonly CodecCapability[] =>
  stableCodecs.filter(({ id }) => !webCodecIds.includes(id))

const canWrite = ({ write }: CodecCapability): boolean =>
  write.status === 'supported' || write.status === 'limited'

const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? '' : 's'}`

const codecTable = (codecs: readonly CodecCapability[]): readonly string[] => [
  '| Format | Read | Write | Animation | Optional WASM |',
  '| --- | --- | --- | --- | --- |',
  ...codecs.map((codec) => {
    const hasWasm = Object.hasOwn(packageJson.exports, `./accelerators/wasm/${codec.packageFormat}`)
    if (hasWasm !== Boolean(codec.wasmSummary))
      throw new Error(`WASM summary/export mismatch for ${codec.id}`)
    const wasm = codec.wasmSummary
      ? `[${codec.wasmSummary}](https://purejsimage.com/api/#wasm-acceleration)`
      : 'No'
    const label = (level: CapabilityLevel) =>
      codec.readmeAvailabilityLabel && (level.status === 'supported' || level.status === 'limited')
        ? codec.readmeAvailabilityLabel
        : level.label
    return `| [${codec.name}](${codec.supportFile}) | ${label(codec.read)} | ${label(codec.write)} | ${codec.readmeAnimation ?? 'No'} | ${wasm} |`
  }),
]

interface ScientificFamily {
  readonly label: string
  readonly anchor: string
  readonly formats: readonly string[]
}

const scientificFamilies = (
  readers: readonly ScientificReaderCapability[],
): readonly ScientificFamily[] => {
  const families = Object.entries(scientificReaderFamilies).map(([label, readerIds]) => {
    const anchor = scientificFormatAnchors[label]
    if (anchor === undefined) throw new Error(`Scientific reader family has no anchor: ${label}`)
    const formats = readers.filter(({ id }) => readerIds.includes(id)).map(({ format }) => format)
    return { label, anchor, formats }
  })
  const listed = families.reduce((sum, { formats }) => sum + formats.length, 0)
  if (listed !== readers.length) throw new Error('A scientific reader has no format family')
  return families
}

const canRead = ({ read }: CodecCapability): boolean =>
  read.status === 'supported' || read.status === 'limited'

const displayName = ({ name }: CodecCapability): string => name.replace(' (experimental)', '')

// Data for the home page format grid and library comparison.
const formatOverview = (
  stableCodecs: readonly CodecCapability[],
  experimentalCodecs: readonly CodecCapability[],
  readers: readonly ScientificReaderCapability[],
  geoReaders: GeoCapabilityManifest['formats'],
): string => {
  const group = (label: string, codecs: readonly CodecCapability[]) => ({
    label,
    codecs: codecs.map((codec) => ({
      id: codec.id,
      name: displayName(codec),
      read: canRead(codec),
      write: canWrite(codec),
      animation: codec.readmeAnimation ?? 'No',
      wasm: Boolean(codec.wasmSummary),
    })),
  })
  const overview = {
    schemaVersion: 1,
    codecGroups: [
      group('Web images', webCodecs(stableCodecs)),
      group('Other image formats', otherCodecs(stableCodecs)),
      group('Experimental', experimentalCodecs),
    ],
    scientificFamilies: scientificFamilies(readers),
    geographicReaders: geoReaders.map(({ name }) => name),
  }
  return `${JSON.stringify(overview, null, 2)}\n`
}

// One line of names under the README tagline.
const readmeStrip = (
  stableCodecs: readonly CodecCapability[],
  readers: readonly ScientificReaderCapability[],
  geoReaders: GeoCapabilityManifest['formats'],
): string => {
  const names = [...webCodecs(stableCodecs), ...otherCodecs(stableCodecs)].map(
    ({ name }) => name.split(' / ')[0],
  )
  return [
    '<p>',
    `  ${names.join(' · ')}<br>`,
    `  <a href="#supported-formats">${plural(readers.length, 'scientific reader')} · ${plural(geoReaders.length, 'geographic raster reader')}</a>`,
    '</p>',
  ].join('\n')
}

const readmeBlock = (
  stableCodecs: readonly CodecCapability[],
  experimentalCodecs: readonly CodecCapability[],
  readers: readonly ScientificReaderCapability[],
  geoReaders: GeoCapabilityManifest['formats'],
): string => {
  const web = webCodecs(stableCodecs)
  const other = otherCodecs(stableCodecs)
  const codecs = [...web, ...other, ...experimentalCodecs]
  const names = (group: readonly CodecCapability[]): string => group.map(displayName).join(', ')
  return [
    `PureJsImage reads **${plural(stableCodecs.length, 'image format')}** and writes ${stableCodecs.filter(canWrite).length} of them. It also has **${plural(readers.length, 'scientific reader')}** and **${plural(geoReaders.length, 'geographic raster reader')}**. All of them are TypeScript code in this repository. None needs a native binary.`,
    '',
    '| Group | Count | Formats |',
    '| --- | ---: | --- |',
    `| [Web images](#image-codecs) | ${web.length} | ${names(web)} |`,
    `| [Other image formats](#image-codecs) | ${other.length} | ${names(other)} |`,
    `| [Experimental](#image-codecs) | ${experimentalCodecs.length} | ${names(experimentalCodecs)} |`,
    ...scientificFamilies(readers).map(
      ({ label, anchor, formats }) =>
        `| [${label}](https://purejsimage.com/scientific-formats/#${anchor}) | ${formats.length} | ${formats.join(', ')} |`,
    ),
    `| [Geographic rasters](#geographic-rasters) | ${geoReaders.length} | ${geoReaders.map(({ name }) => name).join(', ')} |`,
    '',
    'The first three rows are codecs for the [image pipeline](#ordinary-image-pipeline). The next seven are [scientific readers](#scientific-datasets) that return the original numeric samples. The last row uses the [geographic API](#geographic-rasters). A format can appear in more than one row, so the counts do not add up to a number of unique formats.',
    '',
    '<a id="stable-ordinary-codecs"></a>',
    '<a id="experimental-codecs"></a>',
    '',
    '### Image codecs',
    '',
    ...codecTable(codecs),
    '',
    'Click a format for its full support list, or see the [codec support matrix](https://purejsimage.com/codecs/). Read and write cover the cases listed there. Experimental codecs need a separate import and are excluded from `allCodecs`.',
    '',
    'WASM is optional and covers only the work shown. Everything else runs in TypeScript. A separate accelerator runs Lanczos 3 and box downscaling for 8-bit RGB and RGBA. [Setup, supported cases and fallback behavior](https://purejsimage.com/api/#wasm-acceleration).',
    '',
    '<details>',
    '<summary>What each image codec covers</summary>',
    '',
    ...codecs.map((codec) => {
      if (!codec.readmeSummary) throw new Error(`Missing README summary for ${codec.id}`)
      return `- **[${codec.name}](${codec.supportFile}):** ${codec.readmeSummary}`
    }),
    '',
    '</details>',
  ].join('\n')
}

const statusHtml = (level: CapabilityLevel): string => {
  if (level.status === 'supported') return `<span class="yes">● ${html(level.label)}</span>`
  if (level.status === 'limited') return `<span class="partial">● ${html(level.label)}</span>`
  return `<span class="no">${html(level.label)}</span>`
}

// Keep the full reference text in the page so browser Find can open a matching disclosure.
const tableDetail = (codec: CodecCapability, field: 'boundary' | 'memory'): string => {
  const value = codec[field]
  if (value.length <= 400) return html(value)
  const label = field === 'boundary' ? 'format limits' : 'memory use'
  return `<details><summary>${html(codec.name)} ${label}</summary><p>${html(value)}</p></details>`
}

const matrixBlock = (codecs: readonly CodecCapability[]): string => {
  const rows = codecs.map(
    (codec) =>
      `            <tr><th scope="row"><strong>${html(codec.name)}</strong></th><td>${statusHtml(codec.read)}</td><td>${statusHtml(codec.write)}</td><td>${tableDetail(codec, 'boundary')}</td></tr>`,
  )
  return [
    '          <div class="table-wrap"><table><thead><tr><th>Codec</th><th>Decode</th><th>Encode</th><th>Supported features and limits</th></tr></thead><tbody>',
    ...rows,
    '          </tbody></table></div>',
  ].join('\n')
}

const cardStatus = (
  codec: CodecCapability,
): { readonly className: string; readonly label: string } => {
  if (codec.write.status === 'supported') return { className: 'stable', label: 'Decode + encode' }
  if (codec.write.status === 'limited') {
    if (codec.write.label === 'Experimental') {
      return { className: 'expanding', label: 'Decode + experimental encode' }
    }
    return { className: 'stable', label: 'Decode + limited encode' }
  }
  if (codec.read.status === 'supported') return { className: 'decode', label: 'Decode only' }
  return { className: 'expanding', label: `${codec.read.label} decode` }
}

const cardsBlock = (codecs: readonly CodecCapability[]): string => {
  const cards = codecs.map((codec) => {
    const status = cardStatus(codec)
    return `            <article class="card codec-card" id="${html(codec.id)}"><div class="codec-card-head"><h3>${html(codec.name)}</h3><span class="status ${status.className}">${html(status.label)}</span></div><p>${html(codec.description)}</p><a class="card-link" href="https://github.com/PureJsImage/PureJsImage/blob/main/${html(codec.supportFile)}" target="_blank" rel="noreferrer">Full ${html(codec.name)} checklist →</a></article>`
  })
  return ['          <div class="codec-grid">', ...cards, '          </div>'].join('\n')
}

const memoryBlock = (codecs: readonly CodecCapability[]): string => {
  const rows = codecs.map(
    (codec) =>
      `            <tr><th scope="row"><strong>${html(codec.name)}</strong></th><td>${tableDetail(codec, 'memory')}</td></tr>`,
  )
  return [
    '          <div class="table-wrap"><table><thead><tr><th>Codec</th><th>What stays in memory</th></tr></thead><tbody>',
    ...rows,
    '          </tbody></table></div>',
  ].join('\n')
}

const outputsBlock = (codecs: readonly CodecCapability[]): string => {
  const encoders = codecs.filter(
    ({ write }) => write.status === 'supported' || write.status === 'limited',
  )
  return [
    '          <ul>',
    ...encoders.map(
      (codec) =>
        `            <li><strong>${html(codec.name)}:</strong> ${html(codec.recommendation)}</li>`,
    ),
    '          </ul>',
  ].join('\n')
}

interface CodecImport {
  readonly entry: string
  readonly exports: string
}

const codecImport = (codec: CodecCapability): CodecImport => {
  if (codec.id === 'jp2') {
    return {
      entry: 'purejsimage/codecs/jpeg2000',
      exports: 'jpeg2000Codec',
    }
  }
  if (codec.id === 'heif') {
    return {
      entry: 'purejsimage/codecs/experimental/heic',
      exports: 'experimentalHeicCodec, experimentalHeifCodec',
    }
  }
  return {
    entry: `purejsimage/codecs/${codec.id}`,
    exports: `${codec.id}Codec`,
  }
}

const llmsBlock = (codecs: readonly CodecCapability[]): string => {
  const sections = codecs.flatMap((codec) => {
    const packageImport = codecImport(codec)
    return [
      `### ${codec.name}`,
      '',
      `- Import: \`import { ${packageImport.exports} } from '${packageImport.entry}'\``,
      `- Decode: ${codec.read.label} (\`${codec.read.status}\`)`,
      `- Encode: ${codec.write.label} (\`${codec.write.status}\`)`,
      `- Implemented scope: ${codec.description}`,
      `- Primary boundary: ${codec.boundary}`,
      `- Memory model: ${codec.memory}`,
      `- Recommended output use: ${codec.recommendation}`,
      `- Full checked capability contract: https://github.com/PureJsImage/PureJsImage/blob/main/${codec.supportFile}`,
      '',
    ]
  })
  return [
    '## Codec capability map',
    '',
    'This section is generated from `capabilities/manifest.json`. Status and boundary text are evidence-backed public claims. Read each linked checklist before relying on an uncommon format subset.',
    '',
    ...sections,
  ].join('\n')
}

const generatedExpectations = (manifest: CapabilityManifest): string => {
  const expectations = publicCodecs(manifest.codecs).map((codec) => ({
    id: codec.id,
    format: codec.packageFormat,
    experimental: codec.experimental,
    decoder: codec.read.status === 'supported' || codec.read.status === 'limited',
    encoder: codec.write.status === 'supported' || codec.write.status === 'limited',
    evidence: codec.evidence,
    lossyPixelValidation: codec.lossyPixelValidation,
  }))
  const scientificReaders = manifest.scientificReaders.map((reader) => ({
    id: reader.id,
    version: reader.version,
    format: reader.format,
    packageExport: reader.packageExport,
    extensions: reader.extensions,
    mediaTypes: reader.mediaTypes,
    resourceModel: reader.resourceModel,
    datasetKinds: reader.datasetKinds,
    directRangeReads: reader.directRangeReads,
    evidence: reader.evidence,
    fixtures: reader.fixtures,
  }))
  return `${JSON.stringify({ schemaVersion: 1, codecs: expectations, scientificReaders }, null, 2)}\n`
}

const publicJson = (manifest: CapabilityManifest): string => {
  const codecs = manifest.codecs.map((codec) => ({
    id: codec.id,
    name: codec.name,
    experimental: codec.experimental,
    ...(codec.packageFormat ? { packageFormat: codec.packageFormat } : {}),
    read: codec.read,
    write: codec.write,
    boundary: codec.boundary,
    description: codec.description,
    memory: codec.memory,
    recommendation: codec.recommendation,
    evidence: codec.evidence,
    lossyPixelValidation: codec.lossyPixelValidation,
    claims: capabilityClaims(codec.document),
  }))
  return `${JSON.stringify({ schemaVersion: 1, codecs, scientificReaders: manifest.scientificReaders }, null, 2)}\n`
}

const manifest = await readCapabilityManifest()
const codecs = publicCodecs(manifest.codecs)
const stableCodecs = codecs.filter((codec) => !codec.experimental)
const experimentalCodecs = codecs.filter((codec) => codec.experimental)
const jpegxl = codecs.find(({ id }) => id === 'jpegxl')
if (!jpegxl) throw new Error('Capability manifest is missing JPEG XL')
const outputs = new Map<string, string>()

const jpegxlGuide = await readFile('docs/jpeg-xl.md', 'utf8')
outputs.set(
  'docs/jpeg-xl.md',
  replaceRegion(
    jpegxlGuide,
    'jpegxl-summary',
    `${jpegxl.description}\n\nDecode status: ${jpegxl.read.label}. Encode status: ${jpegxl.write.label}.`,
  ),
)

// COG shares the GeoTIFF reader, so count each reader entry once.
const geoFormats = (await readGeoCapabilityManifest()).formats
const geoReaders = geoFormats.filter(
  ({ publicEntry }, index) =>
    geoFormats.findIndex((format) => format.publicEntry === publicEntry) === index,
)
const readme = await readFile('README.md', 'utf8')
outputs.set(
  'README.md',
  replaceRegion(
    replaceRegion(
      readme,
      'readme-strip',
      readmeStrip(stableCodecs, manifest.scientificReaders, geoReaders),
    ),
    'readme',
    readmeBlock(stableCodecs, experimentalCodecs, manifest.scientificReaders, geoReaders),
  ),
)

let llmsGuide = await readFile('docs-astro/public/llms.txt', 'utf8')
llmsGuide = llmsGuide.replace(
  /`allCodecs` contains JPEG, PNG, WebP, BMP, TIFF, GIF, ICO, JPEG 2000, AVIF, and [^\n]+/,
  '`allCodecs` contains JPEG, PNG, WebP, BMP, TIFF, GIF, ICO, JPEG 2000, AVIF, and the limited JPEG XL codec. It intentionally excludes experimental HEIF/HEIC. JPEG XL operations outside their documented subset fail explicitly; explicit sequence and native APIs have separate contracts.',
)
outputs.set('docs-astro/public/llms.txt', replaceRegion(llmsGuide, 'llms', llmsBlock(codecs)))

let codecPage = await readFile('docs-astro/src/pages/codecs.astro', 'utf8')
codecPage = replaceRegion(codecPage, 'matrix', matrixBlock(codecs))
codecPage = replaceRegion(codecPage, 'cards', cardsBlock(codecs))
codecPage = replaceRegion(codecPage, 'memory', memoryBlock(codecs))
codecPage = replaceRegion(codecPage, 'outputs', outputsBlock(codecs))
outputs.set('docs-astro/src/pages/codecs.astro', codecPage)

for (const codec of manifest.codecs) {
  outputs.set(codec.supportFile, `${generatedMarkdownNotice}\n${codec.document.trimEnd()}\n`)
}
outputs.set('docs-astro/public/capabilities.json', publicJson(manifest))
outputs.set(
  'docs-astro/src/data/format-overview.json',
  formatOverview(stableCodecs, experimentalCodecs, manifest.scientificReaders, geoReaders),
)
outputs.set('tests/generated/capability-expectations.json', generatedExpectations(manifest))

const jsonEquivalent = (actual: string, expected: string): boolean => {
  try {
    const actualValue: unknown = JSON.parse(actual)
    const expectedValue: unknown = JSON.parse(expected)
    return JSON.stringify(actualValue) === JSON.stringify(expectedValue)
  } catch {
    return false
  }
}

const stale: string[] = []
for (const [path, expected] of outputs) {
  if (checkOnly) {
    const actual = await readFile(path, 'utf8').catch(() => undefined)
    const matches =
      actual !== undefined &&
      (path.endsWith('.json') ? jsonEquivalent(actual, expected) : actual === expected)
    if (!matches) stale.push(path)
    continue
  }
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, expected)
}

if (stale.length > 0) {
  throw new Error(
    `Generated capability outputs are stale:\n${stale.map((path) => `- ${path}`).join('\n')}\nRun npm run capabilities:generate.`,
  )
}

if (!checkOnly) console.log(`Generated ${outputs.size} capability outputs.`)

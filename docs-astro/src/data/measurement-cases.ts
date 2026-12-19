import snapshot from './measurement-corpus.json' with { type: 'json' }

const repo = 'https://github.com/PureJsImage/PureJsImage'
export const libraryUrl = `${repo}/commit/${snapshot.library}`
export const corpusUrl = `${repo}-corpus/blob/${snapshot.corpus}`
export const previousUrl = `${repo}-corpus/commit/${snapshot.baseline}`
export const referenceUrl = `${corpusUrl}/docs/ORACLES.md#verified-scientific-measurements`
export const unsupportedUrl = `${corpusUrl}/catalog/cases/geo/geo-gsc-gsc-fakegsc-gsc.json`
export const checkSmoke =
  'npm run report:purejsimage -- --library ../PureJsImage --offline --collection verified-measurements-smoke --output .cache/measurements/smoke'

const families: Readonly<Record<string, string>> = {
  sentinel2: 'Sentinel-2',
  'ome-zarr': 'OME-Zarr',
  hspy: 'HSpy',
  delmic: 'Delmic',
  'velox-emd': 'Velox EMD',
}
export const measurementCases = snapshot.cases.map((entry) => {
  const key = entry.id.replaceAll('/', '-')
  return {
    ...entry,
    key,
    familyName: families[entry.family] ?? entry.family.toUpperCase(),
    url: `${corpusUrl}/catalog/cases/${entry.id.split('/')[0]}/${key}.json`,
    source: entry.offline ? 'Generated' : 'External',
    checks: entry.recipes.map((file) => ({ file, url: `${corpusUrl}/oracles/${file}` })),
  }
})

export const corpusCounts = {
  new: measurementCases.filter((row) => row.change === 'New').length,
  revised: measurementCases.filter((row) => row.change === 'Revised').length,
  controls: measurementCases.filter((row) => row.change === 'Control').length,
  rawRegions: measurementCases.reduce((sum, row) => sum + row.extraRegions, 0),
  windows: measurementCases.reduce((sum, row) => sum + row.extraWindows, 0),
  unknownRights: measurementCases.filter((row) => row.rights === 'Unknown').length,
  offline: measurementCases.filter((row) => row.offline).length,
}

export const descriptor = Object.freeze({
  id: 'purejsimage/geo/sentinel2',
  version: '1.0.0',
  format: 'Sentinel-2 Level-2A SAFE',
  extensions: Object.freeze(['xml']),
  mediaTypes: Object.freeze([]),
  capabilities: Object.freeze({ resources: 'companion-set', regionReads: true }),
})

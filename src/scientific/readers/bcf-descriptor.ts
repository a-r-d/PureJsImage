export const bcfReaderDescriptor = Object.freeze({
  id: 'purejsimage/bcf',
  version: '1.0.0',
  format: 'Bruker BCF',
  extensions: Object.freeze(['bcf']),
  mediaTypes: Object.freeze(['application/x-bruker-bcf']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'multiple', axes: 'ranked' }),
})

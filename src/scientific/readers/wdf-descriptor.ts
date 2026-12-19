export const wdfReaderDescriptor = Object.freeze({
  id: 'purejsimage/wdf',
  version: '1.0.0',
  format: 'Renishaw WiRE WDF',
  extensions: Object.freeze(['wdf']),
  mediaTypes: Object.freeze(['application/x-renishaw-wdf']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'single', axes: 'ranked' }),
})

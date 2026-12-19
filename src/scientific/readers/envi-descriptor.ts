import type { ScientificReaderDescriptor } from '../reader.ts'

export const enviReaderDescriptor: ScientificReaderDescriptor = Object.freeze({
  id: 'purejsimage/envi',
  version: '1.0.0',
  format: 'ENVI',
  extensions: Object.freeze(['hdr', 'img', 'dat', 'raw']),
  mediaTypes: Object.freeze(['application/x-envi']),
  capabilities: Object.freeze({ resources: 'header-data-pair', datasets: 'single', axes: 'xyc' }),
})

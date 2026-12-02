import { createPureJsImageEngine } from './purejsimage-shared.ts'

export const engine = await createPureJsImageEngine({
  id: 'purejsimage-wasm',
  kind: 'webassembly',
  versionSuffix: ' WASM',
  accelerators: [
    { path: './accelerator-entries/wasm-avif-node.js', exportName: 'wasmAvifAccelerator' },
    { path: './accelerator-entries/wasm-resize-node.js', exportName: 'wasmResizeAccelerator' },
    {
      path: './accelerator-entries/wasm-jpeg-node.js',
      exportName: 'wasmJpegAccelerator',
    },
    {
      path: './accelerator-entries/wasm-png-node.js',
      exportName: 'wasmPngAccelerator',
    },
    {
      path: './accelerator-entries/wasm-webp-node.js',
      exportName: 'wasmWebpAccelerator',
    },
  ],
})

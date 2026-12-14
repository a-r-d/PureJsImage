import type { ImageCodecAccelerator } from '../accelerator.ts'
import {
  createWasmWebpAcceleratorWithLoaders,
  type WasmWebpAcceleratorOptions,
} from '../accelerators/wasm/webp.ts'
import { cachedWasmInstances } from './wasm-loader.ts'

const wasmUrl = new URL('./webp-codec.wasm', import.meta.url)
const simdWasmUrl = new URL('./webp-codec-simd.wasm', import.meta.url)

const loadInstance = cachedWasmInstances(async (url) => {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`WebP WASM request failed with status ${response.status}`)
  return response.arrayBuffer()
})

export type { WasmWebpAcceleratorOptions } from '../accelerators/wasm/webp.ts'

export const createWasmWebpAccelerator = (
  options: WasmWebpAcceleratorOptions = {},
): ImageCodecAccelerator =>
  createWasmWebpAcceleratorWithLoaders(
    {
      decoder: () => loadInstance(wasmUrl),
      simdDecoder: () => loadInstance(simdWasmUrl),
      encoder: () => loadInstance(wasmUrl),
      simdEncoder: () => loadInstance(simdWasmUrl),
    },
    options,
  )

export const wasmWebpAccelerator = createWasmWebpAccelerator()

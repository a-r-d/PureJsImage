import type { ImageCodecAccelerator } from '../accelerator.ts'
import {
  cachedAvifInstances,
  createWasmAvifAcceleratorWithLoader,
  type WasmAvifAcceleratorOptions,
} from '../accelerators/wasm/avif.ts'

export type { WasmAvifAcceleratorOptions } from '../accelerators/wasm/avif.ts'

const simd = new URL('./avif-decoder-simd.wasm', import.meta.url)
const scalar = new URL('./avif-decoder.wasm', import.meta.url)

const load = cachedAvifInstances(async (variant) => {
  const response = await fetch(variant === 'simd' ? simd : scalar)
  if (!response.ok) throw new Error(`AVIF WASM request failed with status ${response.status}`)
  return response.arrayBuffer()
})

export const createWasmAvifAccelerator = (
  options: WasmAvifAcceleratorOptions = {},
): ImageCodecAccelerator => createWasmAvifAcceleratorWithLoader(load, options)

export const wasmAvifAccelerator = createWasmAvifAccelerator()

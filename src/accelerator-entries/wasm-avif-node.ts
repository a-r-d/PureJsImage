import { readFile } from 'node:fs/promises'
import type { ImageCodecAccelerator } from '../accelerator.ts'
import {
  cachedAvifInstances,
  createWasmAvifAcceleratorWithLoader,
  type WasmAvifAcceleratorOptions,
} from '../accelerators/wasm/avif.ts'

export type { WasmAvifAcceleratorOptions } from '../accelerators/wasm/avif.ts'

const simd = new URL('./avif-decoder-simd.wasm', import.meta.url)
const scalar = new URL('./avif-decoder.wasm', import.meta.url)

const load = cachedAvifInstances((variant) => readFile(variant === 'simd' ? simd : scalar))

export const createWasmAvifAccelerator = (
  options: WasmAvifAcceleratorOptions = {},
): ImageCodecAccelerator => createWasmAvifAcceleratorWithLoader(load, options)

export const wasmAvifAccelerator = createWasmAvifAccelerator()

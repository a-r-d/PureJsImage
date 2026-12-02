import { readFile } from 'node:fs/promises'
import type { ImageCodecAccelerator } from '../accelerator.ts'
import {
  createWasmAvifAcceleratorWithLoader,
  type WasmAvifAcceleratorOptions,
} from '../accelerators/wasm/avif.ts'

export type { WasmAvifAcceleratorOptions } from '../accelerators/wasm/avif.ts'

const simd = new URL('./avif-decoder-simd.wasm', import.meta.url)
const scalar = new URL('./avif-decoder.wasm', import.meta.url)

export const createWasmAvifAccelerator = (
  options: WasmAvifAcceleratorOptions = {},
): ImageCodecAccelerator =>
  createWasmAvifAcceleratorWithLoader(async (variant) => {
    const url = variant === 'simd' ? simd : scalar
    const result = await WebAssembly.instantiate(await readFile(url))
    return result.instance
  }, options)

export const wasmAvifAccelerator = createWasmAvifAccelerator()

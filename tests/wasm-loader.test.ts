import { readFile } from 'node:fs/promises'
import { expect, it, vi } from 'vitest'
import { cachedWasmInstances } from '../src/accelerator-entries/wasm-loader.ts'
import { createWasmPngAccelerator } from '../src/accelerator-entries/wasm-png-node.ts'
import { createWasmWebpAccelerator } from '../src/accelerator-entries/wasm-webp-node.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import { webpCodec } from '../src/codec-entries/webp.ts'
import { createNodeImageLibrary } from '../src/node-image.ts'

it('retries failed loads and keeps mutable memory private', async () => {
  const url = new URL('../src/accelerator-entries/png-codec.wasm', import.meta.url)
  let reads = 0
  const load = cachedWasmInstances(async (asset) => {
    reads++
    if (reads === 1) throw new Error('offline')
    if (reads === 2) return new Uint8Array(1)
    // A wrong asset can compile but require imports our loader cannot supply.
    // (module (import "a" "b" (memory 1)))
    if (reads === 3)
      return Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0, 2, 8, 1, 1, 97, 1, 98, 2, 0, 1)
    return readFile(asset)
  })
  expect(reads).toBe(0)
  const failed = await Promise.allSettled([load(url), load(url)])
  expect(failed.map((result) => result.status)).toEqual(['rejected', 'rejected'])
  expect(reads).toBe(1)
  await expect(load(url)).rejects.toThrow(WebAssembly.CompileError)
  await expect(load(url)).rejects.toThrow(TypeError)
  const [first, second] = await Promise.all([load(url), load(url)])
  expect(reads).toBe(4)
  expect(first.exports.memory).toBeInstanceOf(WebAssembly.Memory)
  expect(first.exports.memory).not.toBe(second.exports.memory)
})

it('shares PNG and WebP compilation across Node registrations and codec directions', async () => {
  const compile = vi.spyOn(WebAssembly, 'compile')
  try {
    const codecs = [pngCodec, webpCodec]
    const register = () =>
      createNodeImageLibrary({
        codecs,
        accelerators: [createWasmPngAccelerator(), createWasmWebpAccelerator()],
      })
    const a = register()
    const b = register()
    const data = Uint8Array.from({ length: 256 * 256 * 3 }, (_, i) => i % 239)
    const source = { width: 256, height: 256, format: 'rgb8' } as const
    expect(compile).not.toHaveBeenCalled()
    const png = await a.fromRaw(data, source).png({ compressionLevel: 6 }).toBuffer()
    expect(compile).toHaveBeenCalledTimes(1)
    const convert = async (lib: typeof a) => {
      const webp = await (await lib.open(png)).webp({ lossless: false, effort: 0 }).toBuffer()
      return (await lib.open(webp)).png().toBuffer()
    }
    const [first, second] = await Promise.all([convert(a), convert(b)])
    expect(first.equals(second)).toBe(true)
    expect(compile).toHaveBeenCalledTimes(2)
  } finally {
    compile.mockRestore()
  }
})

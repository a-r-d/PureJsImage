import { expect, it } from 'vitest'
import type { ImageResizeAccelerator } from '../src/accelerator.ts'
import { createWasmResizeAccelerator } from '../src/accelerator-entries/wasm-resize-node.ts'
import { createImageLibrary } from '../src/index.ts'

const images = createImageLibrary([])
const size = { width: 2, height: 1 } as const
const target = { width: 8, height: 1, fit: 'fill' } as const
const edge = Uint8Array.of(231, 22, 77, 0, 100, 150, 200, 255)

it.each(['bilinear', 'cubic', 'mitchell', 'lanczos2', 'lanczos3'] as const)(
  '%s keeps a flat color on a matching background regardless of when alpha is flattened',
  async (kernel) => {
    const image = images.fromRaw(edge, { ...size, format: 'rgba8' })
    const background = { background: '#6496c8' } as const
    const options = { ...target, kernel }
    const resized = image.resize(options)
    const mask = image.extractChannel('alpha').resize(options)
    expect((await resized.extractChannel('alpha').toRaw()).data).toEqual((await mask.toRaw()).data)
    expect((await resized.flatten(background).toRaw()).data).toEqual(
      (await image.flatten(background).resize(options).toRaw()).data,
    )
  },
)

it('keeps the visible color across a vertical alpha edge at native precision', async () => {
  for (const [format, data] of [
    ['rgba16', Uint16Array.from(edge, (v) => v * 257)],
    ['rgbaf32', Float32Array.from(edge, (v) => v / 255)],
  ] as const) {
    const image = images.fromRaw(data, { width: 1, height: 2, format })
    const pixels = await image.resize({ width: 1, height: 8, fit: 'fill' }).toRaw()
    expect(pixels.data.slice(-4)).toEqual(data.slice(-4))
  }
})

it.each(['scalar', 'simd'] as const)(
  'preserves a constant foreground in %s WASM',
  async (variant) => {
    let rows = 0
    const wasm = createWasmResizeAccelerator({ variant })
    const counted: ImageResizeAccelerator = {
      ...wasm,
      async createFilter(request) {
        const session = await wasm.createFilter(request)
        if (!session) throw new Error('Expected a WASM resize filter')
        return {
          ...session,
          vertical(...args) {
            session.vertical(...args)
            rows++
          },
        }
      },
    }
    const accelerated = createImageLibrary({ codecs: [], accelerators: [counted] })
    const output = await accelerated
      .fromRaw(edge, { ...size, format: 'rgba8' })
      .resize(target)
      .toRaw()
    expect(rows).toBe(1)
    expect(output.data.slice(-4)).toEqual(edge.slice(-4))
  },
)

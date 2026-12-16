import { GainMap, Image } from 'imagescript'
import { describe, expect, it } from 'vitest'
import { jpegxlCodec } from '../src/codec-entries/jpegxl.ts'
import { createImageLibrary } from '../src/index.ts'
import {
  embedJpegXlGainMap,
  inspectJpegXl,
  readJpegXlGainMap,
  renderJpegXlGainMap,
} from '../src/jpegxl.ts'

const images = createImageLibrary([jpegxlCodec])
const encode = (
  width: number,
  height: number,
  format: 'rgb8' | 'rgba8' | 'gray8',
  data: Uint8Array,
  container = false,
) => images.fromRaw(data, { width, height, format }).jpegxl({ container }).toUint8Array()

const white = (container = false) =>
  encode(8, 4, 'rgb8', new Uint8Array(8 * 4 * 3).fill(255), container)
const gray = (container = false) => encode(2, 1, 'gray8', Uint8Array.of(0, 255), container)

describe('JPEG XL ISO 21496-1 gain maps', () => {
  it('reads and re-embeds independent ImageScript RGB samples and exact ISO fields', async () => {
    const base = new Image(8, 4)
    base.fill(0xffffffff)
    const image = new Image(2, 1)
    image.bitmap = Uint8Array.of(255, 0, 255, 255, 0, 255, 0, 255)
    const map = new GainMap(image, {
      min: [-1, 0, 0],
      max: [1, 2, 3],
      gamma: [1, 2, 1],
      offsetSDR: 0,
      offsetHDR: 0,
    })
    base.gainMap = map
    const input = await base.encodeJXL({ threads: 1, gainMap: { quality: 100 } })
    const extracted = await readJpegXlGainMap(input)
    if (!extracted) throw Error('missing map')
    expect(extracted).toMatchObject({
      width: 2,
      height: 1,
      metadata: { minimum: [-1, 0, 0], maximum: [1, 2, 3], gamma: [1, 2, 1], capacityMaximum: 3 },
    })
    const pixels = await (await images.open(extracted.codestream)).toRaw({ format: 'rgba8' })
    expect([...pixels.data]).toEqual([...image.bitmap])
    const rendered = await renderJpegXlGainMap(input, { displayBoost: 8 })
    expect(rendered.metadata.container).toBe('jpegxl')
    expect(rendered.colorSemantics.transfer.kind).toBe('linear')
    expect([...rendered.data.slice(0, 3)]).toEqual([2, 1, 8])
    expect([...rendered.data.slice(-3)]).toEqual([0.5, 4, 1])
    const output = await embedJpegXlGainMap(await white(), extracted.codestream, {
      metadata: extracted.metadata,
    })
    expect((await readJpegXlGainMap(output))?.metadata).toEqual(extracted.metadata)
    const independent = (await Image.decode(output, { threads: 1 })).gainMap
    expect(independent?.min).toEqual(map.min)
    expect(independent?.max).toEqual(map.max)
    expect(independent?.gamma).toEqual(map.gamma)
    expect(independent?.image.bitmap).toEqual(image.bitmap)
  })

  it('retains all three channels of a lossy map with shared ISO parameters', async () => {
    const base = new Image(32, 16)
    base.fill(0x776623ff)
    const map = new Image(16, 8)
    const pixels = new Uint8Array(16 * 8 * 4)
    for (let i = 0; i < 128; i++) {
      pixels[i * 4] = i * 2
      pixels[i * 4 + 1] = 255 - i * 2
      pixels[i * 4 + 2] = i
      pixels[i * 4 + 3] = 255
    }
    map.bitmap = pixels
    base.gainMap = new GainMap(map)
    const bytes = await base.encodeJXL({ threads: 1, quality: 90 })
    const extracted = await readJpegXlGainMap(bytes)
    const reference = (await Image.decode(bytes, { threads: 1 })).gainMap
    if (!extracted || !reference) throw Error('missing map')
    expect(extracted.metadata.channelCount).toBe(1)
    expect((await inspectJpegXl(extracted.codestream)).encoding).toBe('vardct')
    const decoded = await (await images.open(extracted.codestream)).toRaw({ format: 'rgba8' })
    expect(decoded.data.length).toBe(reference.image.bitmap.length)
    let maximum = 0
    for (let i = 0; i < decoded.data.length; i++) {
      maximum = Math.max(
        maximum,
        Math.abs((decoded.data[i] ?? 0) - (reference.image.bitmap[i] ?? 0)),
      )
    }
    expect(maximum).toBeLessThanOrEqual(1)
    const rendered = await renderJpegXlGainMap(bytes, { displayBoost: 4 })
    expect(rendered.metadata).toMatchObject({ channelCount: 3, sourceCardinality: 'scalar' })
    expect(rendered.data[1]).toBeGreaterThan(rendered.data[0] ?? 0)
  })

  it.each([false, true])(
    'keeps base and map pixels intact across raw and boxed streams (boxed base %s)',
    async (container) => {
      const base = await white(container)
      const map = await gray(!container)
      const original = Uint8Array.from(base)
      const encoded = await embedJpegXlGainMap(base, map)
      expect(Uint8Array.from(base)).toEqual(original)
      expect(await readJpegXlGainMap(base)).toBeUndefined()
      const extracted = await readJpegXlGainMap(new Blob([Uint8Array.from(encoded)]))
      expect(extracted?.codestream).toEqual(Uint8Array.from(await gray()))
      const oracle = await Image.decode(encoded, { threads: 1 })
      expect(oracle.bitmap.every((v) => v === 255)).toBe(true)
      expect(oracle.gainMap?.image.bitmap).toEqual(
        Uint8ClampedArray.of(0, 0, 0, 255, 255, 255, 255, 255),
      )
      expect(oracle.gainMap?.max).toEqual([2, 2, 2])
      const hdr = await renderJpegXlGainMap(encoded, { displayBoost: 4 })
      const sdr = await renderJpegXlGainMap(encoded, { displayBoost: 1 })
      expect(sdr.data.every((value) => value === 1)).toBe(true)
      expect(hdr.data[0]).toBe(1)
      expect(hdr.data[9]).toBeGreaterThan(1)
      expect(hdr.data[9]).toBeLessThan(hdr.data[12] ?? 0)
      expect(hdr.data.at(-1)).toBeCloseTo(4 + 3 / 64)
      expect(await embedJpegXlGainMap(base, map, { metadata: hdr.metadata })).toEqual(encoded)
      extracted?.codestream.fill(0)
      expect((await readJpegXlGainMap(encoded))?.codestream).toEqual(Uint8Array.from(await gray()))
    },
  )

  it('preserves straight alpha and clamps the display headroom', async () => {
    const base = await encode(2, 1, 'rgba8', Uint8Array.of(255, 0, 0, 0, 255, 255, 255, 128))
    const encoded = await embedJpegXlGainMap(base, await gray())
    const low = await renderJpegXlGainMap(encoded, { displayBoost: 2 })
    const high = await renderJpegXlGainMap(encoded, { displayBoost: 16 })
    expect(high.format).toBe('rgbaf32')
    expect(low.data[4]).toBeCloseTo(2 + 1 / 64)
    expect(high.data[4]).toBeCloseTo(4 + 3 / 64)
    expect(high.data[3]).toBe(0)
    expect(high.data[7]).toBeCloseTo(128 / 255)
  })

  it('rejects malformed headers, nested maps and unsupported color descriptions', async () => {
    const base = await white()
    const map = await gray()
    const encoded = await embedJpegXlGainMap(base, map)
    const box = (await inspectJpegXl(encoded)).boxes.find((item) => item.type === 'jhgm')
    if (!box) throw Error('missing jhgm')
    const offset = box.offset + 8
    const size = new DataView(encoded.buffer, encoded.byteOffset).getUint16(offset + 1)
    for (const [at, value, code] of [
      [offset, 1, 'UNSUPPORTED_OPERATION'],
      [offset + 1, 255, 'INVALID_INPUT'],
      [offset + 3 + size, 1, 'UNSUPPORTED_OPERATION'],
      [offset + 7 + size, 1, 'UNSUPPORTED_OPERATION'],
      [offset + 8 + size, 0, 'INVALID_INPUT'],
    ] as const) {
      const changed = encoded.slice()
      changed[at] = value
      await expect(readJpegXlGainMap(changed)).rejects.toMatchObject({ code })
    }
    const duplicate = new Uint8Array(encoded.length + box.length)
    duplicate.set(encoded.subarray(0, box.offset + box.length))
    duplicate.set(encoded.subarray(box.offset), box.offset + box.length)
    await expect(readJpegXlGainMap(duplicate)).rejects.toThrow(/repeats/)
    await expect(embedJpegXlGainMap(encoded, map)).rejects.toThrow(/second/)
    await expect(embedJpegXlGainMap(base, encoded)).rejects.toThrow(/nested/)
    await expect(
      embedJpegXlGainMap(base, await encode(1, 7, 'gray8', new Uint8Array(7))),
    ).rejects.toThrow(/aspect/)
    const extracted = await readJpegXlGainMap(encoded)
    if (!extracted) throw Error('missing map')
    const alternate = await embedJpegXlGainMap(base, map, {
      metadata: { ...extracted.metadata, useBaseColorSpace: false },
    })
    await expect(renderJpegXlGainMap(alternate, { displayBoost: 2 })).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
  })

  it('enforces limits before output and rendering, and propagates cancellation', async () => {
    const base = await white()
    const map = await gray()
    const encoded = await embedJpegXlGainMap(base, map)
    const limited = { code: 'LIMIT_EXCEEDED' }
    await expect(
      embedJpegXlGainMap(base, map, { maxOutputBytes: encoded.length - 1 }),
    ).rejects.toMatchObject(limited)
    await expect(embedJpegXlGainMap(base, map, { limits: { maxBoxes: 3 } })).rejects.toMatchObject(
      limited,
    )
    await expect(
      readJpegXlGainMap(encoded, { limits: { maxMetadataBytes: 32 } }),
    ).rejects.toMatchObject(limited)
    await expect(
      renderJpegXlGainMap(encoded, { displayBoost: 2, limits: { maxDecodedBytes: 8 * 4 * 12 } }),
    ).rejects.toMatchObject(limited)
    await expect(renderJpegXlGainMap(encoded, { displayBoost: 0 })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    await expect(renderJpegXlGainMap(base, { displayBoost: 1 })).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
    const signal = AbortSignal.abort()
    await expect(readJpegXlGainMap(encoded, { signal })).rejects.toMatchObject({
      name: 'AbortError',
    })
    await expect(embedJpegXlGainMap(base, map, { signal })).rejects.toMatchObject({
      name: 'AbortError',
    })
  })
})

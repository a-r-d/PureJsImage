import { Image } from 'imagescript'
import { describe, expect, it } from 'vitest'
import { jpegxlCodec } from '../src/codec-entries/jpegxl.ts'
import { createImageLibrary } from '../src/index.ts'
import { embedJpegXlGainMap, inspectJpegXl, readJpegXlGainMap } from '../src/jpegxl.ts'

const images = createImageLibrary([jpegxlCodec])
const makePair = async (orientation: 1 | 6 = 1) => {
  const samples = Uint8Array.of(2, 37, 61, 89, 134, 164, 192, 248)
  const base = await images
    .fromRaw(new Uint8Array(8 * 4 * 3).fill(160), { width: 8, height: 4, format: 'rgb8' })
    .jpegxl({ orientation })
    .toUint8Array()
  const gain = await images
    .fromRaw(samples, { width: 4, height: 2, format: 'gray8' })
    .jpegxl({ orientation })
    .toUint8Array()
  const encoded = await embedJpegXlGainMap(base, gain)
  const source = await images.open(encoded)
  return { base, encoded, source, gain }
}

const recover = async (bytes: Uint8Array) => {
  const bundle = await readJpegXlGainMap(bytes)
  if (!bundle) throw Error('Missing embedded JPEG XL gain map')
  return { ...bundle, raw: await (await images.open(bundle.codestream)).toRaw() }
}

describe('JPEG XL automatic gain-map preservation', () => {
  it('passes through the compressed map when only the base is encoded or resized to the same aspect', async () => {
    const { source, encoded } = await makePair()
    const before = await recover(encoded)
    for (const out of [
      source.jpegxl(),
      source.jpegxl({ mode: 'lossy', distance: 1, effort: 1 }),
      source.resize({ width: 4 }).jpegxl({ gainMap: true }),
    ]) {
      const bytes = await out.toUint8Array()
      const after = await recover(bytes)
      expect(after.metadata).toEqual(before.metadata)
      expect(after.codestream).toEqual(before.codestream)
      const reference = (await Image.decode(bytes, { threads: 1 })).gainMap
      expect(reference?.width).toBe(4)
      expect(reference?.height).toBe(2)
      expect(reference?.max).toEqual([2, 2, 2])
    }
  })

  it('applies flips and quarter-turns on the smaller map grid', async () => {
    const { source } = await makePair()
    for (const [op, pixels] of [
      [source.flip(), [134, 164, 192, 248, 2, 37, 61, 89]],
      [source.flop(), [89, 61, 37, 2, 248, 192, 164, 134]],
      [source.rotate(90), [134, 2, 164, 37, 192, 61, 248, 89]],
    ] as const) {
      const gain = await recover(await op.jpegxl().toUint8Array())
      expect([...gain.raw.data]).toEqual(pixels)
    }
  })

  it('aligns the smaller map to the base before cropping, rotating and resizing', async () => {
    const { source, gain, encoded } = await makePair()
    const map = await images.open(gain)
    const crop = { x: 1, y: 0, width: 6, height: 4 }
    const resize = { width: 4, height: 5, fit: 'cover', kernel: 'nearest' } as const
    const expected = await map
      .resize({ width: 8, height: 4, fit: 'fill', kernel: 'bilinear' })
      .crop(crop)
      .rotate(90)
      .resize(resize)
      .toRaw()
    const result = await source.crop(crop).rotate(90).resize(resize).jpegxl().toUint8Array()
    const actual = await recover(result)
    expect(actual.width).toEqual(4)
    expect(actual.height).toEqual(5)
    expect(actual.metadata).toEqual((await recover(encoded)).metadata)
    expect(actual.raw.data).toEqual(expected.data)
  })

  it('pads the gain map with neutral samples when containing the base', async () => {
    const { source } = await makePair()
    const resized = await source
      .resize({ width: 8, height: 8, fit: 'contain', background: '#ff0000' })
      .jpegxl({ gainMap: true })
      .toUint8Array()
    const map = await recover(resized)
    expect(map.width).toBe(8)
    expect(map.height).toBe(8)
    expect(map.raw.data[0]).toBe(0)
    expect(map.raw.data.at(-1)).toBe(0)
    expect(map.raw.data.some((value) => value > 0)).toBe(true)
  })

  it('applies stored orientation to both images before clearing their orientation tags', async () => {
    const { source } = await makePair(6)
    const encoded = await source.autoOrient().jpegxl().toUint8Array()
    expect(await inspectJpegXl(encoded)).toMatchObject({ orientation: 1, width: 4, height: 8 })
    const map = await recover(encoded)
    expect(await inspectJpegXl(map.codestream)).toMatchObject({
      orientation: 1,
      width: 2,
      height: 4,
    })
    expect([...map.raw.data]).toEqual([134, 2, 164, 37, 192, 61, 248, 89])
  })

  it('omits incompatible edits and rejects explicit requests to carry a stale or absent map', async () => {
    const { source, base } = await makePair()
    for (const output of [
      source.jpegxl({ gainMap: false }),
      source.jpegxl({ container: false }),
      source.grayscale().jpegxl(),
      source.rotate(45).jpegxl(),
      source.jpegxl({ orientation: 6 }),
    ]) {
      expect(await readJpegXlGainMap(await output.toUint8Array())).toBeUndefined()
    }
    expect(await source.jpegxl({ gainMap: false }).toUint8Array()).toEqual(
      await (await images.open(base)).jpegxl().toUint8Array(),
    )
    await expect(source.grayscale().jpegxl({ gainMap: true }).toUint8Array()).rejects.toMatchObject(
      { code: 'UNSUPPORTED_OPERATION' },
    )
    await expect(
      (await images.open(base)).jpegxl({ gainMap: true }).toUint8Array(),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    expect(() => source.jpegxl({ gainMap: true, container: false })).toThrow(/container/)
  })

  it('counts the retained map against the working and complete output limits', async () => {
    const { source, encoded } = await makePair()
    const bytes = await source.jpegxl().toUint8Array()
    await expect(
      source.jpegxl({ maxOutputBytes: bytes.length - 1 }).toUint8Array(),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    const size = (await recover(encoded)).codestream.length
    await expect(source.jpegxl({ maxWorkingBytes: size }).toUint8Array()).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
  })
})

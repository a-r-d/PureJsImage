import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  decodeLandsatAerosolQuality,
  decodeLandsatPixelQuality,
  decodeLandsatRadiometricSaturation,
  landsatReader,
} from '../src/geo/readers/landsat.ts'
import { sentinel2Reader } from '../src/geo/readers/sentinel2.ts'
import { createScientificPathContext } from '../src/scientific/node.ts'
import type { ScientificOpenContext } from '../src/scientific/reader.ts'
import { northwoodWindow } from './helpers/northwood.ts'
import { checkOptical, checkPointProduct, missions } from './helpers/optical.ts'

const root = 'tests/fixtures/optical/'
const mtl = 'LC08_L2SP_044034_20250304_20250308_02_T1_MTL.txt'
const xml = 'MTD_MSIL2A.xml'
const tile = 'GRANULE/L2A_T10SEG_A000001_20250304T000000/MTD_TL.xml'
const b2 =
  'GRANULE/L2A_T10SEG_A000001_20250304T000000/IMG_DATA/R10m/T10SEG_20250304T000000_B02_10m.jp2'
function setup(primary = xml, modify?: (file: string, b: Buffer) => Buffer) {
  const reads: [string, number, number][] = []
  const file = (name: string) => {
    const raw = readFileSync(root + name)
    const bytes = modify?.(name, raw) ?? raw
    return {
      name,
      id: name,
      source: {
        size: bytes.length,
        async read(p: number, n: number) {
          reads.push([name, p, n])
          return bytes.subarray(p, p + n)
        },
      },
    }
  }
  const context: ScientificOpenContext = {
    primary: file(primary),
    companions: {
      async resolve(r) {
        if (r.kind !== 'relative-name') throw Error('Non-relative request')
        return file(r.name)
      },
    },
  }
  return { context, reads }
}
describe('satellite reflectance products', () => {
  it('preserves PixelIsPoint and distinguishes QA flags from missing reflectance', async () => {
    const flags = await checkPointProduct(
      await createScientificPathContext(`tests/fixtures/landsat-point/${mtl}`),
    )
    expect(flags[0]).toMatchObject({ fill: true, clear: false })
    expect(flags[1]).toMatchObject({ fill: false, clear: false })
    expect(flags[2]).toMatchObject({ water: true, clear: true, cloud: false, cloudConfidence: 1 })
    expect(flags[3]).toMatchObject({
      cloud: true,
      cirrus: true,
      cloudConfidence: 3,
      cirrusConfidence: 3,
    })
    expect(flags[4]).toMatchObject({
      dilatedCloud: true,
      cloudShadow: true,
      cloudShadowConfidence: 3,
    })
    expect(decodeLandsatPixelQuality(0x3020)).toMatchObject({ snow: true, snowConfidence: 3 })
    for (const value of [-1, 65536, 3.5, NaN])
      expect(() => decodeLandsatPixelQuality(value)).toThrow('uint16')
  })
  it('keeps saturation, terrain occlusion and aerosol level independent', () => {
    expect(decodeLandsatRadiometricSaturation(2305)).toEqual({
      saturatedBands: [1, 9],
      terrainOcclusion: true,
    })
    expect(decodeLandsatRadiometricSaturation(255)).toEqual({
      saturatedBands: [1, 2, 3, 4, 5, 6, 7],
      terrainOcclusion: false,
    })
    expect(decodeLandsatAerosolQuality(224)).toEqual({
      fill: false,
      validRetrieval: false,
      water: false,
      interpolated: true,
      level: 3,
    })
    expect(decodeLandsatAerosolQuality(6)).toMatchObject({
      validRetrieval: true,
      water: true,
      level: 0,
    })
    expect(() => decodeLandsatAerosolQuality(256)).toThrow('uint8')
    expect(() => decodeLandsatRadiometricSaturation(-1)).toThrow('uint16')
  })
  it.each([
    ['THERMAL_LINES = 48', 'THERMAL_LINES = 47'],
    ['= "INT16"', '= "UINT16"'],
    ['0.00341802', '0'],
  ])('rejects incompatible thermal metadata %s', async (a, b) => {
    const context = await createScientificPathContext(`tests/fixtures/landsat-point/${mtl}`)
    const bytes = Buffer.from(
      readFileSync(`tests/fixtures/landsat-point/${mtl}`, 'utf8').replace(a, b),
    )
    await expect(
      landsatReader.open({
        ...context,
        primary: {
          ...context.primary,
          source: {
            size: bytes.length,
            async read(p, n) {
              return bytes.subarray(p, p + n)
            },
          },
        },
      }),
    ).rejects.toThrow('Landsat')
  })
  it('keeps QA optional but rejects a mismatched filename', async () => {
    const input = await createScientificPathContext(`tests/fixtures/landsat-point/${mtl}`)
    const doc = await landsatReader.open({
      ...input,
      companions: {
        async resolve(request) {
          return request.kind === 'relative-name' && !request.name.endsWith('SR_B4.TIF')
            ? undefined
            : input.companions?.resolve(request)
        },
      },
    })
    expect(doc.datasets.map((item) => item.id)).toEqual(['SR_B4'])
    await doc.close?.()
    const { context } = setup(mtl, (name, b) =>
      name === mtl
        ? Buffer.from(
            b
              .toString()
              .replace(
                '  END_GROUP = PRODUCT_CONTENTS',
                '    FILE_NAME_QUALITY_L1_PIXEL = "other.TIF"\n  END_GROUP = PRODUCT_CONTENTS',
              ),
          )
        : b,
    )
    await expect(landsatReader.open(context)).rejects.toThrow('name disagrees')
  })
  for (const mission of missions)
    it(`checks ${mission.primary} from disk against GDAL`, async () => {
      const input = await createScientificPathContext(root + mission.primary)
      expect(await checkOptical(mission, input)).toBe(mission.primary === mtl ? 5760 : 110880)
    })
  it('indexes only the selected JP2 and skips the first two tile payloads', async () => {
    const { context, reads } = setup()
    const doc = await sentinel2Reader.open(context)
    const ds = await doc.openDataset('B02')
    const region = { x: 178, y: 142, width: 2, height: 2 }
    await expect(northwoodWindow(ds, [0], region, AbortSignal.abort())).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(reads.filter(([name, p, n]) => name.endsWith('.jp2') && p + n > 224)).toEqual([])
    reads.length = 0
    expect(await northwoodWindow(ds, [0], region)).toEqual([16448, 16485, 16509, 16546])
    expect(reads).toEqual([
      [b2, 222, 12],
      [b2, 1435, 12],
      [b2, 2599, 12],
      [b2, 2971, 2],
      [b2, 2599, 372],
    ])
    reads.length = 0
    await northwoodWindow(ds, [0], region)
    expect(reads).toEqual([[b2, 2599, 372]])
    await expect(doc.openDataset('B10')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })
  it.each([
    [xml, 'GRANULE/', '../'],
    [xml, 'B02_10m', 'B08_10m'],
    [xml, 'band_id="11"', 'band_id="10"'],
    [xml, 'band_id="1"', 'band_id="7"'],
    [xml, '>10000<', '>0<'],
    [xml, 'unit="cm"', 'unit="m"'],
    [xml, '>11</SCENE_CLASSIFICATION_INDEX>', '>10</SCENE_CLASSIFICATION_INDEX>'],
    [tile, 'QI_DATA/MSK_CLDPRB', 'QI_DATA/MSK_SNWPRB'],
    [xml, 'S2MSI2A', 'S2MSI1C'],
    [xml, 'MSIL2A_20250304', 'MSIL2A_20250305'],
    [xml, 'SAFE_COMPACT', 'SAFE'],
    [tile, 'EPSG:32610', 'EPSG:32611'],
    [tile, 'EPSG:32610', 'EPSG:32710'],
    [tile, '>180<', '>179<'],
    [tile, '>500000<', '>500005<'],
    [tile, '>-10<', '>10<'],
    [tile, '_T10SEG_', '_T10SFG_'],
    [mtl, '_SR_B4.TIF', '_SR_B5.TIF'],
    [mtl, '500015', '500000'],
    [mtl, '501785', '501786'],
    [mtl, 'UTM_ZONE = 10', 'UTM_ZONE = 11'],
    [mtl, 'REFLECTIVE_LINES = 48', 'REFLECTIVE_LINES = 47'],
    [mtl, 'REFLECTANCE_MULT_BAND_4', 'UNUSED'],
    [mtl, 'REFLECTANCE_ADD_BAND_4', 'REFLECTANCE_ADD_BAND_5'],
    [mtl, '-0.200000', 'NaN'],
  ])('rejects %s changing %s to %s', async (name, before, after) => {
    const { context } = setup(name === mtl ? mtl : xml, (path, b) =>
      path === name ? Buffer.from(b.toString().replace(before, after)) : b,
    )
    await expect(
      (name === mtl ? landsatReader : sentinel2Reader).open(context),
    ).rejects.toMatchObject({ name: 'ImageError' })
  })
  it('associates distinct offsets with the correct native bands, independent of list order', async () => {
    const { context } = setup(xml, (path, b) =>
      path === xml
        ? Buffer.from(b.toString().replace('band_id="11">-1000', 'band_id="11">-500'))
        : b,
    )
    const doc = await sentinel2Reader.open(context)
    expect((await doc.openDataset('B09')).descriptor.bands[0]?.offset).toBe(-0.1)
    expect((await doc.openDataset('B11')).descriptor.bands[0]?.offset).toBe(-0.05)
  })
  it('rejects conflicting TIFF photometry and orientation', async () => {
    for (const tag of [262, 274]) {
      const { context } = setup(mtl, (path, b) => {
        if (!path.endsWith('B4.TIF')) return b
        const ifd = b.readUInt32LE(4)
        for (let i = 0; i < b.readUInt16LE(ifd); i++) {
          const p = ifd + 2 + i * 12
          if (b.readUInt16LE(p) !== (tag === 262 ? 262 : 284)) continue
          b.writeUInt16LE(tag, p)
          b.writeUInt16LE(tag === 262 ? 0 : 4, p + 8)
          return b
        }
        throw Error('Missing fixture tag')
      })
      await expect(landsatReader.open(context)).rejects.toMatchObject({ name: 'ImageError' })
    }
  })
  it('limits the XML and JPEG 2000 working set before reading pixel data', async () => {
    const { context } = setup(xml, (path, b) => {
      if (path === b2) {
        const siz = b.indexOf(Buffer.from([255, 81]))
        b.writeUInt32BE(4096, siz + 22)
        b.writeUInt32BE(4096, siz + 26)
      }
      return b
    })
    await expect(sentinel2Reader.open(context)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    const source = {
      size: 2097153,
      async read(): Promise<Uint8Array> {
        throw Error('Oversized read')
      },
    }
    await expect(
      sentinel2Reader.open({ ...context, primary: { ...context.primary, source } }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })
  it('rejects missing companions and duplicate resource identities', async () => {
    const { context } = setup()
    await expect(sentinel2Reader.open({ primary: context.primary })).rejects.toThrow('companion')
    await expect(
      sentinel2Reader.open({
        ...context,
        companions: {
          async resolve() {
            return context.primary
          },
        },
      }),
    ).rejects.toThrow('companion')
  })
  it('keeps precincts on the image lattice when a tile starts inside a precinct', async () => {
    const mission = missions.find((m) => m.reader === sentinel2Reader)
    if (!mission) throw Error('Missing Sentinel-2 control')
    const { context } = setup(xml, (file, b) =>
      file === b2 ? readFileSync(`${root}precinct.jp2`) : b,
    )
    expect(await checkOptical(mission, context)).toBe(110880)
  })
  it('checks 15-bit samples across split tiles and verifies every PLT length', async () => {
    const band = b2.replace('_B02_', '_B08_')
    const split = readFileSync(`${root}split.jp2`)
    const open = async (data: Buffer) => {
      const { context } = setup(xml, (path, b) => (path === band ? data : b))
      return (await sentinel2Reader.open(context)).openDataset('B08')
    }
    const window = { x: 62, y: 31, width: 4, height: 1 }
    const original = await open(split)
    expect(await northwoodWindow(original, [0], window)).toEqual(
      [62, 63, 64, 65].map((x) => 4800 + 37 * x + 61 * 31),
    )
    const first = split.indexOf(Buffer.from([255, 144]))
    const second = first + split.readUInt32BE(first + 6)
    for (const [offset, value] of [
      [first + 16, 1],
      [first + 18, 0],
      [first + 18, 255],
      [second + 10, 0],
      [second + 11, 2],
      [first + 11, 17],
    ] as const) {
      const input = Buffer.from(split)
      input[offset] = value
      await expect(northwoodWindow(await open(input), [0], window)).rejects.toMatchObject({
        name: 'ImageError',
      })
    }
  })
  it('rejects corrupt lengths, duplicate tile ids, missing tile parts and incomplete codestreams', async () => {
    for (const corrupt of [
      (b: Buffer) => b.writeUInt32BE(65535, 228),
      (b: Buffer) => b.writeUInt16BE(0, 1439),
      (b: Buffer) => b.writeUInt8(2, 233),
      (b: Buffer) => b.writeUInt16BE(0, 2971),
    ]) {
      const { context } = setup(xml, (path, b) => {
        if (path === b2) corrupt(b)
        return b
      })
      const ds = await (await sentinel2Reader.open(context)).openDataset('B02')
      await expect(
        northwoodWindow(ds, [0], { x: 0, y: 0, width: 1, height: 1 }),
      ).rejects.toMatchObject({ name: 'ImageError' })
    }
  })
})
it.each(['LT04', 'LT05', 'LE07'])(
  'uses TM/ETM+ red and NIR with checked sensor identity for %s',
  async (platform) => {
    const { analyzeSatelliteRegion } = await import('../src/geo/index.ts')
    const number = platform[3],
      name = mtl.replace('LC08', platform)
    const original = readFileSync(root + mtl, 'utf8')
    const sensor = platform === 'LE07' ? 'ETM' : 'TM'
    const text = original
      .replaceAll('LC08', platform)
      .replace(
        'SPACECRAFT_ID = "LANDSAT_8"',
        `SPACECRAFT_ID = "LANDSAT_${number}"\n    SENSOR_ID = "${sensor}"`,
      )
      .replaceAll('BAND_4', 'BAND_3')
      .replaceAll('BAND_5', 'BAND_4')
      .replaceAll('SR_B4', 'SR_B3')
      .replaceAll('SR_B5', 'SR_B4')
    const { MemorySource } = await import('../src/source.ts')
    const primary = (t: string) => ({
      id: name,
      name,
      source: new MemorySource(new TextEncoder().encode(t)),
    })
    const context: ScientificOpenContext = {
      primary: primary(text),
      companions: {
        async resolve(req) {
          if (req.kind !== 'relative-name') throw Error()
          const band = req.name.endsWith('_B3.TIF') ? 4 : 5
          const data = readFileSync(root + mtl.replace('MTL.txt', `SR_B${band}.TIF`))
          return { name: req.name, id: req.name, source: new MemorySource(data) }
        },
      },
    }
    const doc = await landsatReader.open(context)
    expect(doc.datasets.map((d) => d.descriptor.bands[0]?.colorInterpretation)).toEqual([
      'red',
      'nir',
    ])
    const modern = await landsatReader.open(setup(mtl).context)
    try {
      const request = { products: ['ndvi'] as const, region: { x: 18, y: 17, width: 3, height: 2 } }
      expect((await analyzeSatelliteRegion(doc, request)).layers).toEqual(
        (await analyzeSatelliteRegion(modern, request)).layers,
      )
      await expect(
        landsatReader.open({ ...context, primary: primary(text.replace(`"${sensor}"`, '"OLI"')) }),
      ).rejects.toThrow()
    } finally {
      await doc.close?.()
      await modern.close?.()
    }
  },
)

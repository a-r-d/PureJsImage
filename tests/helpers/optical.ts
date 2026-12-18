import { analyzeSatelliteRegion, renderSatelliteLayer } from '../../src/geo/index.ts'
import { decodeLandsatPixelQuality, landsatReader } from '../../src/geo/readers/landsat.ts'
import { sentinel2Reader } from '../../src/geo/readers/sentinel2.ts'
import type { ScientificOpenContext } from '../../src/scientific/reader.ts'
import { northwoodWindow } from './northwood.ts'

export const missions = [
  { reader: landsatReader, primary: 'LC08_L2SP_044034_20250304_20250308_02_T1_MTL.txt' },
  { reader: sentinel2Reader, primary: 'MTD_MSIL2A.xml' },
]
export async function checkPointProduct(context: ScientificOpenContext) {
  const doc = await landsatReader.open(context)
  try {
    const sr = await doc.openDataset('SR_B4')
    const qa = await doc.openDataset('QA_PIXEL')
    for (const { descriptor } of [sr, qa]) {
      if (
        descriptor.grid.pixelRegistration !== 'pixel-is-point' ||
        descriptor.grid.pixelToWorld.join() !== '30,0,500015,0,-30,4199985' ||
        descriptor.levels.length !== 1
      )
        throw Error('Landsat center or native level mismatch')
    }
    const band = qa.descriptor.bands[0]
    if (
      !band?.categorical ||
      band.colorInterpretation !== 'mask' ||
      band.noData !== undefined ||
      band.scale !== undefined ||
      band.offset !== undefined ||
      qa.descriptor.grid.noData.kind !== 'none' ||
      sr.descriptor.bands[0]?.scale !== 0.0000275
    )
      throw Error('Invalid QA or reflectance metadata')
    const window = { x: 0, y: 0, width: 6, height: 1 }
    const words = await northwoodWindow(qa, [0], window)
    const temperature = await doc.openDataset('ST_B10')
    const uncertainty = await doc.openDataset('ST_QA')
    const aerosol = await doc.openDataset('SR_QA_AEROSOL')
    const saturation = await doc.openDataset('QA_RADSAT')
    const kelvin = temperature.descriptor.bands[0]
    const error = uncertainty.descriptor.bands[0]
    if (
      kelvin?.unit !== 'K' ||
      kelvin.scale !== 0.00341802 ||
      kelvin.offset !== 149 ||
      kelvin.noData !== 0 ||
      error?.unit !== 'K' ||
      error.scale !== 0.01 ||
      error.noData !== -9999 ||
      error.categorical ||
      uncertainty.descriptor.sampleType !== 'int16' ||
      aerosol.descriptor.sampleType !== 'uint8' ||
      (await northwoodWindow(temperature, [0], window)).join() !==
        '0,42499,42487,42472,42510,42501' ||
      (await northwoodWindow(uncertainty, [0], window)).join() !== '-9999,0,123,720,24,3' ||
      (await northwoodWindow(aerosol, [0], window)).join() !== '1,0,2,6,100,224' ||
      (await northwoodWindow(saturation, [0], window)).join() !== '0,1,2,2048,256,2305'
    )
      throw Error('Incorrect thermal calibration or quality values')
    if (
      words.join() !== '1,0,21952,55052,23826,22280' ||
      (await northwoodWindow(sr, [0], window)).join() !== '0,1,2,3,4,5'
    )
      throw Error('Incorrect quality or DN samples')
    const result = await analyzeSatelliteRegion(doc, {
      region: window,
      products: ['cloud-mask', 'surface-temperature'],
      maskClouds: true,
    })
    const [quality, thermal] = result.layers
    if (
      quality?.data.join() !== '255,0,0,1,1,1' ||
      !thermal ||
      thermal.data[1] !== Math.fround(294.26243198) ||
      !Number.isNaN(thermal.data[3]) ||
      renderSatelliteLayer(thermal).slice(0, 8).join() !== '0,0,0,0,113,200,187,255'
    )
      throw Error('Incorrect temperature or masked display')
    return words.map(decodeLandsatPixelQuality)
  } finally {
    await doc.close?.()
  }
}
// Rasterio/GDAL SHA-256 digests of little-endian uint16 arrays. See docs/geo-optical.md.
const reference = new Map<string, readonly [number, number, string, number, string]>([
  [
    'B02',
    [2, 10, 'blue', 1.5546, 'f545a75c6244ff3cb2b6a5fe11b36aca068a47f655c703c1615dd5b96c9549ca'],
  ],
  [
    'B03',
    [3, 10, 'green', 1.6146, 'accbeeb01a1d5feea11148f650b87e4425349436d375157a1edc0559b0e994f9'],
  ],
  [
    'B04',
    [4, 10, 'red', 1.6746, '85cc90ebd3231788ba8dd16aee089f698b302a47e43b6310454151597f968177'],
  ],
  [
    'B08',
    [8, 10, 'nir', 1.9146, 'd0ea38ea20a489a05780bdc3bc3e2384d5511e5848eff346085e480f49f31930'],
  ],
  [
    'B09',
    [9, 60, 'other', 0.6876, 'a548ba1cd768570e52044b48182a8afd79dc7d4056ecbe92504fa183d760e2e6'],
  ],
  [
    'B11',
    [11, 20, 'swir', 1.3224, '6ae4e9c5c2a43f6bc65cf58cb55e835f92f2d95c25203c1a657bd18d91e656a8'],
  ],
  [
    'SR_B4',
    [4, 30, 'red', 0.004875, 'abefa0f71cfac38f608c254b3de4c9de0a55e705896e3affbb3362eab23298d0'],
  ],
  [
    'SR_B5',
    [5, 30, 'nir', 0.021375, '1171431fa5d34a57b8fe64299ae0661e115c10065d304a364627ae6d05a089bc'],
  ],
])

export async function checkOptical(
  mission: (typeof missions)[number],
  context: ScientificOpenContext,
) {
  const { reader } = mission
  if (!(await reader.probe(context)).confidence) throw Error('Product probe failed')
  const doc = await reader.open(context)
  try {
    const landsat = reader === landsatReader
    const ids = doc.datasets.map((d) => d.id)
    if (!landsat) {
      const { layers } = await analyzeSatelliteRegion(doc, {
        region: { x: 1, y: 1, width: 7, height: 3 },
        products: ['ndvi', 'ndwi', 'true-color', 'false-color', 'cloud-mask'],
      })
      const [ndvi, ndwi, visible, infrared, mask] = layers
      if (
        ndvi?.data[0] !== Math.fround(2400 / 5396) ||
        ndwi?.data[0] !== Math.fround(-3000 / 4796) ||
        !visible ||
        !infrared ||
        visible.data[0] !== Math.fround(0.1498) ||
        infrared.data[0] !== Math.fround(0.3898) ||
        renderSatelliteLayer(visible).slice(0, 4).join() !== '127,76,25,255' ||
        renderSatelliteLayer(infrared).slice(0, 4).join() !== '255,127,76,255' ||
        mask?.data.slice(0, 7).join() !== '255,255,255,0,0,1,1'
      )
        throw Error('Incorrect calibrated optical indices, composites or 20 m classes')
      const scl = await doc.openDataset('SCL_20m')
      const cloud = await doc.openDataset('MSK_CLDPRB_20m')
      const water = await doc.openDataset('WVP_20m')
      const classes = scl.descriptor.bands[0]
      const wvp = water.descriptor.bands[0]
      if (
        classes?.categories?.[6]?.label !== 'SC_WATER' ||
        classes.noData !== 0 ||
        !classes.categorical ||
        classes.scale !== undefined ||
        cloud.descriptor.grid.noData.kind !== 'none' ||
        cloud.descriptor.bands[0]?.unit !== '%' ||
        wvp?.unit !== 'cm' ||
        wvp.scale !== 0.001 ||
        wvp.offset !== 0
      )
        throw Error('Wrong scene categories, cloud probability or water vapor calibration')
      for (const [ds, mod] of [
        [scl, 12],
        [cloud, 101],
        [water, 3001],
      ] as const) {
        for (const x of [0, 62, 86]) {
          const values = await northwoodWindow(ds, [0], { x, y: 0, width: 4, height: 1 })
          if (values.some((v, i) => v !== (x + i) % mod)) throw Error('Unexpected auxiliary values')
        }
      }
    }
    if (
      ids.join() !==
        (landsat ? 'SR_B4,SR_B5' : 'B02,B03,B04,B08,B09,B11,SCL_20m,WVP_20m,MSK_CLDPRB_20m') ||
      doc.metadata.calibrationApplied !== false
    )
      throw Error('Band list or value domain')
    let samples = 0
    for (const id of ids.filter((name) => reference.has(name))) {
      const ref = reference.get(id)
      if (!ref) throw Error('Missing oracle')
      const [n, res, color, last, hash] = ref
      const ds = await doc.openDataset(id)
      const { grid, spatialReference, bands, primaryLevelId } = ds.descriptor
      const band = bands[0]
      const width = 1800 / res,
        height = 1440 / res
      if (
        band?.noData !== 0 ||
        band.colorInterpretation !== color ||
        band.scale !== (landsat ? 0.0000275 : 0.0001) ||
        band.offset !== (landsat ? -0.2 : -0.1) ||
        grid.width !== width ||
        grid.height !== height ||
        grid.pixelRegistration !== 'pixel-is-area' ||
        grid.pixelToWorld.join() !== [res, 0, 500000, 0, -res, 4200000].join() ||
        spatialReference.code !== 32610 ||
        grid.noData.kind !== 'scalar' ||
        grid.noData.value !== 0
      )
        throw Error(`Unexpected ${id} metadata`)
      const view = ds.createView({
        levelId: primaryLevelId,
        spatialDimensions: ['x', 'y'],
        nonSpatial: [],
        sourceBands: [0],
      })
      const buffer = new DataView(new ArrayBuffer(2 * width * height))
      for (const region of [
        { x: 0, y: 0, width, height },
        { x: width - 5, y: height - 3, width: 5, height: 3 },
        { x: 13, y: height > 64 ? 61 : 13, width: 6, height: 6 },
      ]) {
        let count = 0
        for await (const t of view.readPixelRegion({ region })) {
          try {
            if (
              !(t.data instanceof Uint16Array) ||
              t.x < region.x ||
              t.y < region.y ||
              t.x + t.width > region.x + region.width ||
              t.y + t.height > region.y + region.height
            )
              throw Error('Invalid optical tile')
            for (let j = 0; j < t.height; j++)
              for (let i = 0; i < t.width; i++) {
                const x = t.x + i,
                  y = t.y + j,
                  v = t.data[j * t.rowStrideElements + i]
                if (v !== (x === 0 && y === 0 ? 0 : 600 * n + 37 * x + 61 * y))
                  throw Error(`Incorrect ${id} value at ${x},${y}`)
                if (!region.x) buffer.setUint16(2 * (y * width + x), v, true)
                count++
              }
          } finally {
            t.release()
          }
        }
        if (count !== region.width * region.height) throw Error('Incomplete crop')
      }
      const digest = await crypto.subtle.digest('SHA-256', buffer.buffer)
      if (
        Array.from(new Uint8Array(digest), (x) => x.toString(16).padStart(2, '0')).join('') !== hash
      )
        throw Error(`${id} does not match GDAL`)
      if (
        Math.abs(buffer.getUint16(buffer.byteLength - 2, true) * band.scale + band.offset - last) >
        1e-12
      )
        throw Error('Incorrect reflectance')
      samples += width * height
    }
    return samples
  } finally {
    await doc.close?.()
  }
}

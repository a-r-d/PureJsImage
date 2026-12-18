import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { normalizeScientificMetadataObject } from '../../scientific/dataset.ts'
import { readExactly } from '../../source.ts'
import type { GeoRasterReader } from './index.ts'
import { rmfLzw } from './rmf-lzw.ts'
import { ascii, gridView } from './terrain-grid.ts'
import { tiledRasterDocument } from './tiled-raster.ts'

const signatures = ['RSW\0', 'MTW\0', '\0WSR', '\0WTM']
const descriptor = Object.freeze({
  id: 'purejsimage/geo/rmf',
  version: '1.0.0',
  format: 'Raster Matrix Format',
  extensions: Object.freeze(['rsw', 'mtw']),
  mediaTypes: Object.freeze([]),
  capabilities: Object.freeze({ regionReads: true }),
})

function unpack(raw: Uint8Array, bits: number, little: boolean, pixels: number) {
  if (bits === 64) {
    if (little) {
      const v = gridView(raw)
      for (let k = 0; k < raw.length; k += 8) {
        const low = v.getUint32(k, true)
        v.setUint32(k, v.getUint32(k + 4, true))
        v.setUint32(k + 4, low)
      }
    }
    return raw
  }
  if (bits === 1 || bits === 4) {
    const values = new Uint8Array(pixels)
    // RSW bits start at the high end, but packed nibbles start at the low end.
    if (bits === 1) {
      for (let i = 0; i < pixels; i++) values[i] = ((raw[i >>> 3] ?? 0) >>> (7 - (i & 7))) & 1
    } else {
      for (let i = 0; i < pixels; i++) values[i] = ((raw[i >>> 1] ?? 0) >>> ((i & 1) * 4)) & 15
    }
    return values
  }
  const rgb = new Uint8Array(pixels * 3)
  const bytes = bits / 8
  for (let p = 0, i = 0; p < pixels; p++, i += bytes) {
    rgb[3 * p] = raw[i + 2] ?? 0
    rgb[3 * p + 1] = raw[i + 1] ?? 0
    rgb[3 * p + 2] = raw[i] ?? 0
  }
  return rgb
}

const reader: GeoRasterReader = {
  descriptor,
  async probe(context) {
    const source = context.primary.source
    const magic = ascii(await readExactly(source, 0, Math.min(4, source.size), context))
    return { confidence: signatures.includes(magic) ? 0.99 : 0 }
  },
  async open(context) {
    const { source } = context.primary
    const header = await readExactly(source, 0, 320, context)
    const magic = ascii(header.subarray(0, 4))
    if (!signatures.includes(magic)) throw unsupportedOperation('Expected RSW or MTW')
    const little = header[0] !== 0,
      matrix = magic.includes('M')
    const v = gridView(header)
    const word = (p: number) => v.getUint32(p, little)
    const version = word(4),
      length = word(8)
    const bits = word(52),
      height = word(56),
      width = word(60),
      cols = word(64),
      rows = word(68),
      th = word(72),
      tw = word(76)
    const start = word(104),
      size = word(108),
      codec = v.getUint8(208)
    if (
      (version !== 0x200 && version !== 0x104) ||
      (matrix ? bits !== 64 || codec !== 0 : ![1, 4, 24, 32].includes(bits)) ||
      codec > 2 ||
      (codec === 2 && bits !== 24) ||
      header[245] !== 0
    )
      throw unsupportedOperation('Unsupported RMF variant, depth, inversion or compression')
    if (
      !width ||
      !height ||
      !tw ||
      !th ||
      cols !== Math.ceil(width / tw) ||
      rows !== Math.ceil(height / th) ||
      word(80) !== height - (rows - 1) * th ||
      word(84) !== width - (cols - 1) * tw
    )
      throw invalidInput('Invalid RMF tile geometry')
    if (tw > 1048576 / th || cols > 1048576 / rows)
      throw limitExceeded('RMF tile or directory exceeds the supported limit')
    if (bits < 8 && ((tw * bits) % 8 || (word(84) * bits) % 8))
      throw unsupportedOperation('Packed RMF rows must end on a byte boundary')
    if (length > source.size || size !== cols * rows * 8 || start < 320 || start + size > length)
      throw invalidInput('Invalid RMF tile directory')
    if (bits < 8 && (word(96) < 320 || word(100) < 4 * (1 << bits) || word(96) + word(100) > start))
      throw invalidInput('Invalid RMF palette')
    const noData = v.getFloat64(296, little)
    if (
      !Number.isFinite(noData) ||
      (!matrix && (!Number.isInteger(noData) || noData < 0 || noData > 255))
    )
      throw invalidInput('Invalid RMF no-data marker')
    const step = v.getFloat64(152, little),
      bottom = v.getFloat64(160, little),
      left = v.getFloat64(168, little)
    const registered = v.getUint8(244)
    if (
      registered > 1 ||
      (registered &&
        (!Number.isFinite(left) || !Number.isFinite(bottom + height * step) || !(step > 0)))
    )
      throw invalidInput('Invalid RMF registration')
    const table = gridView(await readExactly(source, start, size, context))
    const compression = codec === 1 ? 'LZW' : codec === 2 ? 'JPEG' : 'none'
    return tiledRasterDocument(context, descriptor, 'rmf', {
      width,
      height,
      tileWidth: tw,
      tileHeight: th,
      little,
      compression,
      noData,
      bands: matrix ? ['elevation'] : bits < 8 ? ['palette'] : ['red', 'green', 'blue'],
      type: matrix ? 'float64' : 'uint8',
      ...(matrix && word(304) === 0 ? { unit: 'm' } : {}),
      transform: registered ? [step, 0, left, 0, -step, bottom + step * height] : undefined,
      metadata: normalizeScientificMetadataObject({
        version,
        compression,
        bits,
        projection: v.getInt32(128, little),
        mapType: v.getInt32(124, little),
        epsg: word(132),
        overviewOffset: word(12),
        registered: !!registered,
      }),
      async readTile(index, w, h, options) {
        const offset = table.getUint32(index * 8, little),
          n = table.getUint32(index * 8 + 4, little)
        const decoded = Math.ceil((w * h * bits) / 8)
        if (!n && !offset) throw unsupportedOperation('Sparse RMF tiles are unsupported')
        if (!n || offset < start + size || offset + n > length || n > decoded)
          throw invalidInput('Invalid RMF tile extent')
        const payload = await readExactly(source, offset, n, options)
        throwIfAborted(options.signal)
        // Writers can store an incompressible tile verbatim, even in a JPEG file.
        if (n === decoded)
          return unpack(matrix && little ? new Uint8Array(payload) : payload, bits, little, w * h)
        if (codec === 1) return unpack(rmfLzw(payload, decoded), bits, little, w * h)
        if (codec !== 2) throw invalidInput('Truncated RMF tile')
        const { rmfJpeg } = await import('./raster-jpeg.ts')
        const stride = Math.ceil(w / 4) * 4
        if (stride < 8 || stride * h > 1048576)
          throw unsupportedOperation('Unsupported padded RMF JPEG tile dimensions')
        const rgb = await rmfJpeg(payload, stride, h)
        if (stride === w) return rgb
        for (let y = 1; y < h; y++) rgb.copyWithin(y * w * 3, y * stride * 3, (y * stride + w) * 3)
        return rgb.subarray(0, 3 * w * h)
      },
    })
  },
}
export const rmfReader = Object.freeze(reader)

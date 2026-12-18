import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { normalizeScientificMetadataObject } from '../../scientific/dataset.ts'
import { readExactly } from '../../source.ts'
import type { GeoAffineTransform } from '../contracts.ts'
import { hfaBlock } from './hfa-block.ts'
import type { GeoRasterReader } from './index.ts'
import { ascii, gridView } from './terrain-grid.ts'
import { tiledRasterDocument } from './tiled-raster.ts'

const signature = 'EHFA_HEADER_TAG\0'
const descriptor = Object.freeze({
  id: 'purejsimage/geo/hfa',
  version: '1.0.0',
  format: 'ERDAS IMAGINE',
  extensions: Object.freeze(['img']),
  mediaTypes: Object.freeze([]),
  capabilities: Object.freeze({ regionReads: true }),
})

// HFA embeds a type dictionary. Validate the record layouts this reader
// understands before interpreting fixed offsets. Never evaluate type text.
function requireType(dictionary: string, name: string, fields: string) {
  const target = `}${name},`
  const end = dictionary.indexOf(target)
  if (
    end < 0 ||
    dictionary.indexOf(target, end + 1) >= 0 ||
    !dictionary.slice(0, end).endsWith(`{${fields},`)
  )
    throw unsupportedOperation(`Unsupported HFA layout for ${name}`)
}

function mapInfo(data: Uint8Array, start: number, width: number, height: number) {
  const v = gridView(data)
  let offset = 0
  function payload(text: boolean) {
    if (offset + 8 > data.length) throw invalidInput('Truncated HFA map info')
    const count = v.getUint32(offset, true),
      ptr = v.getUint32(offset + 4, true)
    offset += 8
    const size = text ? count : 16
    if ((!text && count !== 1) || ptr !== start + offset || offset + size > data.length)
      throw invalidInput('Invalid HFA map pointer')
    offset += size
    return offset - size
  }
  function name() {
    const p = payload(true)
    return ascii(data.subarray(p, offset)).replace(/\0+$/u, '')
  }
  const projection = name()
  const ul = payload(false),
    lr = payload(false),
    step = payload(false)
  const unit = name()
  const x = v.getFloat64(ul, true),
    y = v.getFloat64(ul + 8, true)
  const dx = v.getFloat64(step, true),
    dy = v.getFloat64(step + 8, true)
  const right = v.getFloat64(lr, true),
    bottom = v.getFloat64(lr + 8, true)
  if (
    offset !== data.length ||
    ![x, y, dx, dy, right, bottom].every(Number.isFinite) ||
    dx <= 0 ||
    dy <= 0 ||
    Math.abs(x + (width - 1) * dx - right) > dx * 1e-6 ||
    Math.abs(y - (height - 1) * dy - bottom) > dy * 1e-6
  )
    throw unsupportedOperation('Expected north-up HFA map centers with consistent spacing')
  const transform: GeoAffineTransform = [dx, 0, x - dx / 2, 0, -dy, y + dy / 2]
  return { transform, projection, unit }
}

interface Entry {
  kind: string
  name: string
  child: number
  start: number
  size: number
}
const reader: GeoRasterReader = {
  descriptor,
  async probe(context) {
    const { source } = context.primary
    return {
      confidence:
        ascii(await readExactly(source, 0, Math.min(source.size, 16), context)) === signature
          ? 0.99
          : 0,
    }
  },
  async open(context) {
    const { source } = context.primary
    const read = (offset: number, n: number) => readExactly(source, offset, n, context)
    const file = await read(0, 20)
    if (ascii(file.subarray(0, 16)) !== signature) throw unsupportedOperation('Expected HFA header')
    const h = gridView(await read(gridView(file).getUint32(16, true), 18))
    if (h.getUint32(0, true) !== 1 || h.getUint16(12, true) !== 128)
      throw unsupportedOperation('Expected HFA version 1 with 128-byte entries')
    const dictStart = h.getUint32(14, true)
    if (!dictStart || dictStart >= source.size) throw invalidInput('Invalid HFA dictionary address')
    let text = ''
    const limit = Math.min(65536, source.size - dictStart)
    for (let pos = 0; pos < limit; pos += 4096) {
      text += ascii(await read(dictStart + pos, Math.min(4096, limit - pos)))
      if (text.includes(',.')) break
    }
    const end = text.indexOf(',.')
    if (end === -1) throw unsupportedOperation('Missing HFA dictionary terminator within 64 KiB')
    const dict = text.slice(0, end + 1)
    requireType(
      dict,
      'Eimg_Layer',
      '1:lwidth,1:lheight,1:e3:thematic,athematic,fft of real-valued data,layerType,1:e13:u1,u2,u4,u8,s8,u16,s16,u32,s32,f32,f64,c64,c128,pixelType,1:lblockWidth,1:lblockHeight',
    )
    requireType(
      dict,
      'Edms_State',
      '1:lnumvirtualblocks,1:lnumobjectsperblock,1:lnextobjectnum,1:e2:no compression,RLC compression,compressionType,0:poEdms_VirtualBlockInfo,blockinfo,0:poEdms_FreeIDList,freelist,1:tmodTime',
    )
    requireType(
      dict,
      'Edms_VirtualBlockInfo',
      '1:sfileCode,1:Loffset,1:lsize,1:e2:false,true,logvalid,1:e2:no compression,ESRI GRID compression,compressionType',
    )
    const visited = new Set<number>()
    async function siblings(offset: number) {
      const entries: Entry[] = []
      while (offset) {
        if (visited.has(offset)) throw invalidInput('Cycle in HFA directory')
        if (visited.size >= 512) throw limitExceeded('HFA exceeds 512 directory entries')
        visited.add(offset)
        const bytes = await read(offset, 128),
          v = gridView(bytes)
        const field = (p: number, n: number) => ascii(bytes.subarray(p, p + n)).split('\0')[0] ?? ''
        const start = v.getUint32(16, true),
          size = v.getUint32(20, true)
        if (start + size > source.size) throw invalidInput('HFA entry exceeds file size')
        entries.push({
          kind: field(88, 32),
          name: field(24, 64),
          child: v.getUint32(12, true),
          start,
          size,
        })
        offset = v.getUint32(0, true)
      }
      return entries
    }
    const roots = await siblings(h.getUint32(8, true))
    const root = roots[0]
    if (roots.length !== 1 || root?.kind !== 'root') throw invalidInput('Missing HFA root')
    const layers = (await siblings(root.child)).filter((e) => e.kind === 'Eimg_Layer')
    const layer = layers[0]
    if (layers.length !== 1 || !layer || layer.size !== 20)
      throw unsupportedOperation('Expected one HFA layer')
    const lv = gridView(await read(layer.start, layer.size))
    const width = lv.getUint32(0, true),
      height = lv.getUint32(4, true),
      kind = lv.getUint16(8, true),
      sample = lv.getUint16(10, true),
      tw = lv.getUint32(12, true),
      th = lv.getUint32(16, true)
    if (!width || !height || !tw || !th) throw invalidInput('Invalid HFA dimensions')
    if (kind > 1 || ![3, 8, 9].includes(sample))
      throw unsupportedOperation('Unsupported HFA sample type')
    const count = Math.ceil(width / tw) * Math.ceil(height / th)
    if (count > 1048576 || tw > 1048576 / th)
      throw limitExceeded('HFA tile or directory exceeds the supported limit')
    const fields = await siblings(layer.child)
    function single(type: string) {
      const list = fields.filter((e) => e.kind === type)
      if (list.length > 1) throw invalidInput(`Duplicate HFA layer field ${type}`)
      return list[0]
    }
    if (fields.some((e) => e.kind === 'ImgExternalRaster' || e.name === 'MapToPixelXForm'))
      throw unsupportedOperation('HFA external or transformed layer')
    const state = single('Edms_State')
    if (state?.name !== 'RasterDMS')
      throw unsupportedOperation('HFA layer requires internal tile storage')
    if (state.size !== 38 + count * 14) throw invalidInput('Invalid HFA tile table length')
    const table = gridView(await read(state.start, 22 + count * 14))
    if (
      table.getUint32(0, true) !== count ||
      table.getUint32(4, true) !== tw * th ||
      table.getUint32(14, true) !== count ||
      table.getUint32(18, true) !== state.start + 22 ||
      table.getUint16(12, true) > 1
    )
      throw invalidInput('Invalid HFA tile table')
    const map = single('Eprj_MapInfo')
    if (map) {
      requireType(
        dict,
        'Eprj_MapInfo',
        '0:pcproName,1:*oEprj_Coordinate,upperLeftCenter,1:*oEprj_Coordinate,lowerRightCenter,1:*oEprj_Size,pixelSize,0:pcunits',
      )
      requireType(dict, 'Eprj_Coordinate', '1:dx,1:dy')
      requireType(dict, 'Eprj_Size', '1:dwidth,1:dheight')
      if (map.size > 65536) throw limitExceeded('HFA map info exceeds 64 KiB')
    }
    const info = map
      ? mapInfo(await read(map.start, map.size), map.start, width, height)
      : undefined
    const missing = single('Eimg_NonInitializedValue')
    let noData: number | undefined
    if (missing) {
      requireType(dict, 'Eimg_NonInitializedValue', '1:*bvalueBD')
      if (missing.size !== 21 && missing.size !== 28)
        throw unsupportedOperation('Expected a scalar HFA byte or double marker')
      const n = gridView(await read(missing.start, missing.size))
      if (
        n.getUint32(0, true) !== 1 ||
        n.getUint32(4, true) !== missing.start + 8 ||
        n.getUint32(8, true) !== 1 ||
        n.getUint32(12, true) !== 1 ||
        n.getUint16(16, true) !== (missing.size === 21 ? 3 : 10)
      )
        throw invalidInput('Invalid HFA marker')
      noData = missing.size === 21 ? n.getUint8(20) : n.getFloat64(20, true)
      if (!Number.isFinite(noData)) throw unsupportedOperation('Expected a finite HFA marker')
    }
    return tiledRasterDocument(context, descriptor, 'hfa', {
      width,
      height,
      tileWidth: tw,
      tileHeight: th,
      little: true,
      type: sample === 3 ? 'uint8' : sample === 8 ? 'int32' : 'float32',
      bands: [kind === 0 ? 'palette' : 'undefined'],
      noData,
      transform: info?.transform,
      compression: table.getUint16(12, true) ? 'RLC' : 'none',
      metadata: normalizeScientificMetadataObject({
        layer: layer.name,
        thematic: kind === 0,
        ...(info ? { projection: info.projection, mapUnit: info.unit } : {}),
      }),
      async readTile(index, w, h, options) {
        const p = 22 + 14 * index
        const start = table.getUint32(p + 2, true),
          size = table.getUint32(p + 6, true),
          compression = table.getUint16(p + 12, true)
        if (table.getUint16(p, true) || table.getUint16(p + 10, true) !== 1 || compression > 1)
          throw unsupportedOperation('HFA block requires a valid internal tile')
        if (!start || !size || start + size > source.size || size > 13 + tw * th * 8)
          throw invalidInput('Invalid HFA tile extent')
        const data = await readExactly(source, start, size, options)
        throwIfAborted(options.signal)
        return hfaBlock(data, compression === 1, sample === 3 ? 1 : 4, tw, th, w, h)
      },
    })
  },
}
export const hfaReader = Object.freeze(reader)

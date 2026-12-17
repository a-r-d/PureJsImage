import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { parseXmlDocument, type XmlElement } from '../../xml.ts'
import type { ScientificAxisDescriptor } from '../dataset.ts'
import { checkExtent, indexAxis, uint64, viewOf } from './microscopy-shared.ts'

interface Fields {
  readonly values: Map<string, number>
  readonly groups: Map<string, Fields[]>
}

const fields = (): Fields => ({ values: new Map(), groups: new Map() })
const utf16 = new TextDecoder('utf-16le')
const relevant = new Set([
  'uiWidth',
  'uiHeight',
  'uiWidthBytes',
  'uiComp',
  'uiBpcInMemory',
  'uiBpcSignificant',
  'uiSequenceCount',
  'eCompression',
  'ePixelType',
  'dCalibration',
  'dAspect',
  'bValid',
  'uiNextLevelCount',
  'uiRepeatCount',
  'eType',
  'uiCount',
  'dStart',
  'dPeriod',
  'dZStep',
  'bZInverted',
])

const add = (target: Fields, key: string, value: number) => {
  if (target.values.has(key)) throw invalidInput(`Duplicate ND2 field ${key}`)
  target.values.set(key, value)
}

// XML and CLx use the same experiment tree. Skip camera settings, descriptions,
// stimulation data and other subtrees unrelated to array dimensions.
const groupName = (key: string) =>
  key === '' ||
  key === 'no_name' ||
  key === 'ppNextLevelEx' ||
  key === 'uLoopPars' ||
  key === 'pPeriod' ||
  key === 'pPeriodValid' ||
  /^_\d+$/.test(key)
const addGroup = (target: Fields, key: string, value: Fields) => {
  const name = key === 'no_name' ? '' : key
  const group = target.groups.get(name) ?? []
  group.push(value)
  target.groups.set(name, group)
}

const xmlFields = (root: XmlElement): Fields => {
  const target = fields()
  for (const node of root.children) {
    const key = node.name
    if (node.attributes.value !== undefined) {
      if (!relevant.has(key) && !/^_\d+$/.test(key)) continue
      const raw = node.attributes.value
      if (!raw.trim()) throw invalidInput('Empty numeric ND2 field')
      add(target, key, raw === 'true' ? 1 : raw === 'false' ? 0 : Number(raw))
    } else if (groupName(key)) {
      addGroup(target, key, xmlFields(node))
    }
  }
  return target
}

// Each CLx list stores a byte extent relative to its type byte, followed by
// one eight-byte index record per child. Child payloads may contain lists.
const binaryFields = (data: Uint8Array, expected: string): Fields => {
  const view = viewOf(data)
  const root = fields()
  let remaining = 65536
  const parse = (start: number, bound: number, parent: Fields, depth: number): number => {
    if (depth > 48 || --remaining < 0)
      throw limitExceeded('ND2 metadata nesting or entry limit exceeded')
    checkExtent(start, 2, bound)
    const type = data[start]
    const length = (data[start + 1] ?? 0) * 2
    checkExtent(start + 2, length, bound)
    let pos = start + 2 + length
    const key = utf16.decode(data.subarray(start + 2, pos)).replace(/\0$/, '')
    if (depth === 0 && (key !== expected || type !== 11))
      throw unsupportedOperation('Unexpected ND2 metadata list')
    if (type === 11) {
      checkExtent(pos, 12, bound)
      const count = view.getUint32(pos, true)
      const extent = uint64(view, pos + 4)
      checkExtent(start, extent, bound)
      const end = start + extent
      pos += 12
      if (pos > end || count > Math.floor((end - pos) / 2))
        throw invalidInput('Invalid ND2 list size')
      checkExtent(end, count * 8, bound)
      if (depth === 0 || groupName(key)) {
        const target = depth === 0 ? root : fields()
        if (depth > 0) addGroup(parent, key, target)
        for (let i = 0; i < count; i++) pos = parse(pos, end, target, depth + 1)
        if (pos !== end) throw invalidInput('Inconsistent ND2 list extent')
      }
      return end + count * 8
    }
    if (type === 8) {
      while (pos + 2 <= bound) {
        if (view.getUint16(pos, true) === 0) return pos + 2
        pos += 2
      }
      throw invalidInput('Unterminated ND2 string')
    }
    if (type === 9) {
      checkExtent(pos, 8, bound)
      const bytes = uint64(view, pos)
      checkExtent(pos + 8, bytes, bound)
      return pos + 8 + bytes
    }
    const size = type === 1 ? 1 : type === 2 || type === 3 ? 4 : 8
    checkExtent(pos, size, bound)
    if (type === undefined || type < 1 || type > 7)
      throw unsupportedOperation('Unsupported ND2 metadata field')
    if (relevant.has(key) || /^_\d+$/.test(key)) {
      const value =
        type === 1
          ? view.getUint8(pos)
          : type === 2
            ? view.getInt32(pos, true)
            : type === 3
              ? view.getUint32(pos, true)
              : type === 6
                ? view.getFloat64(pos, true)
                : Number(view.getBigUint64(pos, true))
      add(parent, key, value)
    }
    return pos + size
  }
  parse(0, data.length, root, 0)
  return root
}

export const nd2Fields = (data: Uint8Array, expected: string, xml: boolean): Fields => {
  if (!xml) return binaryFields(data, expected)
  const wrapper = parseXmlDocument(new TextDecoder().decode(data), {
    maxElements: 65536,
    maxDepth: 48,
    maxCharacters: 4_194_304,
  })
  const root = wrapper.children[0]
  if (wrapper.name !== 'variant' || !root || wrapper.children.length !== 1)
    throw invalidInput('Invalid ND2 XML variant')
  return xmlFields(root)
}

export const nd2SpatialAxis = (
  id: 'x' | 'y',
  length: number,
  calibration: Fields | undefined,
  resourceId: string,
  locator: string,
): ScientificAxisDescriptor => {
  const axis = indexAxis(id, length, 'space')
  if (calibration?.values.get('bValid') !== 1) return axis
  const scale = calibration.values.get('dCalibration') ?? 0
  const aspect = calibration.values.get('dAspect') ?? 1
  // The direction of the aspect ratio is not specified in older versions.
  if (!Number.isFinite(scale) || scale <= 0 || aspect !== 1) return axis
  return {
    ...axis,
    unit: 'µm',
    coordinates: { type: 'linear', origin: 0, step: scale },
    calibration: { kind: 'embedded', resourceId, locator: `${locator}/dCalibration` },
  }
}

interface Loop {
  readonly id: 'z' | 'time' | 'position'
  readonly length: number
  readonly params: Fields
}

const single = (root: Fields, key: string) => {
  const list = root.groups.get(key)
  return list?.length === 1 ? list[0] : undefined
}

// Non-equidistant time loops may have disabled acquisition periods. The
// parent's uiCount can include those periods, so count the enabled ones.
const periods = (params: Fields) => {
  const table = single(params, 'pPeriod')
  const enabled = single(params, 'pPeriodValid')
  if (!table || !enabled) return 0
  let count = 0
  for (const key of table.groups.keys()) {
    if (!enabled.values.has(key)) return 0
    if (enabled.values.get(key) === 1) {
      const n = single(table, key)?.values.get('uiCount')
      if (!n || n < 1 || !Number.isSafeInteger(n)) return 0
      count += n
    }
  }
  return count
}

const frameLoops = (experiment: Fields | undefined, frames: number) => {
  const loops: Loop[] = []
  let root = experiment
  let product = 1
  while (root) {
    const repeat = root.values.get('uiRepeatCount') ?? 1
    if (repeat !== 1 && repeat !== product) return []
    const type = root.values.get('eType')
    const group = single(root, 'uLoopPars')
    if (!group) return []
    const params = single(group, '') ?? group
    // A spectral loop describes the components already interleaved per pixel.
    if (type !== 6) {
      const id =
        type === 1 || type === 8 ? 'time' : type === 2 ? 'position' : type === 4 ? 'z' : undefined
      const length = type === 8 ? periods(params) : params.values.get('uiCount')
      if (
        !id ||
        !length ||
        length < 1 ||
        !Number.isSafeInteger(length) ||
        loops.some((loop) => loop.id === id)
      )
        return []
      product *= length
      if (product > frames) return []
      if (length > 1) loops.push({ id, length, params })
    }
    const next = single(root, 'ppNextLevelEx')
    const count = root.values.get('uiNextLevelCount') ?? (next?.groups.size ? 1 : 0)
    if (count === 0) break
    root = next && single(next, '')
    if (!root || count !== 1) return []
  }
  return product === frames ? loops : []
}

export const nd2FrameAxes = (
  experiment: Fields | undefined,
  frames: number,
  resourceId: string,
  locator: string,
  times: Uint8Array | undefined,
) => {
  const axes: ScientificAxisDescriptor[] = []
  const loops = frameLoops(experiment, frames)
  if (loops.length === 0) return frames > 1 ? [indexAxis('frame', frames)] : []
  // The innermost acquisition loop increments fastest in ImageDataSeq.
  let stride = 1
  for (const { id, length, params } of loops.reverse()) {
    const axis = indexAxis(id, length, id === 'z' ? 'space' : id === 'time' ? 'time' : 'index')
    const step = params.values.get(id === 'z' ? 'dZStep' : 'dPeriod')
    if (id === 'time' && times?.byteLength === frames * 8) {
      const view = viewOf(times)
      const values = Array.from({ length }, (_, i) => view.getFloat64(i * stride * 8, true))
      if (values.every((v, i) => Number.isFinite(v) && (!i || v > (values[i - 1] ?? v)))) {
        axes.push({
          ...axis,
          unit: 'ms',
          coordinates: { type: 'lookup', values },
          calibration: {
            kind: 'embedded',
            resourceId,
            locator: 'CustomData|AcqTimesCache!',
            note: 'Start of the first acquisition at each time point.',
          },
        })
        stride *= length
        continue
      }
    }
    if (id !== 'position' && step !== undefined && Number.isFinite(step) && step > 0) {
      const spacing = id === 'z' && params.values.get('bZInverted') === 1 ? -step : step
      axes.push({
        ...axis,
        unit: id === 'z' ? 'µm' : 'ms',
        coordinates: { type: 'linear', origin: 0, step: spacing },
        calibration: {
          kind: 'embedded',
          resourceId,
          locator: locator + (id === 'z' ? '/dZStep' : '/dPeriod'),
          note: 'Nominal spacing relative to the first sample.',
        },
      })
    } else axes.push(axis)
    stride *= length
  }
  return axes
}

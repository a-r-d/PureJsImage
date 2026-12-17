import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { type ImageSource, readExactly } from '../../source.ts'
import type { NormalizedScientificPlaneReadRequest } from '../dataset.ts'
import type { ScientificOpenContext } from '../reader.ts'

// Prophesee EVT 3.0 and RAW header specifications:
// https://docs.prophesee.ai/stable/data/encoding_formats/evt3.html
// https://docs.prophesee.ai/stable/data/file_formats/raw.html
const headerLimit = 16_384
const blockBytes = 131_072
const wordLimit = 268_435_456
export const evt3EventLimit = 268_435_456

export const evt3Prefix = (bytes: Uint8Array) => bytes[0] === 37 && bytes[1] === 32

export const evt3Signature = (bytes: Uint8Array) => {
  if (!evt3Prefix(bytes)) return false
  const text = new TextDecoder().decode(bytes)
  return /^% (?:format EVT3(?:;[^\n]*)?|evt 3\.0)\r?$/m.test(text)
}

const dimension = (value: string) => {
  if (!/^\d+$/.test(value) || Number(value) < 1) throw invalidInput('Invalid EVT3 sensor size')
  if (Number(value) > 2048) throw limitExceeded('EVT3 sensor address exceeds 11 bits')
  return Number(value)
}

const header = (bytes: Uint8Array) => {
  const fields = new Map<string, string>()
  const decoder = new TextDecoder()
  let offset = 0
  while (bytes[offset] === 37 && bytes[offset + 1] === 32) {
    const end = bytes.indexOf(10, offset + 2)
    if (end >= headerLimit || (end < 0 && bytes.length >= headerLimit))
      throw limitExceeded('EVT3 RAW header exceeds 16 KiB')
    if (end < 0) throw invalidInput('Unterminated EVT3 RAW header')
    const line = decoder.decode(bytes.subarray(offset + 2, end)).replace(/\r$/, '')
    offset = end + 1
    if (line === 'end') break
    const space = line.indexOf(' ')
    if (space < 1 || !/^[ -~]+$/.test(line)) throw invalidInput('Invalid EVT3 RAW header')
    const key = line.slice(0, space)
    if (fields.has(key)) throw invalidInput('Duplicate EVT3 RAW header field')
    fields.set(key, line.slice(space + 1))
  }
  const evt = fields.get('evt')
  const format = fields.get('format')
  const [version, ...parameters] = format?.split(';') ?? []
  if (!evt && !format) throw invalidInput('Missing EVT3 RAW encoding')
  if ((evt !== undefined && evt !== '3.0') || (format !== undefined && version !== 'EVT3'))
    throw unsupportedOperation('Expected EVT3 RAW encoding')
  for (const key of ['endianness', 'endian', 'byte_order']) {
    const order = fields.get(key)
    if (order !== undefined && !/^little(?:-endian)?$/i.test(order))
      throw unsupportedOperation('EVT3 requires little-endian words')
  }
  let width: number | undefined
  let height: number | undefined
  for (const parameter of parameters) {
    const [key, value, extra] = parameter.split('=')
    if (!value || extra !== undefined) throw invalidInput('Invalid EVT3 format parameter')
    if (key === 'width' && width === undefined) width = dimension(value)
    else if (key === 'height' && height === undefined) height = dimension(value)
    else throw unsupportedOperation('Unknown or repeated EVT3 format parameter')
  }
  if ((width === undefined) !== (height === undefined))
    throw invalidInput('Incomplete EVT3 format geometry')
  const geometry = fields.get('geometry')
  if (geometry !== undefined) {
    const [x, y, extra] = geometry.split('x')
    if (!x || !y || extra !== undefined) throw invalidInput('Invalid EVT3 geometry')
    const w = dimension(x)
    const h = dimension(y)
    if (width !== undefined && (width !== w || height !== h))
      throw invalidInput('Conflicting EVT3 sensor dimensions')
    width = w
    height = h
  }
  if (!width || !height) throw unsupportedOperation('EVT3 requires explicit sensor geometry')
  return { width, height, offset }
}

interface DecoderState {
  high: number
  rollovers: number
  timeUs: number
  system: number
  y: number
  vectorX: number
  vectorOn: boolean
  previous: number
}

interface Block {
  readonly offset: number
  readonly length: number
  readonly firstUs: number
  readonly lastUs: number
  readonly state: DecoderState
}

export type Evt3Polarity = 'all' | 'on' | 'off'

interface Selection {
  readonly fromUs: number
  readonly toUs: number
  readonly polarity: Evt3Polarity
  readonly plane: NormalizedScientificPlaneReadRequest
  readonly counts: DataView
}

// The same word decoder validates the recording on open and replays selected
// blocks into an XY count map. Only CD events contribute to counts and bounds.
const decode = (
  bytes: Uint8Array,
  state: DecoderState,
  width: number,
  height: number,
  target?: Selection,
) => {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let firstUs = Infinity
  let lastUs = -1
  let events = 0
  let onEvents = 0
  for (let i = 0; i < bytes.length; i += 2) {
    const word = data.getUint16(i, true)
    const type = word >>> 12
    const payload = word & 4095
    const previous = state.previous
    state.previous = type
    if (previous === 3 && type !== 4 && type !== 5)
      throw invalidInput('EVT3 vector base without a vector')
    if (type === 8) {
      // Repeated high words are a heartbeat, not a change to the low bits.
      if (payload === state.high) continue
      if (payload < state.high) {
        if (state.high !== 4095 || payload !== 0)
          throw unsupportedOperation('EVT3 clock moved backwards without a full rollover')
        state.rollovers++
      }
      state.high = payload
      state.timeUs = -1
      continue
    }
    if (type === 6) {
      if (state.high < 0) throw invalidInput('EVT3 low timestamp without a high word')
      state.timeUs = (state.rollovers * 4096 + state.high) * 4096 + payload
      continue
    }
    if (type === 0) {
      const system = payload >>> 11
      if (state.system !== -1 && state.system !== system)
        throw unsupportedOperation('EVT3 requires a single sensor')
      state.system = system
      state.y = payload & 2047
      if (state.y >= height) throw invalidInput('EVT3 row exceeds sensor height')
      continue
    }
    if (type === 3) {
      state.vectorX = payload & 2047
      state.vectorOn = (payload & 2048) !== 0
      if (state.vectorX >= width) throw invalidInput('EVT3 vector base exceeds sensor width')
      continue
    }
    // Trigger, monitoring and continuation words never encode CD pixels.
    if (type === 10 || type === 14) continue
    if (type === 7 || type === 15) {
      if (previous !== 14 && previous !== 15 && previous !== 7)
        throw invalidInput('Unexpected EVT3 continuation')
      if (type === 7 && payload > 15) throw invalidInput('Invalid EVT3 four-bit continuation')
      continue
    }
    let x: number
    let on: boolean
    let mask: number
    if (type === 2) {
      x = payload & 2047
      on = (payload & 2048) !== 0
      mask = 1
    } else if (type === 4 || type === 5) {
      if (previous !== 3 && previous !== 4 && previous !== 5)
        throw invalidInput('EVT3 vector without a base')
      if (type === 5 && payload > 255) throw invalidInput('Invalid EVT3 eight-bit vector')
      x = state.vectorX
      on = state.vectorOn
      mask = payload
      state.vectorX += type === 4 ? 12 : 8
    } else throw unsupportedOperation(`Reserved EVT3 word type ${type}`)
    const { timeUs, y } = state
    if (timeUs < 0 || y < 0) throw invalidInput('EVT3 event lacks a timestamp or row')
    if (mask === 0) continue
    firstUs = Math.min(firstUs, timeUs)
    lastUs = Math.max(lastUs, timeUs)
    const selected =
      target &&
      timeUs >= target.fromUs &&
      timeUs <= target.toUs &&
      (target.polarity === 'all' || on === (target.polarity === 'on')) &&
      y >= target.plane.y &&
      y < target.plane.y + target.plane.height
    for (; mask; mask >>>= 1, x++) {
      if ((mask & 1) === 0) continue
      if (x >= width) throw invalidInput('EVT3 event exceeds sensor width')
      events++
      if (on) onEvents++
      if (!selected) continue
      const { plane, counts } = target
      if (x < plane.x || x >= plane.x + plane.width) continue
      const offset = ((y - plane.y) * plane.width + (x - plane.x)) * 4
      counts.setUint32(offset, counts.getUint32(offset) + 1)
    }
  }
  return { firstUs, lastUs, events, onEvents }
}

export const indexEvt3 = async (context: Readonly<ScientificOpenContext>, maxEvents: number) => {
  const { source } = context.primary
  throwIfAborted(context.signal)
  const prefix = await readExactly(source, 0, Math.min(source.size, headerLimit + 2), context)
  const { offset, width, height } = header(prefix)
  const words = (source.size - offset) / 2
  if (words > wordLimit) throw limitExceeded('EVT3 recording exceeds 512 MiB of event data')
  if (!words || !Number.isSafeInteger(words)) throw invalidInput('Incomplete EVT3 recording')
  const blocks: Block[] = []
  const state: DecoderState = {
    high: -1,
    rollovers: 0,
    timeUs: -1,
    system: -1,
    y: -1,
    vectorX: -1,
    vectorOn: false,
    previous: -1,
  }
  let firstUs = Infinity
  let lastUs = -1
  let events = 0
  let onEvents = 0
  for (let pos = offset; pos < source.size; pos += blockBytes) {
    throwIfAborted(context.signal)
    const length = Math.min(source.size - pos, blockBytes)
    const bytes = await readExactly(source, pos, length, context)
    throwIfAborted(context.signal)
    const saved = { ...state }
    const block = decode(bytes, state, width, height)
    if (!block.events) continue
    events += block.events
    onEvents += block.onEvents
    if (events > maxEvents) throw limitExceeded(`EVT3 recording exceeds ${maxEvents} CD events`)
    firstUs = Math.min(firstUs, block.firstUs)
    lastUs = Math.max(lastUs, block.lastUs)
    blocks.push({ offset: pos, length, state: saved, firstUs: block.firstUs, lastUs: block.lastUs })
  }
  if (state.previous === 3) throw invalidInput('Incomplete EVT3 vector')
  if (!events) throw invalidInput('EVT3 recording contains no CD events')
  return {
    width,
    height,
    firstUs,
    lastUs,
    rollovers: state.rollovers,
    words,
    events,
    onEvents,
    blocks,
  }
}

export type Evt3Index = Awaited<ReturnType<typeof indexEvt3>>

export const evt3Map = async (
  source: ImageSource,
  index: Evt3Index,
  request: Omit<Selection, 'counts'>,
) => {
  const { plane, fromUs, toUs } = request
  throwIfAborted(plane.signal)
  const data = new Uint8Array(plane.width * plane.height * 4)
  const target = { ...request, counts: new DataView(data.buffer) }
  for (const block of index.blocks) {
    // Low words can be nonmonotonic within a high period. Test both bounds
    // of each block rather than stopping on the first event after the window.
    if (block.lastUs < fromUs || block.firstUs > toUs) continue
    const bytes = await readExactly(source, block.offset, block.length, plane)
    throwIfAborted(plane.signal)
    decode(bytes, { ...block.state }, index.width, index.height, target)
  }
  return data
}

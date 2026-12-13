import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { type RasterSampleType, rasterSampleBytes } from '../../raster.ts'

export interface AsdfTreeLimits {
  readonly maxHeaderBytes: number
  readonly maxBlocks: number
  readonly maxArrays: number
  readonly maxDimensions: number
  readonly maxElements: number
}

export interface AsdfArray {
  readonly path: string
  readonly tag: string
  readonly source: number | string
  readonly strides?: readonly number[]
  readonly offset: number
  readonly shape: readonly number[]
  readonly datatype: RasterSampleType
  readonly byteorder: 'big' | 'little'
  readonly byteLength: number
}

export interface AsdfTree {
  readonly fileVersion: string
  readonly standardVersion?: string
  readonly rootTag: string
  readonly arrays: readonly AsdfArray[]
}

const numericTypes: readonly RasterSampleType[] = [
  'uint8',
  'uint16',
  'uint32',
  'uint64',
  'int8',
  'int16',
  'int32',
  'int64',
  'float16',
  'float32',
  'float64',
]

const decimal = (text: string, field: string): number => {
  if (!/^(0|[1-9][0-9]*)$/u.test(text)) throw invalidInput(`Invalid ASDF ${field}`)
  const value = Number(text)
  if (!Number.isSafeInteger(value)) throw limitExceeded(`ASDF ${field} exceeds safe integers`)
  return value
}

const parseArray = (
  path: string,
  tag: string,
  fields: ReadonlyMap<string, string>,
  limits: AsdfTreeLimits,
): AsdfArray => {
  const index = fields.get('source')
  if (index === undefined) throw invalidInput('ASDF ndarray is missing its source')
  // Only a sibling ASDF file resolved by the caller can supply an external
  // block. Never treat a URI or path from the file as a network request.
  const source = /^[0-9]+$/u.test(index) ? decimal(index, 'source') : index
  if (typeof source === 'string' && !/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,120}\.asdf$/iu.test(source))
    throw unsupportedOperation('ASDF requires a block index or a sibling .asdf file name')
  if (typeof source === 'number' && source >= limits.maxBlocks)
    throw limitExceeded('ASDF source exceeds maxBlocks')
  const offset = decimal(fields.get('offset') ?? '0', 'offset')
  const datatype = numericTypes.find((type) => type === fields.get('datatype'))
  if (datatype === undefined) throw unsupportedOperation('ASDF requires a real numeric scalar type')
  if (datatype === 'float16' && tag === '!core/ndarray-1.0.0') {
    throw unsupportedOperation('ASDF float16 requires ndarray 1.1.0')
  }
  const byteorder = fields.get('byteorder')
  if (byteorder !== 'little' && byteorder !== 'big') {
    throw invalidInput('ASDF ndarray requires an explicit little or big byte order')
  }
  const list = fields.get('shape')
  if (list === undefined) throw invalidInput('ASDF ndarray is missing its shape')
  if (!list.startsWith('[') || !list.endsWith(']') || list.includes('*')) {
    throw unsupportedOperation('ASDF requires a fixed shape written as a single flow sequence')
  }
  const dimensions = list.slice(1, -1).trim()
  if (dimensions === '') throw unsupportedOperation('Scalar ASDF arrays are unsupported')
  const parts = dimensions.split(',', Math.min(dimensions.length + 1, limits.maxDimensions + 1))
  if (parts.length > limits.maxDimensions) throw limitExceeded('ASDF shape exceeds maxDimensions')
  const shape = parts.map((part) => decimal(part.trim(), 'dimension'))
  let elements = 1
  for (const length of shape) {
    if (length === 0) throw unsupportedOperation('Empty ASDF arrays are unsupported')
    elements *= length
    if (!Number.isSafeInteger(elements) || elements > limits.maxElements) {
      throw limitExceeded('ASDF array exceeds maxElements')
    }
  }
  const byteLength = elements * rasterSampleBytes(datatype)
  if (!Number.isSafeInteger(byteLength)) throw limitExceeded('ASDF array exceeds safe integers')
  const array: AsdfArray = { path, tag, source, offset, shape, datatype, byteorder, byteLength }
  const steps = fields.get('strides')
  if (steps === undefined) return array
  if (!steps.startsWith('[') || !steps.endsWith(']'))
    throw invalidInput('ASDF strides must be a flow sequence')
  const partsByAxis = steps.slice(1, -1).split(',', shape.length + 1)
  if (partsByAxis.length !== shape.length) throw invalidInput('ASDF stride rank mismatch')
  const strides = partsByAxis.map((part) => {
    const value = part.trim()
    const step = value.startsWith('-')
      ? -decimal(value.slice(1), 'stride')
      : decimal(value, 'stride')
    if (step === 0 && tag === '!core/ndarray-1.0.0')
      throw invalidInput('ASDF ndarray 1.0 forbids zero strides')
    if (step % rasterSampleBytes(datatype) !== 0)
      throw unsupportedOperation('ASDF requires sample-aligned strides')
    return step
  })
  return { ...array, strides }
}

// Recognize only the block mapping form emitted by Python asdf. Never construct
// YAML objects, resolve a reference, expand an alias or execute a tag.
export const parseAsdfTree = (text: string, limits: AsdfTreeLimits): AsdfTree => {
  const lines = text.split(/\r?\n/u)
  const header = lines[0]
  if (!header?.startsWith('#ASDF ')) throw invalidInput('ASDF header is missing')
  const fileVersion = header.slice(6)
  if (fileVersion !== '1.0.0') throw unsupportedOperation('Unsupported ASDF file version')
  let position = 1
  let standardVersion: string | undefined
  while (lines[position]?.startsWith('#')) {
    const comment = lines[position++] ?? ''
    if (comment.startsWith('#ASDF_STANDARD ')) {
      if (standardVersion !== undefined) throw invalidInput('ASDF standard version is duplicated')
      standardVersion = comment.slice(15)
      if (!/^1\.[0-6]\.0$/u.test(standardVersion)) {
        throw unsupportedOperation('Unsupported ASDF standard version')
      }
    }
  }
  if (lines[position++] !== '%YAML 1.1' || lines[position++] !== '%TAG ! tag:stsci.edu:asdf/') {
    throw unsupportedOperation('ASDF requires YAML 1.1 and the standard ASDF tag handle')
  }
  const root = lines[position++]
  if (root !== '--- !core/asdf-1.0.0' && root !== '--- !core/asdf-1.1.0') {
    throw unsupportedOperation('Unsupported ASDF root tag')
  }

  const arrays: AsdfArray[] = []
  const mapping = (indent: number, prefix: string, depth: number): void => {
    if (depth > 32) throw limitExceeded('ASDF tree exceeds 32 nested mappings')
    const keys = new Set<string>()
    while (position < lines.length) {
      const line = lines[position] ?? ''
      const content = line.trimStart()
      if (content === '' || content.startsWith('#')) {
        position++
        continue
      }
      const spaces = line.length - content.length
      if (spaces < indent) return
      if (spaces !== indent || !line.startsWith(' '.repeat(indent))) {
        throw invalidInput('Inconsistent ASDF mapping indentation')
      }
      const match = /^([A-Za-z_][A-Za-z0-9_.-]{0,127}):(?: (.*))?$/u.exec(content)
      const key = match?.[1]
      if (key === undefined) throw unsupportedOperation('Expected a simple ASDF block mapping key')
      if (keys.has(key)) throw invalidInput(`Duplicate ASDF key ${key}`)
      keys.add(key)
      const value = (match?.[2] ?? '').trim()
      position++
      // Reserved writer provenance can contain wrapped software records and
      // extension lists. It is opaque and never searched for array declarations.
      if (depth === 0 && (key === 'asdf_library' || key === 'history')) {
        while (lines[position]?.startsWith(' ')) position++
        continue
      }
      const path = prefix + key
      if (value === '') {
        mapping(indent + 2, `${path}/`, depth + 1)
        continue
      }
      if (value === '!core/ndarray-1.0.0' || value === '!core/ndarray-1.1.0') {
        if (arrays.length >= limits.maxArrays) throw limitExceeded('ASDF exceeds maxArrays')
        const fields = new Map<string, string>()
        const childIndent = ' '.repeat(indent + 2)
        while (lines[position]?.startsWith(childIndent)) {
          const field = lines[position++] ?? ''
          const pair = /^(source|offset|datatype|byteorder|shape|strides):(?: (.*))?$/u.exec(
            field.slice(childIndent.length),
          )
          const name = pair?.[1]
          if (name === undefined) {
            throw unsupportedOperation('Unsupported ASDF ndarray field or layout')
          }
          if (fields.has(name)) throw invalidInput(`Duplicate ASDF ndarray field ${name}`)
          fields.set(name, (pair?.[2] ?? '').trim())
        }
        arrays.push(parseArray(path, value, fields, limits))
        continue
      }
      // Python asdf often emits short scalar metadata as one flow collection.
      // Reject tags, aliases and nested collections inside it.
      if (/^(?:\{[^{}[\]!&*]*\}|\[[^{}[\]!&*]*\])$/u.test(value)) continue
      if (!/^(?:[A-Za-z0-9_.+-][A-Za-z0-9_ .+/:-]*|'[^']*'|"[^"\\]*")$/u.test(value)) {
        throw unsupportedOperation('Unsupported ASDF tag or YAML value')
      }
    }
  }
  mapping(0, '', 0)
  if (arrays.length === 0) throw unsupportedOperation('ASDF tree contains no supported arrays')
  return {
    fileVersion,
    ...(standardVersion === undefined ? {} : { standardVersion }),
    rootTag: root.slice(4),
    arrays,
  }
}

import { throwIfAborted } from '../../abort.ts'
import { ImageError, invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import {
  cellVolume,
  type FieldBasis,
  FieldText,
  type FieldVector,
  fieldCount,
  fieldNumber,
  fieldPrefix,
  fieldTriple,
  scalarGrid,
  textHeader,
} from '../formats/field-grid.ts'
import type {
  ScientificOpenContext,
  ScientificReader,
  ScientificReaderDescriptor,
} from '../reader.ts'
import { resourceHasHint, singleDatasetDocument } from './shared.ts'

export const chgcarReaderDescriptor: ScientificReaderDescriptor = Object.freeze({
  id: 'purejsimage/chgcar',
  version: '1.0.0',
  format: 'VASP CHGCAR',
  extensions: Object.freeze(['chgcar']),
  mediaTypes: Object.freeze(['chemical/x-vasp-chgcar']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'single', axes: 'xyz' }),
})

const scaleFactors = (line: string, basis: FieldBasis): FieldVector => {
  const values = line.trim().split(/\s+/u).map(fieldNumber)
  if (values.length === 3 && values.every((n) => n > 0)) return fieldTriple(line)
  const scale = values[0]
  if (values.length !== 1 || !scale) throw invalidInput('Invalid CHGCAR lattice scale')
  // A single negative POSCAR scale specifies the desired volume.
  const factor = scale > 0 ? scale : Math.cbrt(-scale / cellVolume(basis))
  return [factor, factor, factor]
}

const scaled = (v: FieldVector, s: FieldVector): FieldVector => [
  v[0] * s[0],
  v[1] * s[1],
  v[2] * s[2],
]

const cartesian = ([a, b, c]: FieldBasis, [x, y, z]: FieldVector): FieldVector => [
  x * a[0] + y * b[0] + z * c[0],
  x * a[1] + y * b[1] + z * c[1],
  x * a[2] + y * b[2] + z * c[2],
]

const step = (v: FieldVector, count: number): FieldVector => [
  v[0] / count,
  v[1] / count,
  v[2] / count,
]

const atomCountLine = (line: string) => /^\d+(?:\s+\d+)*$/u.test(line)

const atoms = async (reader: FieldText, lattice: FieldBasis, scale: FieldVector) => {
  const speciesLine = await reader.required()
  const species = atomCountLine(speciesLine) ? undefined : speciesLine.split(/\s+/u)
  const counts = (species ? await reader.required() : speciesLine).split(/\s+/u).map(fieldCount)
  if (species && species.length !== counts.length)
    throw invalidInput('CHGCAR species and atom counts disagree')
  const count = counts.reduce((sum, n) => sum + n, 0)
  if (count > 65536) throw limitExceeded('CHGCAR exceeds 65536 atoms')
  let mode = await reader.required()
  const selective = /^s/iu.test(mode)
  if (selective) mode = await reader.required()
  const direct = /^d(?:irect)?$/iu.test(mode)
  if (!direct && !/^(?:c(?:artesian)?|k(?:artesian)?)$/iu.test(mode))
    throw unsupportedOperation('Unsupported CHGCAR coordinate mode')
  const positions: FieldVector[] = []
  for (let i = 0; i < count; i++) {
    const tokens = (await reader.required()).split(/\s+/u)
    if (
      tokens.length !== (selective ? 6 : 3) ||
      (selective && !tokens.slice(3).every((token) => /^[tf]$/iu.test(token)))
    )
      throw invalidInput('Invalid CHGCAR atomic position')
    const v: FieldVector = [fieldNumber(tokens[0]), fieldNumber(tokens[1]), fieldNumber(tokens[2])]
    positions.push(direct ? cartesian(lattice, v) : scaled(v, scale))
  }
  return { ...(species ? { species } : {}), speciesCounts: counts, atomicPositions: positions }
}

export const chgcarReader: ScientificReader = Object.freeze({
  descriptor: chgcarReaderDescriptor,
  matchesHeader: textHeader,
  async probe(context: Readonly<ScientificOpenContext>) {
    throwIfAborted(context.signal)
    const primary = context.primary
    if (
      !/(?:^|[/\\])CHGCAR(?:$|[._-])/iu.test(primary.name ?? '') &&
      !resourceHasHint(
        primary,
        chgcarReaderDescriptor.extensions,
        chgcarReaderDescriptor.mediaTypes,
      )
    )
      return { confidence: 0 }
    const lines = (await fieldPrefix(context))
      .split('\n', 12)
      .slice(1)
      .map((s) => s.trim())
      .filter(Boolean)
    const [scale, a, b, c, species] = lines
    if (!scale || !a || !b || !c || !species) return { confidence: 0 }
    try {
      const basis: FieldBasis = [fieldTriple(a), fieldTriple(b), fieldTriple(c)]
      cellVolume(basis)
      scaleFactors(scale, basis)
      const i = atomCountLine(species) ? 4 : 5
      if (!atomCountLine(lines[i] ?? '')) return { confidence: 0 }
      const mode = lines[i + 1] ?? ''
      return { confidence: /^[dcks]/iu.test(mode) ? 0.95 : 0 }
    } catch (error) {
      if (!(error instanceof ImageError)) throw error
      return { confidence: 0 }
    }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    const reader = new FieldText(context)
    const title = await reader.line()
    const scaleLine = await reader.required()
    const basis = await reader.basis()
    const scale = scaleFactors(scaleLine, basis)
    const lattice: FieldBasis = [
      scaled(basis[0], scale),
      scaled(basis[1], scale),
      scaled(basis[2], scale),
    ]
    const volume = cellVolume(lattice)
    const structure = await atoms(reader, lattice, scale)
    const gridCounts = fieldTriple(await reader.required(), fieldCount)
    const [nx, ny, nz] = gridCounts
    const values = await reader.samples(gridCounts)
    // PAW occupancies and spin grids are separate from the primary field.
    const tail = await reader.next()
    if (
      tail &&
      !/^augmentation occupancies\b/iu.test(tail) &&
      tail.split(/\s+/u).join(' ') !== gridCounts.join(' ')
    )
      throw invalidInput('Unexpected data after the CHGCAR primary grid')
    const { dataset, metadata } = scalarGrid({
      key: 'chgcar',
      resourceId: context.primary.id,
      source: values.source,
      fastest: 'x',
      lengthUnit: 'angstrom',
      origin: [0, 0, 0],
      gridCounts,
      gridVectors: [step(lattice[0], nx), step(lattice[1], ny), step(lattice[2], nz)],
      fields: {
        title: title ?? '',
        ...structure,
        latticeVectors: lattice,
        cellVolume: volume,
        densityScale: 1 / volume,
        densityUnit: '1/Å³',
        electronCount: values.mean,
        trailingData: tail !== undefined,
      },
    })
    return singleDatasetDocument({
      context,
      reader: chgcarReaderDescriptor,
      dataset,
      metadata,
      datasetId: 'field',
      datasetName: title || 'Charge density',
    })
  },
})

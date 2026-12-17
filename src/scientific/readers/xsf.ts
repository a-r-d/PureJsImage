import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import {
  type FieldBasis,
  FieldText,
  type FieldVector,
  fieldCount,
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
import { arrayDocument, resourceHasHint } from './shared.ts'

export const xsfReaderDescriptor: ScientificReaderDescriptor = Object.freeze({
  id: 'purejsimage/xsf',
  version: '1.0.0',
  format: 'XCrySDen XSF',
  extensions: Object.freeze(['xsf']),
  mediaTypes: Object.freeze(['chemical/x-xsf']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'multiple', axes: 'xyz' }),
})

const blockStart = /^BEGIN_BLOCK_DATAGRID_?3D$/iu
const blockEnd = /^END_BLOCK_DATAGRID_?3D$/iu
const gridName = /^(?:BEGIN_)?DATAGRID_?3D(?:_|\s+)(\S+)$/iu
const gridEnd = /^END_DATAGRID_?3D$/iu

// General XSF grids include both endpoints. Keep the last plane even
// when a periodic writer repeats the first boundary values there.
const step = (span: FieldVector, size: number): FieldVector => {
  if (size < 2) throw unsupportedOperation('XSF 3D grids require at least two points on each axis')
  return [span[0] / (size - 1), span[1] / (size - 1), span[2] / (size - 1)]
}

export const xsfReader: ScientificReader = Object.freeze({
  descriptor: xsfReaderDescriptor,
  matchesHeader: textHeader,
  async probe(context: Readonly<ScientificOpenContext>) {
    throwIfAborted(context.signal)
    if (
      !resourceHasHint(
        context.primary,
        xsfReaderDescriptor.extensions,
        xsfReaderDescriptor.mediaTypes,
      )
    )
      return { confidence: 0 }
    const lines = (await fieldPrefix(context)).split('\n').map((line) => line.trim())
    if (lines.some((line) => blockStart.test(line))) return { confidence: 1 }
    return {
      confidence: lines.some((line) => /^(?:CRYSTAL|SLAB|POLYMER|MOLECULE)$/iu.test(line))
        ? 0.7
        : 0,
    }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    const reader = new FieldText(context)
    const datasets = []
    let primitive: FieldBasis | undefined
    let conventional: FieldBasis | undefined
    for (;;) {
      const marker = await reader.next()
      if (marker === undefined) break
      if (/^PRIMVEC$/iu.test(marker)) primitive = await reader.basis()
      else if (/^CONVVEC$/iu.test(marker)) conventional = await reader.basis()
      else if (/^ANIMSTEPS\b|^BEGIN_(?:BLOCK_)?(?:BANDGRID|DATAGRID_?2D)/iu.test(marker))
        throw unsupportedOperation('XSF requires static 3D scalar grids')
      else if (!blockStart.test(marker)) {
        if (/^END_|^BEGIN_|^DATAGRID/iu.test(marker))
          throw invalidInput('Unexpected XSF grid marker')
      } else {
        const block = await reader.required()
        if (/\s/u.test(block) || block.length > 512)
          throw invalidInput('Invalid XSF grid block name')
        const start = datasets.length
        for (;;) {
          const line = await reader.required()
          if (blockEnd.test(line)) break
          const name = gridName.exec(line)?.[1]
          if (!name || name.length > 512) throw invalidInput('Expected a named XSF 3D grid')
          if (datasets.length >= 128) throw limitExceeded('XSF exceeds 128 grids')
          const gridCounts = fieldTriple(await reader.required(), fieldCount)
          const origin = fieldTriple(await reader.required())
          const spans = await reader.basis()
          const gridVectors: FieldBasis = [
            step(spans[0], gridCounts[0]),
            step(spans[1], gridCounts[1]),
            step(spans[2], gridCounts[2]),
          ]
          const { source } = await reader.samples(gridCounts)
          if (!gridEnd.test(await reader.required()))
            throw invalidInput('Missing XSF grid end marker')
          const { dataset } = scalarGrid({
            key: 'xsf',
            source,
            resourceId: context.primary.id,
            fastest: 'x',
            lengthUnit: 'angstrom',
            gridCounts,
            origin,
            gridVectors,
            fields: {
              block,
              name,
              spanningVectors: spans,
              ...(primitive ? { primitiveVectors: primitive } : {}),
              ...(conventional ? { conventionalVectors: conventional } : {}),
            },
          })
          datasets.push({ id: name, name, dataset })
        }
        if (start === datasets.length) throw invalidInput('Empty XSF grid block')
      }
    }
    if (!datasets.length) throw unsupportedOperation('No XSF 3D scalar grid blocks')
    return arrayDocument(context, xsfReaderDescriptor, datasets)
  },
})

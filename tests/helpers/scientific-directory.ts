import { readFileSync } from 'node:fs'
import { rasterSampleBytes } from '../../src/raster.ts'
import type { ScientificDataset, ScientificPlaneReadRequest } from '../../src/scientific/dataset.ts'
import { normalizeScientificPlaneReadRequest } from '../../src/scientific/dataset.ts'
import type { ScientificCompanionResolver } from '../../src/scientific/reader.ts'
import { MemorySource } from '../../src/source.ts'

export const directoryFile = (relative: string) => {
  const data = readFileSync(`tests/fixtures/scientific-containers/${relative}`)
  return new File([Uint8Array.from(data)], relative)
}

export const directoryContext = (
  metadata: unknown,
  files: Readonly<Record<string, Uint8Array>> = {},
) => {
  const paths: string[] = []
  const reads: number[][] = []
  const companions: ScientificCompanionResolver = {
    async resolve(request) {
      if (request.kind !== 'relative-name') throw new Error('Expected a relative object path')
      paths.push(request.name)
      const data = files[request.name]
      if (!data) return
      const source = new MemorySource(data)
      return {
        id: request.name,
        source: {
          size: source.size,
          async read(offset, length, options) {
            reads.push([offset, length])
            return source.read(offset, length, options)
          },
        },
      }
    },
  }
  const primary = {
    id: 'metadata',
    source: new MemorySource(Buffer.from(JSON.stringify(metadata))),
  }
  return { context: { primary, companions }, paths, reads }
}

export const directoryPlane = async (
  dataset: ScientificDataset,
  request: ScientificPlaneReadRequest,
) => {
  const selected = normalizeScientificPlaneReadRequest(dataset.descriptor, request)
  const n = rasterSampleBytes(dataset.descriptor.sampleType)
  const result = Buffer.alloc(n * selected.width * selected.height, 255)
  let pixels = 0
  for await (const b of dataset.readPlane(request)) {
    pixels += b.width * b.height
    for (let y = 0; y < b.height; y++) {
      const offset = ((b.y + y - selected.y) * selected.width + b.x - selected.x) * n
      result.set(b.data.subarray(b.stride * y, b.stride * y + n * b.width), offset)
    }
    b.release?.()
  }
  if (pixels !== selected.width * selected.height) throw new Error('Unexpected crop coverage')
  return result
}

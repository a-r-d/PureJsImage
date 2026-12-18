import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { readExactly } from '../../source.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificDataset,
} from '../dataset.ts'
import { probeHdf5Signature } from '../formats/hdf5.ts'
import { type Hdf5File, openHdf5File } from '../formats/hdf5-file.ts'
import type { ScientificOpenContext } from '../reader.ts'

const root = '/BAG_root'
const metadataPath = `${root}/metadata`

export async function probeBag(context: Readonly<ScientificOpenContext>) {
  const { source } = context.primary
  if (
    (await probeHdf5Signature(source, {
      maxOffsets: 1,
      ...(context.signal ? { signal: context.signal } : {}),
    })) !== 0
  )
    return { confidence: 0 }
  const bytes = await readExactly(source, 0, Math.min(source.size, 4096), context)
  return { confidence: new TextDecoder('latin1').decode(bytes).includes('BAG_root') ? 0.98 : 0 }
}

async function readMetadata(file: Hdf5File, context: ScientificOpenContext) {
  const item = await file.get(metadataPath, context)
  if (item?.kind !== 'dataset') throw invalidInput('Missing BAG metadata')
  const { datatype, dataspace } = item.metadata
  const size = dataspace.dimensions[0]
  if (
    datatype.kind !== 'fixed-string' ||
    datatype.byteLength !== 1 ||
    dataspace.dimensions.length !== 1 ||
    !size
  )
    throw unsupportedOperation('Expected a one-dimensional BAG XML byte array')
  if (size > 4194304) throw limitExceeded('BAG XML exceeds 4 MiB')
  const data = new Uint8Array(size)
  for await (const block of file.readDataset(metadataPath, { start: [0], shape: [size] }, context))
    data.set(block.data, block.start[0])
  const text = new TextDecoder().decode(data).replace(/\0+$/u, '')
  if (text.includes('\0') || text.includes('\uFFFD')) throw invalidInput('Invalid BAG XML encoding')
  return text
}

interface Surface {
  name: string
  path: string
  little: boolean
  noData: number
}

function surfaceDataset(
  file: Hdf5File,
  width: number,
  height: number,
  bands: Surface[],
): ScientificDataset {
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: [
      { id: 'x', kind: 'space', length: width, coordinates: { type: 'index' } },
      { id: 'y', kind: 'space', length: height, coordinates: { type: 'index' } },
    ],
    sampleType: 'float32',
    components: bands.map(({ name }) => ({ id: name, kind: 'scalar', unit: 'm' })),
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
    },
  })
  const channels = bands.length
  const format = Object.freeze({ sampleType: descriptor.sampleType, channels, planar: false })
  return {
    descriptor,
    async *readPlane(request) {
      const { x, y, width: w, height: h } = normalizeScientificPlaneReadRequest(descriptor, request)
      const step = Math.min(w, 262144)
      const rows = Math.max(1, Math.floor(262144 / step))
      for (let top = y; top < y + h; top += rows) {
        const bh = Math.min(rows, y + h - top)
        const south = height - top - bh
        for (let left = x; left < x + w; left += step) {
          throwIfAborted(request.signal)
          const bw = Math.min(step, x + w - left)
          const data = new Uint8Array(bw * bh * channels * 4)
          const out = new DataView(data.buffer)
          const selection = { start: [south, left], shape: [bh, bw] }
          for (const [i, band] of bands.entries()) {
            for await (const block of file.readDataset(band.path, selection, request)) {
              const [by, bx] = block.start
              const [nr, nc] = block.shape
              if (
                by === undefined ||
                bx === undefined ||
                !nr ||
                !nc ||
                by < south ||
                bx < left ||
                by + nr > south + bh ||
                bx + nc > left + bw
              )
                throw invalidInput('Invalid BAG surface block')
              const input = new DataView(
                block.data.buffer,
                block.data.byteOffset,
                block.data.byteLength,
              )
              let offset = 0
              // BAG stores row zero at the southern edge. Reverse rows, preserving float bits.
              for (let j = 0; j < nr; j++) {
                let dst = ((south + bh - 1 - by - j) * bw + bx - left) * channels + i
                for (let k = 0; k < nc; k++, dst += channels, offset += 4)
                  out.setUint32(4 * dst, input.getUint32(offset, band.little))
              }
            }
          }
          yield { x: left, y: top, width: bw, height: bh, data, format, stride: bw * channels * 4 }
        }
      }
    },
  }
}

export async function openBagArrays(context: Readonly<ScientificOpenContext>) {
  const file = await openHdf5File(context.primary.source, {
    ...(context.signal ? { signal: context.signal } : {}),
    reads: {
      maxInputBlockBytes: 4194304,
      maxOutputBlockBytes: 4194304,
      maxDecodedChunkBytes: 16777216,
    },
  })
  try {
    const attrs = await file.attributes(root, ['Bag Version'], context)
    const versionAttr = attrs?.[0]
    if (versionAttr?.datatype.kind !== 'fixed-string' || versionAttr.dataspace.elementCount !== 1)
      throw unsupportedOperation('Missing BAG version')
    // Some writers leave bytes after the first NUL in the fixed-size version field.
    const version = new TextDecoder().decode(versionAttr.data).split('\0')[0]?.trim()
    if (!version || !/^1\.\d+\.\d+$/u.test(version))
      throw unsupportedOperation('Expected BAG version 1')
    const xml = await readMetadata(file, context)
    const bands: Surface[] = []
    let width = 0,
      height = 0
    for (const name of ['elevation', 'uncertainty', 'nominal_elevation']) {
      const path = `${root}/${name}`
      const item = await file.get(path, context)
      if (!item && name === 'nominal_elevation') continue
      if (item?.kind !== 'dataset') throw unsupportedOperation(`Missing BAG surface ${name}`)
      const { datatype, dataspace, fillValue } = item.metadata
      const [rows, cols] = dataspace.dimensions
      if (
        !rows ||
        !cols ||
        dataspace.dimensions.length !== 2 ||
        datatype.kind !== 'float' ||
        datatype.format !== 'binary32' ||
        datatype.byteLength !== 4
      )
        throw unsupportedOperation('Expected a two-dimensional float32 BAG surface')
      if (bands.length && (rows !== height || cols !== width))
        throw invalidInput('BAG surface dimensions differ')
      height = rows
      width = cols
      const little = datatype.byteOrder === 'little-endian'
      const marker = fillValue.value
      if (fillValue.status !== 'defined' || marker?.length !== 4)
        throw unsupportedOperation('Expected an explicit BAG fill value')
      const noData = new DataView(marker.buffer, marker.byteOffset, 4).getFloat32(0, little)
      if (!Number.isFinite(noData)) throw unsupportedOperation('Expected a finite BAG fill value')
      bands.push({ name, path, little, noData })
    }
    const refinements = (await file.list(root, context)).some((link) =>
      link.name.startsWith('varres_'),
    )
    return {
      version,
      width,
      height,
      xml,
      bands,
      refinements,
      dataset: surfaceDataset(file, width, height, bands),
      close: () => file.close(),
    }
  } catch (error) {
    file.close()
    throw error
  }
}

import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { MemorySource } from '../../source.ts'
import { detectorScalar, readEigerSegment } from '../formats/eiger.ts'
import { probeHdf5Signature } from '../formats/hdf5.ts'
import { openHdf5File } from '../formats/hdf5-file.ts'
import {
  normalizeScientificRelativeName,
  type ScientificOpenContext,
  type ScientificReader,
} from '../reader.ts'
import { sampleCount } from './instrument-array.ts'
import { createContiguousArrayDataset } from './interchange-shared.ts'
import { indexAxis, microscopyLimits, viewOf } from './microscopy-shared.ts'
import { arrayDocument } from './shared.ts'

export const arinaReaderDescriptor = Object.freeze({
  id: 'purejsimage/arina',
  version: '1.0.0',
  format: 'Dectris ARINA',
  extensions: Object.freeze(['h5', 'hdf5']),
  mediaTypes: Object.freeze(['application/x-hdf5']),
  capabilities: Object.freeze({ resources: 'companion-set', datasets: 'single', axes: 'ranked' }),
})
const detector = '/entry/instrument/detector/'
export const arinaReader: ScientificReader = Object.freeze({
  descriptor: arinaReaderDescriptor,
  async probe(context: Readonly<ScientificOpenContext>) {
    const { primary } = context
    if (
      !primary.name?.toLowerCase().endsWith('_master.h5') ||
      (await probeHdf5Signature(primary.source, context)) === undefined
    )
      return { confidence: 0 }
    return {
      confidence: new TextDecoder()
        .decode(await primary.source.read(0, 16384, context))
        .includes('Dectris ARINA')
        ? 0.99
        : 0,
    }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    const { primary, companions } = context
    const options = context.signal ? { signal: context.signal } : {}
    const master = await openHdf5File(primary.source, {
      ...options,
      allowExternalLinkMetadata: true,
    })
    try {
      const description = await master.readScalarString(`${detector}description`, {
        ...options,
        maxStringBytes: 256,
      })
      const links = await master.list('/entry/data', options)
      const link = links[0]
      if (
        !description?.startsWith('Dectris ARINA') ||
        links.length !== 1 ||
        link?.name !== 'data_000001' ||
        link.kind !== 'external' ||
        link.target !== '/entry/data/data' ||
        !/^[\w.-]+\.h5$/iu.test(link.filename)
      )
        throw unsupportedOperation('Expected an ARINA master with one adjacent data segment')
      const prefix = primary.name?.slice(0, primary.name.lastIndexOf('/') + 1) ?? ''
      const name = normalizeScientificRelativeName(prefix + link.filename)
      const resource = await companions?.resolve({ kind: 'relative-name', name }, options)
      if (!resource || resource.id === primary.id)
        throw invalidInput('Missing ARINA acquisition file')
      const f = await openHdf5File(resource.source, options)
      try {
        const { frames, height, width, datatype, sampleType } = await readEigerSegment(
          f,
          link.target,
          options,
        )
        const images = await detectorScalar(master, 'detectorSpecific/nimages', options)
        const triggers = await detectorScalar(master, 'detectorSpecific/ntrigger', options)
        // Without scan metadata, follow RosettaSciIO's square raster convention.
        const side = Math.sqrt(frames)
        if (
          !Number.isInteger(side) ||
          images?.value !== 1 ||
          triggers?.value !== frames ||
          sampleType !== 'uint32'
        )
          throw unsupportedOperation('Expected one uint32 ARINA frame per trigger in a square scan')
        const data = new Uint16Array(sampleCount(width, height, frames))
        for await (const block of f.readDataset(
          link.target,
          { start: [0, 0, 0], shape: [frames, height, width] },
          options,
        )) {
          const [z, y, x] = block.start,
            [depth, h, w] = block.shape
          if (
            z === undefined ||
            y === undefined ||
            x === undefined ||
            !depth ||
            !h ||
            !w ||
            block.data.length !== 4 * depth * h * w
          )
            throw invalidInput('Incomplete ARINA block')
          const view = viewOf(block.data)
          let pos = 0
          for (let i = 0; i < depth; i++)
            for (let j = 0; j < h; j++)
              for (let k = 0; k < w; k++) {
                const count = view.getUint32(pos, datatype.byteOrder === 'little-endian')
                if (count > 65535) throw unsupportedOperation('ARINA count exceeds uint16')
                data[((z + i) * height + y + j) * width + x + k] = count
                pos += 4
              }
        }
        const axes = [
          indexAxis('qy', width, 'reciprocal-space'),
          indexAxis('qx', height, 'reciprocal-space'),
          indexAxis('y', side, 'space'),
          indexAxis('x', side, 'space'),
        ]
        const dataset = createContiguousArrayDataset({
          source: new MemorySource(new Uint8Array(data.buffer)),
          dataOffset: 0,
          sourceSampleType: 'uint16',
          sourceLittleEndian: new Uint8Array(new Uint16Array([1]).buffer)[0] === 1,
          axes,
          components: [{ id: 'counts', kind: 'intensity' }],
          limits: microscopyLimits,
        })
        return await arrayDocument(
          context,
          arinaReaderDescriptor,
          [{ id: 'counts', name: description, dataset, resources: [primary, resource] }],
          { scanOrder: 'Assumed square raster, Y varies fastest' },
        )
      } finally {
        f.close()
      }
    } finally {
      master.close()
    }
  },
})

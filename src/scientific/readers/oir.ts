import { throwIfAborted } from '../../abort.ts'
import { readExactly } from '../../source.ts'
import type { ScientificAxisDescriptor } from '../dataset.ts'
import { isOir, readOir } from '../formats/oir.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { createContiguousArrayDataset } from './interchange-shared.ts'
import { indexAxis, microscopyLimits } from './microscopy-shared.ts'
import { singleDatasetDocument } from './shared.ts'

export const oirReaderDescriptor = Object.freeze({
  id: 'purejsimage/oir',
  version: '1.0.0',
  format: 'Olympus OIR',
  extensions: Object.freeze(['oir']),
  mediaTypes: Object.freeze(['image/x-olympus-oir']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'single', axes: 'xyzct' }),
})

export const oirReader: ScientificReader = Object.freeze({
  descriptor: oirReaderDescriptor,
  matchesHeader: isOir,
  async probe(context: Readonly<ScientificOpenContext>) {
    throwIfAborted(context.signal)
    const source = context.primary.source
    return {
      confidence: source.size >= 96 && isOir(await readExactly(source, 0, 16, context)) ? 1 : 0,
    }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    const { layout, pixels, zUm, frameMs } = await readOir(context)
    const { width, height, depth, times, first, channels, hasZ, hasTime } = layout
    const resourceId = context.primary.id
    const space = (id: 'x' | 'y' | 'z', length: number): ScientificAxisDescriptor => ({
      ...indexAxis(id, length, 'space'),
      unit: 'µm',
      coordinates: { type: 'linear', origin: 0, step: first[id] },
      calibration: {
        kind: 'embedded',
        resourceId,
        locator: `imageInfo.phase.group.channel.length.${id}`,
      },
    })
    const axes: ScientificAxisDescriptor[] = [
      space('x', width),
      space('y', height),
      hasZ
        ? {
            ...indexAxis('z', depth, 'space'),
            unit: 'µm',
            coordinates: { type: 'lookup', values: zUm },
            calibration: {
              kind: 'embedded',
              resourceId,
              locator: 'frameProperties.axisValue.ZSTACK',
            },
          }
        : space('z', depth),
      {
        ...indexAxis('channel', channels.length, 'channel'),
        entries: channels.map(({ id, name }) => ({ id, name })),
      },
      hasTime
        ? {
            ...indexAxis('time', times, 'time'),
            unit: 'ms',
            coordinates: { type: 'lookup', values: frameMs.filter((_, i) => i % depth === 0) },
            calibration: {
              kind: 'embedded',
              resourceId,
              locator: 'frameProperties.axisValue.TIMELAPSE',
              note: 'First Z section of each volume',
            },
          }
        : indexAxis('time', times, 'time'),
    ]
    const metadata = {
      system: layout.system,
      version: layout.version,
      channels,
      ...(hasZ ? { zPositionsUm: zUm } : {}),
      ...(hasTime ? { frameTimesMs: frameMs } : {}),
    }
    const dataset = createContiguousArrayDataset({
      source: pixels,
      dataOffset: 0,
      sourceSampleType: 'uint16',
      sourceLittleEndian: true,
      axes,
      components: [{ id: 'value', kind: 'intensity' }],
      metadata,
      limits: microscopyLimits,
    })
    return singleDatasetDocument({
      context,
      reader: oirReaderDescriptor,
      metadata,
      dataset,
      datasetId: 'image-0',
      datasetName: 'Olympus FluoView',
    })
  },
})

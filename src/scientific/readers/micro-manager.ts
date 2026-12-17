import { throwIfAborted } from '../../abort.ts'
import { isTiff } from '../../codecs/tiff-signature.ts'
import { invalidInput } from '../../errors.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificAxisDescriptor,
  type ScientificDataset,
} from '../dataset.ts'
import { readMicroManagerStack } from '../formats/micro-manager.ts'
import { probeMicroManagerIndex } from '../formats/micro-manager-index.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { createContiguousArrayDataset } from './interchange-shared.ts'
import { indexAxis, microscopyLimits } from './microscopy-shared.ts'
import { arrayDocument } from './shared.ts'

export const microManagerReaderDescriptor = Object.freeze({
  id: 'purejsimage/micro-manager',
  version: '1.0.0',
  format: 'Micro-Manager multipage TIFF',
  extensions: Object.freeze(['tif', 'tiff']),
  mediaTypes: Object.freeze(['image/tiff', 'image/x-tiff']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'multiple', axes: 'xyzct' }),
})

export const microManagerReader: ScientificReader = Object.freeze({
  descriptor: microManagerReaderDescriptor,
  matchesHeader: isTiff,
  async probe(context: Readonly<ScientificOpenContext>) {
    return { confidence: (await probeMicroManagerIndex(context.primary.source, context)) ? 1 : 0 }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    const stack = await readMicroManagerStack(context)
    const { summary, width, height, channels, depth, times, planned, pixelSize } = stack
    const axis = (
      id: string,
      length: number,
      step: unknown,
      locator: string,
    ): ScientificAxisDescriptor => {
      const time = id === 'time'
      const base = indexAxis(id, length, time ? 'time' : 'space')
      if (typeof step !== 'number' || !Number.isFinite(step) || !step || (id !== 'z' && step < 0))
        return base
      return {
        ...base,
        unit: time ? 'ms' : 'µm',
        coordinates: { type: 'linear', origin: 0, step },
        calibration: { kind: 'embedded', resourceId: context.primary.id, locator },
      }
    }
    const locator =
      summary.PixelSize_um == null ? 'TIFF.IFD[0].51123.PixelSize' : 'Summary.PixelSize_um'
    const xy = [
      axis('x', width, pixelSize, locator),
      axis('y', height, (summary.PixelAspect ?? 1) === 1 ? pixelSize : undefined, locator),
    ]
    const names: unknown[] = Array.isArray(summary.ChNames) ? summary.ChNames : []
    const colors: unknown[] = Array.isArray(summary.ChColors) ? summary.ChColors : []
    const entries = Array.from({ length: channels }, (_, i) => {
      const name = names[i]
      const color = colors[i]
      return {
        ...(typeof name === 'string' && name.trim() ? { name } : {}),
        ...(typeof color === 'number' ? { color } : {}),
      }
    })
    const customTime =
      Array.isArray(summary.CustomIntervals_ms) && summary.CustomIntervals_ms.length > 0
    const axes = [
      ...xy,
      axis('z', depth, summary['z-step_um'], 'Summary.z-step_um'),
      { ...indexAxis('channel', channels, 'channel'), entries },
      axis('time', times, customTime ? undefined : summary.Interval_ms, 'Summary.Interval_ms'),
    ]
    const sampleType = stack.bytes === 1 ? 'uint8' : 'uint16'
    const components = [{ id: 'value', kind: 'intensity' as const }]
    const datasets = []
    for (const [position, planes] of [...stack.groups].sort(([a], [b]) => a - b)) {
      const descriptor = normalizeScientificDatasetDescriptor({
        schemaVersion: 1,
        axes,
        sampleType,
        components,
        metadata: {
          position,
          plannedPlanes: planned,
          indexedPlanes: planes.size,
          ...(planes.size === planned
            ? {}
            : {
                availablePlanes: [...planes.values()].map(({ channel, z, time }) => ({
                  channel,
                  z,
                  time,
                })),
              }),
        },
        capabilities: {
          regionReads: true,
          resolutionLevels: false,
          planeReads: { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
        },
      })
      const dataset: ScientificDataset = {
        descriptor,
        async *readPlane(request) {
          const selection = normalizeScientificPlaneReadRequest(descriptor, request)
          throwIfAborted(selection.signal)
          const index = (id: string) =>
            selection.fixedIndices.find((i) => i.axisId === id)?.index ?? 0
          const entry = planes.get(stack.planeIndex(index('channel'), index('z'), index('time')))
          if (!entry)
            throw invalidInput('Micro-Manager plane is missing from this acquisition index')
          const dataOffset = await stack.locate(entry, selection)
          const plane = createContiguousArrayDataset({
            source: context.primary.source,
            dataOffset,
            axes: xy,
            components,
            sourceSampleType: sampleType,
            sourceLittleEndian: stack.little,
            limits: microscopyLimits,
          })
          yield* plane.readPlane({ ...selection, fixedIndices: [] })
        },
      }
      datasets.push({ id: `position-${position}`, name: `Position ${position}`, dataset })
    }
    return arrayDocument(context, microManagerReaderDescriptor, datasets, {
      plannedPositions: stack.positions,
      indexedPlanes: stack.count,
      ...(typeof summary.MicroManagerVersion === 'string'
        ? { version: summary.MicroManagerVersion }
        : {}),
    })
  },
})

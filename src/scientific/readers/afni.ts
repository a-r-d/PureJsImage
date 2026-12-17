import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded } from '../../errors.ts'
import { readExactly } from '../../source.ts'
import { afniHeaderLimit, parseAfniHead } from '../formats/afni-head.ts'
import {
  inflateVolume,
  resolveVolumeCompanion,
  type VolumeGzipOptions,
  volumeGzipLimits,
} from '../formats/brain-volume.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { createContiguousArrayDataset } from './interchange-shared.ts'
import { microscopyLimits } from './microscopy-shared.ts'
import { arrayDocument, resourceHasHint } from './shared.ts'

export const afniReaderDescriptor = Object.freeze({
  id: 'purejsimage/afni',
  version: '1.0.0',
  format: 'AFNI HEAD + BRIK',
  extensions: Object.freeze(['head']),
  mediaTypes: Object.freeze(['application/x-afni-head']),
  capabilities: Object.freeze({
    resources: 'companion-pair',
    datasets: 'multiple',
    axes: 'ranked',
  }),
})

export interface AfniReaderOptions extends VolumeGzipOptions {
  /** Return stored samples by default. Scaled mode applies each sub-brick's own factor in float64. */
  readonly values?: 'raw' | 'scaled'
}

export const createAfniReader = (options: Readonly<AfniReaderOptions> = {}): ScientificReader => {
  const limits = volumeGzipLimits(options)
  if (options.values !== undefined && options.values !== 'raw' && options.values !== 'scaled')
    throw invalidInput('AFNI values must be raw or scaled')
  const scaled = options.values === 'scaled'
  const descriptor = scaled
    ? Object.freeze({
        ...afniReaderDescriptor,
        version: `${afniReaderDescriptor.version}+scaled`,
        capabilities: Object.freeze({ ...afniReaderDescriptor.capabilities, values: 'scaled' }),
      })
    : afniReaderDescriptor
  return Object.freeze({
    descriptor,
    async probe(context: Readonly<ScientificOpenContext>) {
      const { primary } = context
      if (!resourceHasHint(primary, descriptor.extensions, descriptor.mediaTypes))
        return { confidence: 0 }
      const prefix = new TextDecoder().decode(
        await primary.source.read(0, Math.min(primary.source.size, 4096), context),
      )
      const header =
        /^\s*type\s*=\s*(?:integer|float|string)-attribute\s+name\s*=\s*\S+\s+count\s*=\s*\d+/u.test(
          prefix,
        )
      return { confidence: header ? 0.97 : 0 }
    },
    async open(context: Readonly<ScientificOpenContext>) {
      const { primary, signal } = context
      throwIfAborted(signal)
      if (primary.source.size > afniHeaderLimit) throw limitExceeded('AFNI HEAD exceeds 4 MiB')
      const header = parseAfniHead(
        await readExactly(primary.source, 0, primary.source.size, context),
        primary.id,
      )
      const { name, resource } = await resolveVolumeCompanion(
        context,
        '.head',
        ['.BRIK', '.BRIK.gz', '.brik', '.brik.gz'],
        'AFNI BRIK',
      )
      const compressed = name.endsWith('.gz')
      const source = compressed
        ? await inflateVolume(
            resource.source,
            {
              ...limits,
              maxDecodedBytes: Math.min(header.payloadBytes, limits.maxDecodedBytes),
            },
            signal,
          )
        : resource.source
      if (source.size !== header.payloadBytes)
        throw invalidInput('AFNI payload size disagrees with HEAD')
      const metadata = {
        ...header.metadata,
        compressed,
        storedBytes: resource.source.size,
        decodedBytes: source.size,
        values: scaled ? 'scaled' : 'raw',
      }
      // Native sample types may differ between bricks. Keep the brick index
      // in the identity even when two labels and scale factors coincide.
      const datasets = header.bricks.map((brick) => ({
        id: `brick-${brick.index}`,
        name: brick.label,
        resources: [primary, resource],
        dataset: createContiguousArrayDataset({
          source,
          dataOffset: brick.offset,
          sourceSampleType: brick.sampleType,
          sourceLittleEndian: header.little,
          axes: header.axes,
          planePairs: header.planePairs,
          components: [{ id: 'value', kind: 'scalar' }],
          metadata: { afni: { ...brick, affine: metadata.affine, values: metadata.values } },
          ...(scaled ? { transform: { scale: brick.factor || 1, offset: 0 } } : {}),
          limits: microscopyLimits,
        }),
      }))
      return arrayDocument(context, descriptor, datasets, {
        afni: { ...metadata, bricks: header.bricks },
      })
    },
  })
}
export const afniReader = createAfniReader()

import { type HdrJpegDimensions, inspectHdrJpeg } from '../../../src/hdr/jpeg.ts'
import { defaultImageLimits } from '../../../src/limits.ts'
import { createImageSource, readExactly } from '../../../src/source.ts'
import { isDedicatedWorkerMessage } from './worker-message.ts'

export type Inspection =
  | { status: 'uncertain'; reason: string }
  | { status: 'absent'; base: string }
  | { status: 'present'; base: string; map: string; start: number; end: number; metadata: string }

const dimensions = ({ width, height }: HdrJpegDimensions): string => `${width} × ${height}`

const inspect = async (file: File): Promise<Inspection> => {
  if (file.size > defaultImageLimits.maxInputBytes) {
    return { status: 'uncertain', reason: 'Choose a JPEG no larger than 128 MiB.' }
  }
  const source = await createImageSource(file, defaultImageLimits)
  const signature = await readExactly(source, 0, Math.min(3, file.size))
  if (signature[0] !== 0xff || signature[1] !== 0xd8 || signature[2] !== 0xff) {
    return { status: 'uncertain', reason: 'This file has no JPEG signature. Choose a JPEG photo.' }
  }

  // Keep the primary range so an unrecognized second image cannot look like a stripped export.
  const result = await inspectHdrJpeg(source)
  const base = dimensions(result.primaryDimensions)
  const { gainMap, gainMapDimensions, iso, ultraHdr } = result
  if (!gainMap || !gainMapDimensions) {
    if (
      result.primary.end !== file.size ||
      result.gContainerItems.some((item) => item.semantic === 'GainMap')
    ) {
      return {
        status: 'uncertain',
        reason:
          'Extra data or a map reference was found, but no supported gain map could be verified.',
      }
    }
    return { status: 'absent', base }
  }

  const metadata = iso ?? ultraHdr
  if (metadata?.baseRendition !== 'sdr' || ![1, 3].includes(gainMapDimensions.components)) {
    return {
      status: 'uncertain',
      reason:
        'This JPEG has a second image. The inspector supports an SDR base with a one-channel or three-channel Ultra HDR or ISO gain map.',
    }
  }
  return {
    status: 'present',
    base,
    map: dimensions(gainMapDimensions),
    start: gainMap.start,
    end: gainMap.end,
    metadata: result.representations
      .map((value) => (value === 'iso-21496-1' ? 'ISO 21496-1' : 'Ultra HDR XMP'))
      .join(' + '),
  }
}

self.addEventListener('message', async (event: MessageEvent<unknown>) => {
  if (!isDedicatedWorkerMessage(event) || !(event.data instanceof File)) return
  let result: Inspection
  try {
    result = await inspect(event.data)
  } catch (error) {
    result = {
      status: 'uncertain',
      reason: error instanceof Error ? error.message : 'Could not read this file.',
    }
  }
  self.postMessage(result)
})

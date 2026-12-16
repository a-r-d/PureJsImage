import { throwIfAborted } from '../abort.ts'
import { ImageError, invalidInput, unsupportedOperation } from '../errors.ts'
import { type ImageLimits, validateAnimationPixels } from '../limits.ts'
import type { ImageSource } from '../source.ts'
import type { Av1SequenceHeader } from './av1.ts'
import { parseAv1AnimationFrame } from './av1-frame.ts'
import { av1MotionBytesPerCell } from './av1-inter.ts'
import {
  type Av1AnimationReference,
  av1AnimationContextBytes,
  decodeAv1AnimationFrame,
  estimateRestrictedAv1WorkingBytes,
} from './av1-intra.ts'
import {
  type AvifCodedImageInspection,
  type AvifTrackDescription,
  type AvifTrackInspection,
  describeAvifTrackFrame,
  inspectAvifTrackFrame,
  inspectTrackSample,
} from './avif-metadata.ts'
import { validateAvifFrameDimensions, validateAvifWorkingBytes } from './avif-validation.ts'

type Slots = (Av1AnimationReference | undefined)[]

interface TrackState {
  readonly sequence: Av1SequenceHeader
  readonly slots: Slots
}

export interface AvifPlayback {
  readonly index: number
  readonly color: TrackState
  readonly alpha: TrackState | undefined
}

const isDependentSample = (tracks: AvifTrackInspection, index: number): boolean =>
  tracks.color.samples.syncSamples[index] === 0 || tracks.alpha?.samples.syncSamples[index] === 0

// A shown key frame refreshes all eight slots with the same planes and entropy tables.
const referenceBytes = (slots: Slots, output?: Av1AnimationReference): number => {
  let bytes = 0
  const unique = new Set(slots)
  if (output) unique.add(output)
  for (const entry of unique) {
    if (!entry) continue
    const { y, u, v } = entry.decoded
    bytes +=
      y.byteLength +
      u.byteLength +
      v.byteLength +
      av1AnimationContextBytes +
      (entry.motion?.cells.length ?? 0) * av1MotionBytesPerCell
  }
  return bytes
}

const firstRequiredSample = (track: AvifTrackDescription, index: number): number => {
  let start = index
  while (start >= 0 && track.samples.syncSamples[start] !== 1) start--
  if (start < 0) throw invalidInput('Animated AVIF has no preceding sync sample')
  return start
}

interface TrackOutput {
  readonly coded: AvifCodedImageInspection
  readonly state: TrackState
  readonly output: Av1AnimationReference
  readonly bytes: number
}

const decodeTrack = async (
  source: ImageSource,
  track: AvifTrackDescription,
  role: 'alpha' | 'color',
  start: number,
  end: number,
  previous: TrackState | undefined,
  retained: number,
  signal: AbortSignal | undefined,
): Promise<TrackOutput> => {
  const slots: Slots = previous?.slots.slice() ?? Array.from({ length: 8 })
  let sequence = previous?.sequence
  for (let index = start; index <= end; index++) {
    throwIfAborted(signal)
    const occupied = retained + referenceBytes(slots) + (track.samples.sizes[index] ?? 0)
    validateAvifWorkingBytes(occupied)
    const coded = await inspectTrackSample(source, track, index, role, sequence)
    throwIfAborted(signal)
    sequence = coded.sequence
    if (role === 'alpha' && !sequence.monochrome)
      throw unsupportedOperation('AVIF alpha must use a monochrome AV1 sequence')
    if (coded.obus.some((obu) => obu.spatialId !== 0))
      throw unsupportedOperation('Layered AVIF animation samples are not supported')
    const frame = parseAv1AnimationFrame(
      sequence,
      coded.obus,
      slots.map((slot) => slot?.header),
    )
    let output: Av1AnimationReference | undefined
    if ('showExisting' in frame) {
      output = slots[frame.showExisting]
      if (!output) throw invalidInput('AVIF display reference is missing')
    } else {
      validateAvifFrameDimensions(coded, frame)
      const motionBytes = frame.header.inter
        ? Math.ceil(track.width / 8) * Math.ceil(track.height / 8) * av1MotionBytesPerCell
        : 0
      validateAvifWorkingBytes(
        occupied + motionBytes + estimateRestrictedAv1WorkingBytes(sequence, frame),
      )
      output = decodeAv1AnimationFrame(sequence, frame, slots)
      for (let slot = 0; slot < 8; slot++) {
        if (frame.header.refreshFrameFlags & (1 << slot)) slots[slot] = output
      }
    }
    if (index === end) {
      return {
        coded,
        state: { sequence, slots },
        output,
        bytes: coded.payloadBytes + referenceBytes(slots, output),
      }
    }
  }
  throw invalidInput('Animated AVIF sample range is empty')
}

// Color and auxiliary samples can have different random access points. A seek
// replays only the necessary prefix in each track. Keep references in native
// YUV and monochrome planes, never in the color-managed display format.
const decodeAvifTrackFrame = async (
  source: ImageSource,
  tracks: AvifTrackInspection,
  index: number,
  limits: ImageLimits,
  previous: AvifPlayback | undefined,
  signal: AbortSignal | undefined,
) => {
  const { color, alpha } = tracks
  const adjacent = previous?.index === index - 1 ? previous : undefined
  const colorState = color.samples.syncSamples[index] === 0 ? adjacent?.color : undefined
  const alphaState = alpha?.samples.syncSamples[index] === 0 ? adjacent?.alpha : undefined
  const colorStart = colorState ? index : firstRequiredSample(color, index)
  const alphaStart = alpha && !alphaState ? firstRequiredSample(alpha, index) : index
  validateAnimationPixels(
    color.width,
    color.height,
    index - Math.min(colorStart, alphaStart) + 1,
    limits,
  )
  const picture = await decodeTrack(
    source,
    color,
    'color',
    colorStart,
    index,
    colorState,
    alphaState ? referenceBytes(alphaState.slots) : 0,
    signal,
  )
  const mask = alpha
    ? await decodeTrack(
        source,
        alpha,
        'alpha',
        alphaStart,
        index,
        alphaState,
        picture.bytes,
        signal,
      )
    : undefined
  const workingBytes =
    picture.bytes + (mask?.bytes ?? 0) + color.width * Math.min(32, color.height) * 4
  validateAvifWorkingBytes(workingBytes)
  return {
    inspection: describeAvifTrackFrame(tracks, picture.coded, mask?.coded),
    playback: { index, color: picture.state, alpha: mask?.state },
    color: { coded: picture.coded, frame: picture.output.decoded },
    alpha: mask ? { coded: mask.coded, frame: mask.output.decoded } : undefined,
    workingBytes,
  }
}

export type AvifReferenceFrame = Awaited<ReturnType<typeof decodeAvifTrackFrame>>

export const readAvifTrackFrame = async (
  source: ImageSource,
  tracks: AvifTrackInspection,
  index: number,
  limits: ImageLimits,
  signal: AbortSignal | undefined,
  playback?: { readonly previous: AvifPlayback | undefined },
) => {
  const dependent = isDependentSample(tracks, index)
  // A single key-frame request can stream rows. During playback, keep its
  // native reconstruction if the next sample will need it as a reference.
  if (dependent || (playback && isDependentSample(tracks, index + 1))) {
    try {
      const reference = await decodeAvifTrackFrame(
        source,
        tracks,
        index,
        limits,
        playback?.previous,
        signal,
      )
      return { inspection: reference.inspection, reference }
    } catch (error) {
      // An independently selectable key frame can still use the still-image
      // path if it needs features or a memory budget unavailable for references.
      if (
        dependent ||
        !(error instanceof ImageError) ||
        (error.code !== 'UNSUPPORTED_OPERATION' && error.code !== 'LIMIT_EXCEEDED')
      )
        throw error
    }
  }
  return { inspection: await inspectAvifTrackFrame(source, tracks, index), reference: undefined }
}

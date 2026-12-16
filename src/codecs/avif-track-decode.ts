import { throwIfAborted } from '../abort.ts'
import { ImageError, invalidInput, unsupportedOperation } from '../errors.ts'
import { type ImageLimits, validateAnimationPixels } from '../limits.ts'
import type { ImageSource } from '../source.ts'
import { type Av1Obu, type Av1SequenceHeader, av1ObuType } from './av1.ts'
import { applyAv1FilmGrain, estimateAv1FilmGrainWorkingBytes } from './av1-film-grain.ts'
import { type Av1Frame, parseAv1AnimationFrame } from './av1-frame.ts'
import { av1MotionBytesPerCell, av1MotionWorkingBytes } from './av1-inter.ts'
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
  readonly lastFrameId: number | undefined
  readonly slots: Slots
}

export interface AvifPlayback {
  readonly index: number
  readonly color: TrackState
  readonly alpha: TrackState | undefined
}

interface PlaybackCursor {
  readonly previous: AvifPlayback | undefined
  readonly hidden: number
}

const isDependentSample = (tracks: AvifTrackInspection, index: number): boolean =>
  tracks.color.samples.syncSamples[index] === 0 || tracks.alpha?.samples.syncSamples[index] === 0

// A shown key frame refreshes all eight slots with the same planes and entropy tables.
const referenceBytes = (slots: Slots, output?: Av1AnimationReference, previous?: Slots): number => {
  let bytes = 0
  const unique = new Set(slots)
  if (previous) for (const entry of previous) unique.add(entry)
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

// Spatial layers and timed samples use the same reference slots. Charge
// aliased planes only once and check the peak before reconstructing a frame.
export const decodeAvifReference = (
  sequence: Av1SequenceHeader,
  frame: Av1Frame,
  slots: Slots,
  occupied: number,
  outputBytesPerPixel: number,
  previous?: Slots,
): Av1AnimationReference => {
  const { invalidSlots, refreshFrameFlags } = frame.header
  if (invalidSlots) {
    for (let slot = 0; slot < 8; slot++) if (invalidSlots & (1 << slot)) slots[slot] = undefined
  }
  validateAvifWorkingBytes(
    occupied +
      referenceBytes(slots, undefined, previous) +
      av1MotionWorkingBytes(frame.header) +
      estimateRestrictedAv1WorkingBytes(sequence, frame, false, outputBytesPerPixel),
  )
  const output = decodeAv1AnimationFrame(sequence, frame, slots)
  for (let slot = 0; slot < 8; slot++) if (refreshFrameFlags & (1 << slot)) slots[slot] = output
  return output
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

// Grain is a display effect. The same slot may be predicted from, shown
// again, or replayed on a seek. Never synthesize into its reference planes.
const grainDisplayBytes = ({ state, output }: TrackOutput): number => {
  if (!output.header.filmGrain) return 0
  const { y, u, v, width } = output.decoded
  return (
    y.byteLength +
    u.byteLength +
    v.byteLength +
    estimateAv1FilmGrainWorkingBytes(width, state.sequence)
  )
}

const displayFrame = ({ state, output }: TrackOutput) => {
  const grain = output.header.filmGrain
  const decoded = output.decoded
  if (!grain) return decoded
  const frame = { ...decoded, y: decoded.y.slice(), u: decoded.u.slice(), v: decoded.v.slice() }
  applyAv1FilmGrain(state.sequence, frame, grain)
  return frame
}

// A temporal unit can carry several hidden pictures ahead of its single
// display event. Keep each frame header with its tile groups. Limit the
// supported burst to eight hidden pictures to bound work per sample.
const animationUnits = (obus: readonly Av1Obu[]) => {
  const units: (readonly Av1Obu[])[] = []
  let start = 0
  let found = false
  for (let i = 0; i < obus.length; i++) {
    const obu = obus[i]
    if (!obu) throw invalidInput('Missing AV1 OBU')
    if (obu.spatialId !== 0)
      throw unsupportedOperation('Layered AVIF animation samples are not supported')
    if (obu.type === av1ObuType.frame || obu.type === av1ObuType.frameHeader) {
      if (found) {
        if (units.length === 8)
          throw unsupportedOperation('AVIF sample contains more than eight hidden pictures')
        units.push(obus.slice(start, i))
        start = i
      }
      found = true
    } else if (
      found &&
      (obu.type === av1ObuType.temporalDelimiter || obu.type === av1ObuType.sequenceHeader)
    ) {
      throw invalidInput('AVIF sample has a misplaced delimiter or sequence header')
    }
  }
  units.push(start ? obus.slice(start) : obus)
  return units
}

interface PlaybackWork {
  readonly limits: ImageLimits
  readonly displayed: number
  hidden: number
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
  work: PlaybackWork,
): Promise<TrackOutput> => {
  const slots: Slots = previous?.slots.slice() ?? Array.from({ length: 8 })
  let sequence = previous?.sequence
  let lastFrameId = previous?.lastFrameId
  for (let index = start; index <= end; index++) {
    throwIfAborted(signal)
    const occupied = retained + (track.samples.sizes[index] ?? 0)
    validateAvifWorkingBytes(occupied + referenceBytes(slots))
    const coded = await inspectTrackSample(source, track, index, role, sequence)
    sequence = coded.sequence
    if (role === 'alpha' && !sequence.monochrome)
      throw unsupportedOperation('AVIF alpha must use a monochrome AV1 sequence')
    const units = animationUnits(coded.obus)
    if (units.length > 1) {
      if (track.samples.syncSamples[index] === 1)
        throw unsupportedOperation('AVIF sync samples must contain a shown key frame')
      work.hidden += units.length - 1
      validateAnimationPixels(track.width, track.height, work.displayed + work.hidden, work.limits)
    }
    for (const [unit, obus] of units.entries()) {
      throwIfAborted(signal)
      const frame = parseAv1AnimationFrame(
        sequence,
        obus,
        slots.map((slot) => slot?.header),
      )
      const show = 'showExisting' in frame || frame.header.showFrame
      if (show !== (unit === units.length - 1))
        throw invalidInput('AVIF sample must end in exactly one displayed picture')
      let output: Av1AnimationReference
      if ('showExisting' in frame) {
        const saved = slots[frame.showExisting]
        if (!saved) throw invalidInput('AVIF display reference is missing')
        output = saved
        // Showing a hidden key is a reset. Unlike an inter picture, that
        // key cannot be shown again, even through a different slot.
        if (!saved.header.inter) {
          output = { ...saved, header: { ...saved.header, showableFrame: false } }
          slots.fill(output)
        }
      } else {
        validateAvifFrameDimensions(coded, frame)
        const { frameId, inter, showFrame } = frame.header
        if (sequence.frameIdNumbersPresent) {
          if (lastFrameId !== undefined && (inter || !showFrame)) {
            const modulus = 1 << sequence.frameIdBits
            const advance = (frameId - lastFrameId) & (modulus - 1)
            if (!advance || advance >= modulus / 2)
              throw invalidInput('AV1 frame IDs must advance within the sequence')
          }
          lastFrameId = frameId
        }
        output = decodeAvifReference(sequence, frame, slots, occupied, 4, previous?.slots)
      }
      if (show && index === end) {
        return {
          coded,
          state: { sequence, slots, lastFrameId },
          output,
          bytes: coded.payloadBytes + referenceBytes(slots, output, previous?.slots),
        }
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
  playback: PlaybackCursor | undefined,
  signal: AbortSignal | undefined,
) => {
  const { color, alpha } = tracks
  const previous = playback?.previous
  const adjacent = previous?.index === index - 1 ? previous : undefined
  const colorState = color.samples.syncSamples[index] === 0 ? adjacent?.color : undefined
  const alphaState = alpha?.samples.syncSamples[index] === 0 ? adjacent?.alpha : undefined
  const colorStart = colorState ? index : firstRequiredSample(color, index)
  const alphaStart = alpha && !alphaState ? firstRequiredSample(alpha, index) : index
  const displayed = playback ? tracks.frames : index - Math.min(colorStart, alphaStart) + 1
  const work = { limits, displayed, hidden: playback?.hidden ?? 0 }
  validateAnimationPixels(color.width, color.height, displayed, limits)
  const picture = await decodeTrack(
    source,
    color,
    'color',
    colorStart,
    index,
    colorState,
    alphaState ? referenceBytes(alphaState.slots) : 0,
    signal,
    work,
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
        work,
      )
    : undefined
  const workingBytes =
    picture.bytes +
    (mask?.bytes ?? 0) +
    grainDisplayBytes(picture) +
    (mask ? grainDisplayBytes(mask) : 0) +
    color.width * Math.min(32, color.height) * 4
  validateAvifWorkingBytes(workingBytes)
  return {
    inspection: describeAvifTrackFrame(tracks, picture.coded, mask?.coded),
    hidden: work.hidden,
    playback: { index, color: picture.state, alpha: mask?.state },
    color: { coded: picture.coded, frame: displayFrame(picture) },
    alpha: mask ? { coded: mask.coded, frame: displayFrame(mask) } : undefined,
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
  playback?: PlaybackCursor,
) => {
  const dependent = isDependentSample(tracks, index)
  // A single key-frame request can stream rows. During playback, keep its
  // native reconstruction if the next sample will need it as a reference.
  if (dependent || (playback && isDependentSample(tracks, index + 1))) {
    try {
      const reference = await decodeAvifTrackFrame(source, tracks, index, limits, playback, signal)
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

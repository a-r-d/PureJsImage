import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded } from '../../errors.ts'
import type { AstroFrame, AstroSource } from './frame.ts'
import { alignedSource } from './registration-resample.ts'
import type { SerFrame, SerFrameRange, SerLayout, SerVideo } from './ser.ts'
import { type StackedFrame, type StackOptions, stackFrames } from './stack-tiles.ts'

const bayer = (layout: SerLayout): boolean =>
  layout !== 'RGB' && layout !== 'BGR' && layout !== 'MONO'

/**
 * Mean squared horizontal and vertical differences in stored sample units.
 * Skip one site in a Bayer mosaic to compare only equal filter positions.
 */
export const serFrameQuality = (frame: SerFrame, layout: SerLayout): number => {
  const { width, height, data } = frame
  const step = bayer(layout) ? 2 : 1
  const channels = layout === 'RGB' || layout === 'BGR' ? 3 : 1
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= step ||
    height <= step ||
    width * height * channels !== data.length
  )
    throw invalidInput('Invalid SER quality region or layout')
  const dx = channels * step
  const dy = width * dx
  let total = 0
  for (let y = 0; y < height - step; y++) {
    const start = y * width * channels
    const end = start + (width - step) * channels
    for (let i = start; i < end; i++) {
      const v = data[i] ?? 0
      const horizontal = (data[i + dx] ?? 0) - v
      const vertical = (data[i + dy] ?? 0) - v
      total += horizontal * horizontal + vertical * vertical
    }
  }
  return total / (2 * channels * (width - step) * (height - step))
}

export interface SerFrameScore {
  readonly index: number
  readonly score: number
}

/** Rank sharpest first, preferring the earlier frame on ties. */
export const rankSerFrames = async (
  video: SerVideo,
  options: Omit<SerFrameRange, 'timestamp'> = {},
): Promise<readonly SerFrameScore[]> => {
  const count = options.count ?? video.frameCount - (options.start ?? 0)
  if (count > 100_000) throw limitExceeded('Select at most 100000 SER frames to rank')
  const scores: SerFrameScore[] = []
  for await (const frame of video.frames({ ...options, timestamp: false })) {
    scores.push({ index: frame.index, score: serFrameQuality(frame, video.layout) })
  }
  throwIfAborted(options.signal)
  return scores.sort((a, b) => b.score - a.score || a.index - b.index)
}

/** Expose one raw SER channel for region-based measurement or processing. */
export const serFrameSource = (video: SerVideo, index: number, channel?: number): AstroSource => {
  const plane = channel ?? 0
  if (!Number.isInteger(index) || index < 0 || index >= video.frameCount)
    throw invalidInput('SER frame index out of range')
  if (
    (channel === undefined && video.channels !== 1) ||
    !Number.isInteger(plane) ||
    plane < 0 ||
    plane >= video.channels
  )
    throw invalidInput('Select a valid SER channel in storage order')
  return {
    width: video.width,
    height: video.height,
    async read(region, signal) {
      const frame = await video.readFrame(index, {
        region,
        timestamp: false,
        ...(signal ? { signal } : {}),
      })
      if (video.channels === 1) return frame
      const count = frame.width * frame.height
      const data = frame.data instanceof Uint8Array ? new Uint8Array(count) : new Uint16Array(count)
      for (let i = 0; i < count; i++) data[i] = frame.data[i * 3 + plane] ?? 0
      return { width: frame.width, height: frame.height, data }
    },
  }
}

export interface SerStackOptions extends StackOptions {
  /** Zero-based channel in file order. Required for RGB or BGR. */
  readonly channel?: number
  /** Search radius in whole pixels for global translation. Zero disables alignment. */
  readonly maxShift?: number
}

export interface SerShift {
  readonly index: number
  /** Moving frame's offset relative to the first selected frame. */
  readonly dx: number
  readonly dy: number
}

// A fixed central patch makes the number of residuals and reference samples
// identical at each candidate shift. Prefer the smallest translation on ties.
const match = (reference: AstroFrame, moving: AstroFrame, radius: number, step: number) => {
  let dx = 0,
    dy = 0,
    best = Infinity
  for (let y = -radius; y <= radius; y += step) {
    for (let x = -radius; x <= radius; x += step) {
      let error = 0
      for (let j = radius; j < reference.height - radius && error <= best; j++) {
        const row = j * reference.width
        const offset = y * reference.width + x
        for (let i = row + radius; i < row + reference.width - radius; i++) {
          const delta = (reference.data[i] ?? 0) - (moving.data[i + offset] ?? 0)
          error += delta * delta
        }
      }
      if (error < best || (error === best && x * x + y * y < dx * dx + dy * dy)) {
        dx = x
        dy = y
        best = error
      }
    }
  }
  return { dx, dy }
}

/** Stack distinct selected frames on the first frame's integer grid. */
export const stackSerFrames = async (
  video: SerVideo,
  indices: readonly number[],
  options: SerStackOptions = {},
): Promise<StackedFrame & { readonly shifts: readonly SerShift[] }> => {
  throwIfAborted(options.signal)
  if (
    !indices.length ||
    indices.length > 100_000 ||
    indices.length > video.frameCount ||
    new Set(indices).size !== indices.length
  )
    throw invalidInput('Select 1 to 100000 distinct SER frames')
  const radius = options.maxShift ?? 0
  const step = bayer(video.layout) ? 2 : 1
  const width = Math.min(video.width, 96 + 2 * radius)
  const height = Math.min(video.height, 96 + 2 * radius)
  if (
    !Number.isInteger(radius) ||
    radius < 0 ||
    radius > 16 ||
    radius % step !== 0 ||
    (radius > 0 && Math.min(width, height) < 2 * radius + 4)
  )
    throw invalidInput('SER maxShift must fit the frame, preserve Bayer phase and be in 0..16')
  const patch = {
    width,
    height,
    x: Math.floor((video.width - width) / 2),
    y: Math.floor((video.height - height) / 2),
  }
  const shifts: SerShift[] = []
  const sources: AstroSource[] = []
  let reference: AstroFrame | undefined
  for (const index of indices) {
    throwIfAborted(options.signal)
    const source = serFrameSource(video, index, options.channel)
    let dx = 0,
      dy = 0
    if (radius) {
      const moving = await source.read(patch, options.signal)
      if (!reference) reference = moving
      else {
        const displacement = match(reference, moving, radius, step)
        dx = displacement.dx
        dy = displacement.dy
      }
    }
    shifts.push({ index, dx, dy })
    sources.push(
      dx || dy
        ? alignedSource(source, { a: 1, b: 0, c: 0, d: 1, tx: -dx, ty: -dy }, video, {
            method: 'nearest',
          })
        : source,
    )
  }
  return { ...(await stackFrames(sources, options)), shifts }
}

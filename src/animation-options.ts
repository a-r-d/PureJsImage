import type { ImageAnimationDecoder } from './codec.ts'
import { invalidInput } from './errors.ts'
import type { ImageOpenOptions } from './image-core.ts'

export interface AnimationSelection {
  frames(total: number): number
  apply(source: ImageAnimationDecoder): ImageAnimationDecoder
}
const validDelay = (n: number) => Number.isInteger(n) && n >= 0 && n <= 655350

export function animationOptions(
  { animated, frameRange, delayMs }: ImageOpenOptions,
  max: number,
): AnimationSelection | undefined {
  if (frameRange === undefined && delayMs === undefined) return
  if (!animated) throw invalidInput('frameRange and delayMs require animated: true')
  if (
    frameRange !== undefined &&
    (!frameRange ||
      !Number.isSafeInteger(frameRange.start) ||
      frameRange.start < 0 ||
      frameRange.start >= max)
  )
    throw invalidInput('Invalid starting frame')
  const { start = 0, count } = frameRange ?? {}
  if (count !== undefined && (!Number.isSafeInteger(count) || count < 1 || count > max - start))
    throw invalidInput('Invalid frame count')
  let delays = delayMs
  if (delayMs !== undefined) {
    if (typeof delayMs === 'number') {
      if (!validDelay(delayMs)) throw invalidInput('Invalid animation delay')
    } else {
      if (!Array.isArray(delayMs) || !delayMs.length || delayMs.length > max - start)
        throw invalidInput('Invalid animation delays')
      for (const value of delayMs)
        if (!validDelay(value)) throw invalidInput('Invalid animation delay')
      delays = Object.freeze([...delayMs])
    }
  }
  function frames(total: number) {
    const length = count ?? total - start
    if (start >= total || length > total - start)
      throw invalidInput('Frame range outside animation')
    if (typeof delays === 'object' && delays.length !== length)
      throw invalidInput('Expected one delay per selected frame')
    return length
  }
  return {
    frames,
    apply(source) {
      const frameCount = frames(source.frameCount)
      return {
        width: source.width,
        height: source.height,
        pixelFormat: source.pixelFormat,
        ...(source.colorSemantics && { colorSemantics: source.colorSemantics }),
        loop: source.loop,
        ...(source.loopIncludesFirstPlay && { loopIncludesFirstPlay: true }),
        frameCount,
        async *frames(signal) {
          let index = 0
          for await (const frame of source.frames(signal)) {
            signal?.throwIfAborted()
            if (frame.index < start) continue
            const durationMs =
              typeof delays === 'number' ? delays : (delays?.[index] ?? frame.durationMs)
            yield { index, durationMs, decode: (request) => frame.decode(request) }
            index++
            if (index === frameCount && start + frameCount < source.frameCount) break
          }
          if (index !== frameCount) throw invalidInput('Unexpected animation frame count')
        },
      }
    },
  }
}

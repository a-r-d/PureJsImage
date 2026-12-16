import { canvasBackground } from './canvas-color.ts'
import type { PixelColorSemantics } from './color.ts'
import { invalidInput, limitExceeded } from './errors.ts'
import {
  orderedBlocks,
  spoolTiles,
  temporaryStorageError,
  tileSize,
  transfer,
} from './geometry-storage.ts'
import { rec709Luma } from './luma.ts'
import { type Background, type ImageWarp, validBackground } from './pipeline.ts'
import type { PixelBlock, PixelFormat } from './pixel.ts'
import type { ImageRuntime, TemporaryStore } from './runtime.ts'

export type { ImageWarp } from './pipeline.ts'

export interface WarpOptions {
  /** Output canvas in pixels. Omitted axes keep the input size. */
  readonly width?: number
  readonly height?: number
  readonly interpolation?: 'nearest' | 'bilinear'
  /** Outside the source, use this color or extend the nearest edge. */
  readonly background?: Background | 'extend'
  /** Maximum in-memory temporary backing for random access. Default 64 MiB. */
  readonly maxMemoryBytes?: number
}

export interface AffineOptions extends WarpOptions {
  /** Translation in output pixels after the matrix. */
  readonly dx?: number
  readonly dy?: number
}

interface Mapping {
  /** Upper bound on the source rows needed at once, or Infinity for reverse traversal. */
  readonly rows: number
  last(y: number): number
  span(x: number, y: number, count: number, xy: Float64Array): void
}

type MapFactory = (outWidth: number, outHeight: number) => Mapping

function finite(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value))
    throw invalidInput('Expected finite transform coordinates')
  return value
}

function validateOptions(options: WarpOptions): void {
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw invalidInput('Expected warp options')
}

function warp(options: WarpOptions, create: MapFactory): ImageWarp {
  const {
    width,
    height,
    interpolation = 'bilinear',
    background = 'transparent',
    maxMemoryBytes = 64 * 1024 * 1024,
  } = options
  for (const size of [width, height]) {
    if (size !== undefined && (!Number.isSafeInteger(size) || size < 1))
      throw invalidInput('Invalid warp dimensions')
  }
  if (!Number.isSafeInteger(maxMemoryBytes) || maxMemoryBytes < 0)
    throw invalidInput('Invalid warp memory limit')
  if (interpolation !== 'nearest' && interpolation !== 'bilinear')
    throw invalidInput('Expected nearest or bilinear interpolation')
  if (
    background !== 'transparent' &&
    background !== 'extend' &&
    (typeof background !== 'string' || !/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(background))
  )
    throw invalidInput('Invalid warp background')
  return Object.freeze<ImageWarp>({
    ...(width !== undefined && { width }),
    ...(height !== undefined && { height }),
    plan(w, h, format, color) {
      if (format !== 'gray8' && format !== 'rgb8' && format !== 'rgba8')
        throw invalidInput('Expected 8-bit warp pixels')
      const channels = format === 'gray8' ? 1 : format === 'rgb8' ? 3 : 4
      const outWidth = width ?? w
      const outHeight = height ?? h
      const map = create(outWidth, outHeight)
      const rows = Math.min(h, map.rows)
      const streaming = map.rows <= 256 && rows * w * channels <= 8 * 1024 * 1024
      return {
        memoryClass: streaming ? 'streaming-rows' : 'temporary-storage',
        apply(blocks, runtime, signal) {
          const job = {
            w,
            h,
            outWidth,
            outHeight,
            channels,
            format,
            map,
            background,
            color,
            nearest: interpolation === 'nearest',
          }
          return streaming
            ? stream(job, blocks, rows, signal)
            : tiles(job, blocks, runtime, maxMemoryBytes, signal)
        },
      }
    },
  })
}

/** Forward transform: x' = a*x + b*y + dx, y' = c*x + d*y + dy.
 * Integer coordinates are pixel centers. */
export function affine(matrix: readonly number[], options: AffineOptions = {}): ImageWarp {
  validateOptions(options)
  if (!Array.isArray(matrix) || matrix.length !== 4)
    throw invalidInput('Expected four row-major affine coefficients')
  const a = finite(matrix[0])
  const b = finite(matrix[1])
  const c = finite(matrix[2])
  const d = finite(matrix[3])
  const det = finite(a * d - b * c)
  if (Math.abs(det) <= Number.EPSILON * (Math.abs(a * d) + Math.abs(b * c)))
    throw invalidInput('Affine matrix is singular')
  const xx = finite(d / det),
    xy = finite(-b / det),
    yx = finite(-c / det),
    yy = finite(a / det)
  const { dx = 0, dy = 0 } = options
  finite(dx)
  finite(dy)
  return warp(options, (width, height) => {
    const minX = -dx,
      maxX = width - 1 - dx
    const maxTerm = Math.max(yx * minX, yx * maxX)
    for (const x of [minX, maxX])
      for (const y of [-dy, height - 1 - dy]) {
        finite(xx * x + xy * y)
        finite(yx * x + yy * y)
      }
    return {
      rows: yy < 0 ? Infinity : Math.ceil(Math.abs(yx) * (width - 1)) + 3,
      last: (y) => Math.floor(maxTerm + yy * (y - dy)) + 1,
      span(x, y, count, points) {
        const ox = xy * (y - dy),
          oy = yy * (y - dy)
        for (let i = 0; i < count; i++) {
          const u = x + i - dx
          points[2 * i] = xx * u + ox
          points[2 * i + 1] = yx * u + oy
        }
      },
    }
  })
}

/** Clockwise rotation about the center, clipping to the original canvas. */
export function rotateFixed(
  degrees: number,
  options: Omit<WarpOptions, 'width' | 'height'> = {},
): ImageWarp {
  validateOptions(options)
  const angle = ((finite(degrees) % 360) * Math.PI) / 180
  const cos = Math.abs(Math.cos(angle)) < 1e-14 ? 0 : Math.cos(angle)
  const sin = Math.abs(Math.sin(angle)) < 1e-14 ? 0 : Math.sin(angle)
  const { interpolation, background, maxMemoryBytes } = options
  const config = {
    ...(interpolation !== undefined && { interpolation }),
    ...(background !== undefined && { background }),
    ...(maxMemoryBytes !== undefined && { maxMemoryBytes }),
  }
  const matrix = [cos, -sin, sin, cos]
  affine(matrix, config)
  return Object.freeze<ImageWarp>({
    plan(w, h, format, color) {
      const x = (w - 1) / 2,
        y = (h - 1) / 2
      return affine(matrix, {
        ...config,
        dx: x - cos * x + sin * y,
        dy: y - sin * x - cos * y,
      }).plan(w, h, format, color)
    },
  })
}

/** Horizontal and vertical shear angles in degrees, about the top-left pixel. */
export function skew(
  options: AffineOptions & { readonly x?: number; readonly y?: number },
): ImageWarp {
  validateOptions(options)
  const { x = 0, y = 0 } = options
  if (Math.abs(finite(x)) >= 90 || Math.abs(finite(y)) >= 90)
    throw invalidInput('Skew angles must be between -90 and 90 degrees')
  return affine([1, Math.tan((x * Math.PI) / 180), Math.tan((y * Math.PI) / 180), 1], options)
}

function bounded(radius: number, span: Mapping['span']): Mapping {
  const distance = Math.ceil(radius)
  return { rows: 2 * distance + 2, last: (y) => y + distance + 1, span }
}

/** Radial magnification within a circle. A negative strength pinches the center. */
export function fisheye(
  options: WarpOptions & {
    readonly strength?: number
    readonly radius?: number
    readonly centerX?: number
    readonly centerY?: number
  } = {},
): ImageWarp {
  validateOptions(options)
  const { strength = 0.6, radius, centerX, centerY } = options
  if (finite(strength) < -0.5 || strength > 1)
    throw invalidInput('Fisheye strength must be in [-0.5, 1]')
  if (radius !== undefined && finite(radius) <= 0) throw invalidInput('Expected a positive radius')
  if (centerX !== undefined) finite(centerX)
  if (centerY !== undefined) finite(centerY)
  return warp(options, (width, height) => {
    const cx = centerX ?? (width - 1) / 2,
      cy = centerY ?? (height - 1) / 2
    const r = radius ?? Math.min(width, height) / 2
    // The largest radial shift is r * |strength| * max(t - t^3), for 0 <= t <= 1.
    return bounded((r * Math.abs(strength) * 2) / (3 * Math.sqrt(3)), (x, y, count, points) => {
      const j = y - cy
      const v = j / r
      for (let k = 0; k < count; k++) {
        const i = x + k - cx
        const u = i / r
        const f = strength * Math.max(0, 1 - u * u - v * v)
        points[2 * k] = x + k - i * f
        points[2 * k + 1] = y - j * f
      }
    })
  })
}

export interface DisplacementMap {
  readonly width: number
  readonly height: number
  readonly format: 'gray8' | 'rgb8' | 'rgba8'
  readonly data: Uint8Array
  readonly stride?: number
}

/** Red controls horizontal shift, green controls vertical shift. Gray supplies both.
 * 128 is neutral, 0 and 255 are the negative and positive endpoints. */
export function displace(
  map: DisplacementMap,
  options: WarpOptions & { readonly x?: number; readonly y?: number } = {},
): ImageWarp {
  validateOptions(options)
  const { x = 10, y = 0 } = options
  finite(x)
  finite(y)
  if (!map || typeof map !== 'object') throw invalidInput('Expected a displacement map')
  const { data, width, height, format } = map
  const channels = format === 'gray8' ? 1 : format === 'rgb8' ? 3 : format === 'rgba8' ? 4 : 0
  const { stride = width * channels } = map
  if (
    !channels ||
    !(data instanceof Uint8Array) ||
    !Number.isSafeInteger(width) ||
    width < 1 ||
    !Number.isSafeInteger(height) ||
    height < 1 ||
    !Number.isSafeInteger(stride) ||
    stride < width * channels ||
    (height - 1) * stride + width * channels > data.length
  )
    throw invalidInput('Invalid displacement map pixels')
  const step = channels === 1 ? 1 : 2
  if (width * height * step > 8 * 1024 * 1024)
    throw limitExceeded('Displacement map exceeds 8 MiB of samples')
  const samples = new Uint8Array(width * height * step)
  for (let j = 0, k = 0; j < height; j++)
    for (let i = 0; i < width; i++) {
      const offset = j * stride + i * channels
      samples[k++] = Number(data[offset])
      if (step === 2) samples[k++] = Number(data[offset + 1])
    }
  const shifts = Float64Array.from({ length: 256 }, (_, i) => (i - 128) / (i < 128 ? 128 : 127))
  return warp(options, (ow, oh) =>
    bounded(Math.abs(y), (left, top, count, points) => {
      const row = Math.floor(((top + 0.5) * height) / oh) * width
      for (let i = 0; i < count; i++) {
        const p = (row + Math.floor(((left + i + 0.5) * width) / ow)) * step
        points[i * 2] = left + i - x * Number(shifts[Number(samples[p])])
        points[i * 2 + 1] = top - y * Number(shifts[Number(samples[p + step - 1])])
      }
    }),
  )
}

export interface ExtendOptions {
  readonly top?: number
  readonly bottom?: number
  readonly left?: number
  readonly right?: number
  /** Fill the new space, copy the closest edge, reflect, or tile the original. */
  readonly extendWith?: 'background' | 'copy' | 'mirror' | 'repeat'
  /** Background extension uses straight RGBA. Default transparent. */
  readonly background?: Background
  readonly maxMemoryBytes?: number
}

function repeatedIndex(index: number, size: number, mirror: boolean): number {
  const period = mirror ? size * 2 : size
  const position = ((index % period) + period) % period
  return position < size ? position : period - 1 - position
}

/** Add space around an image without scaling its contents. A number sets all four sides. */
export function extend(options: number | ExtendOptions): ImageWarp {
  if (typeof options === 'number')
    options = { top: options, bottom: options, left: options, right: options }
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw invalidInput('Expected canvas extension options')
  const {
    left = 0,
    top = 0,
    right = 0,
    bottom = 0,
    extendWith = 'background',
    background = 'transparent',
    maxMemoryBytes = 64 * 1024 * 1024,
  } = options
  for (const edge of [left, top, right, bottom]) {
    if (!Number.isSafeInteger(edge) || edge < 0)
      throw invalidInput('Extension requires nonnegative integer edges')
  }
  if (!['background', 'copy', 'mirror', 'repeat'].includes(extendWith))
    throw invalidInput('Unknown extension mode')
  validBackground(background)
  if (!Number.isSafeInteger(maxMemoryBytes) || maxMemoryBytes < 0)
    throw invalidInput('Invalid extension memory limit')
  const extraWidth = left + right,
    extraHeight = top + bottom
  const solid = extendWith === 'background'
  const mirror = extendWith === 'mirror'
  return Object.freeze<ImageWarp>({
    extraWidth,
    extraHeight,
    ensureAlpha: solid && (extraWidth > 0 || extraHeight > 0),
    plan(w, h, format, color) {
      const channels = format === 'gray8' ? 1 : format === 'rgb8' ? 3 : 4
      const outWidth = w + extraWidth,
        outHeight = h + extraHeight
      if (!extraWidth && !extraHeight)
        return { memoryClass: 'streaming-rows', apply: (blocks) => blocks }
      if (solid || extendWith === 'copy') {
        return {
          memoryClass: 'streaming-rows',
          apply(blocks, _runtime, signal) {
            return extendRows(
              { w, h, format, channels, outWidth, outHeight },
              blocks,
              top,
              left,
              solid ? background : undefined,
              signal,
              color,
            )
          },
        }
      }
      // Vertical repetition may need the last row before the first. A mirror
      // only needs the deeper of its two reflected bands.
      const rows = Math.min(h, mirror ? Math.max(top, bottom, 1) : extraHeight ? h : 1)
      const streaming = rows <= 256 && rows * w * channels <= 8 * 1024 * 1024
      const map: Mapping = {
        rows,
        last: (y) => repeatedIndex(y - top, h, mirror),
        span(x, y, count, points) {
          const row = repeatedIndex(y - top, h, mirror)
          for (let i = 0; i < count; i++) {
            points[i * 2] = repeatedIndex(x + i - left, w, mirror)
            points[i * 2 + 1] = row
          }
        },
      }
      const job: Job = {
        w,
        h,
        outWidth,
        outHeight,
        channels,
        format,
        map,
        background: 'transparent',
        nearest: true,
      }
      return {
        memoryClass: streaming ? 'streaming-rows' : 'temporary-storage',
        apply(blocks, runtime, signal) {
          return streaming
            ? stream(job, blocks, rows, signal)
            : tiles(job, blocks, runtime, maxMemoryBytes, signal)
        },
      }
    },
  })
}

/** Uniform solid border. */
export function border(size: number, background: Background = '#000000'): ImageWarp {
  return extend({ top: size, right: size, bottom: size, left: size, background })
}

type CanvasLayout = Pick<Job, 'w' | 'h' | 'outWidth' | 'outHeight' | 'format' | 'channels'>

async function* extendRows(
  layout: CanvasLayout,
  blocks: AsyncIterable<PixelBlock>,
  top: number,
  left: number,
  background: Background | undefined,
  signal?: AbortSignal,
  color?: PixelColorSemantics,
): AsyncGenerator<PixelBlock> {
  const { w, h, channels, format, outWidth, outHeight } = layout
  const length = w * channels,
    offset = left * channels
  const makeBlock = outputBlocks(layout)
  const row = new Uint8Array(outWidth * channels)
  if (background !== undefined && background !== 'transparent') {
    row.set(canvasBackground(background, color))
    const pixels = new Uint32Array(row.buffer)
    pixels.fill(pixels[0] ?? 0)
  }
  const blank = background === undefined ? undefined : row.slice()
  let target = makeBlock(0)
  let y = 0
  for await (const block of orderedBlocks('Extend', blocks, w, h, format, length)) {
    for (let r = 0; r < block.height; r++) {
      const start = r * block.stride
      const sourceY = block.y + r
      row.set(block.data.subarray(start, start + length), offset)
      if (!blank) {
        for (let i = 0; i < offset; i += channels) row.copyWithin(i, offset, offset + channels)
        for (let i = offset + length; i < row.length; i += channels)
          row.copyWithin(i, i - channels, i)
      }
      const end = sourceY === h - 1 ? outHeight : top + sourceY + 1
      while (y < end) {
        signal?.throwIfAborted()
        target.data.set(blank && y !== top + sourceY ? blank : row, (y - target.y) * target.stride)
        y++
        if (y === target.y + target.height) {
          yield target
          if (y < outHeight) target = makeBlock(y)
        }
      }
    }
  }
}

interface Job {
  readonly w: number
  readonly h: number
  readonly outWidth: number
  readonly outHeight: number
  readonly channels: number
  readonly format: PixelFormat
  readonly map: Mapping
  readonly color?: PixelColorSemantics | undefined
  readonly background: Background | 'extend'
  readonly nearest: boolean
}

function setBackground(source: Uint8Array, { background, channels, color }: Job): void {
  if (background === 'transparent' || background === 'extend') return
  const [red, green, blue, alpha] = canvasBackground(background, color)
  const start = source.length - channels
  if (channels === 4) source.set([red, green, blue, alpha], start)
  else if (channels === 3)
    source.set(
      [red, green, blue].map((value) => Math.round((value * alpha) / 255)),
      start,
    )
  else source[start] = Math.round((rec709Luma(red, green, blue) * alpha) / 255)
}

function interpolate(
  source: Uint8Array,
  offsets: Int32Array,
  channels: number,
  fx: number,
  fy: number,
  output: Uint8Array,
  target: number,
): void {
  const a = Number(offsets[0]),
    b = Number(offsets[1]),
    c = Number(offsets[2]),
    d = Number(offsets[3])
  let wa = (1 - fx) * (1 - fy),
    wb = fx * (1 - fy),
    wc = (1 - fx) * fy,
    wd = fx * fy
  let alpha = 1
  if (channels === 4) {
    wa *= Number(source[a + 3])
    wb *= Number(source[b + 3])
    wc *= Number(source[c + 3])
    wd *= Number(source[d + 3])
    alpha = wa + wb + wc + wd
    output[target + 3] = Math.round(alpha)
    if (alpha === 0) {
      output.fill(0, target, target + 3)
      return
    }
  }
  for (let i = 0; i < Math.min(3, channels); i++) {
    output[target + i] = Math.round(
      (Number(source[a + i]) * wa +
        Number(source[b + i]) * wb +
        Number(source[c + i]) * wc +
        Number(source[d + i]) * wd) /
        alpha,
    )
  }
}

// Each bilinear footprint touches at most two adjacent tiles per axis. Their
// slots are distinct even where the 8 by 8 cache wraps around.
const cacheSide = 8

function renderer(
  job: Job,
  source: Uint8Array,
  rows: number,
  store?: TemporaryStore,
  signal?: AbortSignal,
) {
  const { w, h, channels, outWidth, background, nearest, map } = job
  const outside = source.length - channels
  setBackground(source, job)
  const tileBytes = tileSize * tileSize * channels
  const across = Math.ceil(w / tileSize)
  const cacheWidth = Math.min(across, cacheSide)
  const tags = new Float64Array(store ? outside / tileBytes : 0).fill(-1)
  const views = Array.from({ length: tags.length }, (_, i) =>
    source.subarray(i * tileBytes, (i + 1) * tileBytes),
  )
  const points = new Float64Array(2 * tileSize)
  const offsets = new Int32Array(4)
  return async (output: Uint8Array, first: number, start: number, end: number): Promise<void> => {
    // Complete short columns of tiles while their source neighborhood is hot.
    for (let left = 0; left < outWidth; left += tileSize) {
      const count = Math.min(tileSize, outWidth - left)
      for (let y = start; y < end; y++) {
        signal?.throwIfAborted()
        map.span(left, y, count, points)
        let target = ((y - first) * outWidth + left) * channels
        for (let i = 0; i < count; i++, target += channels) {
          const sx = Number(points[i * 2]),
            sy = Number(points[i * 2 + 1])
          const x = Math.floor(nearest ? sx + 0.5 : sx),
            top = Math.floor(nearest ? sy + 0.5 : sy)
          const taps = nearest || (sx === x && sy === top) ? 1 : 4
          // Interior streaming samples share two consecutive pixels in each row.
          if (!store && taps === 4 && x >= 0 && top >= 0 && x + 1 < w && top + 1 < h) {
            const a = ((top % rows) * w + x) * channels
            const b = (((top + 1) % rows) * w + x) * channels
            offsets[0] = a
            offsets[1] = a + channels
            offsets[2] = b
            offsets[3] = b + channels
            interpolate(source, offsets, channels, sx - x, sy - top, output, target)
            continue
          }
          for (let k = 0; k < taps; k++) {
            let px = x + (k & 1),
              py = top + (k >> 1)
            if (px < 0 || py < 0 || px >= w || py >= h) {
              if (background !== 'extend') {
                offsets[k] = outside
                continue
              }
              px = Math.max(0, Math.min(w - 1, px))
              py = Math.max(0, Math.min(h - 1, py))
            }
            if (!store) {
              offsets[k] = ((py % rows) * w + px) * channels
              continue
            }
            const tx = Math.floor(px / tileSize),
              ty = Math.floor(py / tileSize)
            const id = ty * across + tx
            const slot = (ty % cacheSide) * cacheWidth + (tx % cacheSide)
            const base = slot * tileBytes
            if (tags[slot] !== id) {
              const view = views[slot]
              if (!view) throw invalidInput('Missing warp tile')
              await transfer('Warp', store, 'read', view, id * tileBytes)
              signal?.throwIfAborted()
              tags[slot] = id
            }
            offsets[k] = base + ((py % tileSize) * tileSize + (px % tileSize)) * channels
          }
          if (taps === 1) {
            const from = Number(offsets[0])
            for (let c = 0; c < channels; c++) output[target + c] = Number(source[from + c])
          } else interpolate(source, offsets, channels, sx - x, sy - top, output, target)
        }
      }
    }
  }
}

// Only reuse a block after its consumer explicitly returns it.
function outputBlocks({ outWidth: width, outHeight, format, channels }: CanvasLayout) {
  const stride = width * channels
  const capacity = Math.min(16, Math.max(1, Math.floor(65536 / stride)), outHeight)
  let spare: Uint8Array | undefined
  return (y: number): PixelBlock => {
    const height = Math.min(capacity, outHeight - y)
    const buffer = spare ?? new Uint8Array(capacity * stride)
    spare = undefined
    return {
      x: 0,
      y,
      width,
      height,
      format,
      stride,
      data: buffer.subarray(0, height * stride),
      release() {
        spare = buffer
      },
    }
  }
}

async function* stream(
  job: Job,
  blocks: AsyncIterable<PixelBlock>,
  rows: number,
  signal?: AbortSignal,
): AsyncGenerator<PixelBlock> {
  const { w, h, format, channels, outHeight, map } = job
  const stride = w * channels
  const source = new Uint8Array(rows * stride + channels)
  const render = renderer(job, source, rows, undefined, signal)
  let received = 0,
    next = 0
  const outputBlock = outputBlocks(job)
  let output = outputBlock(0)
  for await (const input of orderedBlocks('Warp', blocks, w, h, format, stride)) {
    for (let row = 0; row < input.height; row++) {
      signal?.throwIfAborted()
      const start = row * input.stride
      source.set(input.data.subarray(start, start + stride), (received % rows) * stride)
      received++
      while (next < outHeight && (received === h || map.last(next) < received)) {
        await render(output.data, output.y, next, next + 1)
        next++
        if (next === output.y + output.height) {
          yield output
          if (next < outHeight) output = outputBlock(next)
        }
      }
    }
  }
}

async function* tiles(
  job: Job,
  blocks: AsyncIterable<PixelBlock>,
  runtime: ImageRuntime,
  maxMemoryBytes: number,
  signal?: AbortSignal,
): AsyncGenerator<PixelBlock> {
  const { w, h, format, channels, outHeight } = job
  const tileBytes = tileSize * tileSize * channels
  const across = Math.ceil(w / tileSize)
  const down = Math.ceil(h / tileSize)
  const expectedBytes = across * down * tileBytes
  let store: TemporaryStore
  signal?.throwIfAborted()
  try {
    store = await runtime.createTemporaryStore({
      expectedBytes,
      maxMemoryBytes,
      prefix: 'purejsimage-warp-',
    })
  } catch (error) {
    throw temporaryStorageError('Warp', 'setup', error)
  }
  let failed = false
  try {
    await spoolTiles('Warp', store, blocks, w, h, format, channels, false, signal)
    const slots = Math.min(cacheSide, across) * Math.min(cacheSide, down)
    const source = new Uint8Array(slots * tileBytes + channels)
    const render = renderer(job, source, 0, store, signal)
    const outputBlock = outputBlocks(job)
    for (let y = 0; y < outHeight; ) {
      const output = outputBlock(y)
      await render(output.data, y, y, y + output.height)
      yield output
      y += output.height
    }
  } catch (error) {
    failed = true
    throw error
  } finally {
    await store.close().catch((error: unknown) => {
      if (!failed) throw temporaryStorageError('Warp', 'cleanup', error)
    })
  }
}

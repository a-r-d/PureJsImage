import { luptonRgb, zScale } from '../../../src/scientific/astronomy/display.ts'
import { fitsTileDecoders } from '../../../src/scientific/astronomy/fits-tiles.ts'
import { type AstroFrame, astroPlane } from '../../../src/scientific/astronomy/frame.ts'
import {
  alignedSource,
  detectStars,
  estimateSkyBackground,
  registerStars,
  stackFrames,
} from '../../../src/scientific/astronomy/stack.ts'
import { ScientificReaderRegistry } from '../../../src/scientific/reader.ts'
import { createFitsReader } from '../../../src/scientific/readers/fits.ts'
import { createXisfReader } from '../../../src/scientific/readers/xisf.ts'
import { BlobSource } from '../../../src/source.ts'

const readers = new ScientificReaderRegistry([
  createFitsReader({
    maxInputBytes: 32 * 1024 * 1024,
    maxDecodedBytes: 64 * 1024 * 1024,
    tileDecoders: fitsTileDecoders,
  }),
  createXisfReader({ limits: { maxBlockBytes: 32 * 1024 * 1024 } }),
])

export interface StackRequest {
  readonly files: File[]
  readonly method: 'mean' | 'median' | 'sigma-clipped'
  readonly model: 'translation' | 'similarity' | 'affine' | 'none'
}

async function readFrame(file: File, count: number) {
  if (file.size > 32 * 1024 * 1024) throw new Error('Select files of at most 32 MiB each.')
  const doc = await readers.open({
    primary: { id: 'exposure', source: new BlobSource(file), name: file.name },
  })
  try {
    const first = doc.datasets[0]
    if (first?.descriptor.axes.length !== 2 || first.descriptor.components.length !== 1)
      throw new Error('Use a monochrome 2D image as the first dataset in each file.')
    const source = astroPlane(await doc.openDataset(first.id))
    const { width, height } = source
    if (
      width < 2 ||
      height < 2 ||
      width > 2048 ||
      height > 2048 ||
      width * height > 1048576 ||
      width * height * count > 6291456
    )
      throw new Error(
        'Use smaller cutouts with at most 1,048,576 pixels per image and 6,291,456 pixels total.',
      )
    return await source.read({ x: 0, y: 0, width, height })
  } finally {
    await doc.close?.()
  }
}

// The same real sky in every frame. Add reproducible, independent perturbations.
export function simulatedExposures(image: AstroFrame) {
  const { width, height } = image
  let seed = 51
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
  const offsets = [
    [0, 0],
    [-5, 3],
    [7, -4],
    [1, 6],
    [-3, -5],
    [4, 2],
    [-7, 0],
  ] as const
  return offsets.map(([dx, dy]) => {
    const data = new Float64Array(width * height).fill(NaN)
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const sx = x - dx,
          sy = y - dy
        if (sx < 0 || sx >= width || sy < 0 || sy >= height) continue
        const index = sy * width + sx
        if (image.mask?.[index] === 0) continue
        const noise = (random() + random() + random() - 1.5) * 0.18
        data[y * width + x] = (image.data[index] ?? NaN) + noise + (random() < 0.00045 ? 10 : 0)
      }
    return { width, height, data }
  })
}

async function load(files: File[]): Promise<AstroFrame[]> {
  if (!files.length) {
    const response = await fetch('/fixtures/astronomy/m51-f555w.fits')
    if (!response.ok) throw new Error('Could not load the M51 sample.')
    const file = new File([await response.blob()], 'm51-f555w.fits')
    return simulatedExposures(await readFrame(file, 7))
  }
  if (files.length < 2 || files.length > 12) throw new Error('Choose 2 to 12 files.')
  const frames: AstroFrame[] = []
  for (const file of files) {
    const next = await readFrame(file, files.length)
    const first = frames[0]
    if (first && (first.width !== next.width || first.height !== next.height))
      throw new Error('Use the same dimensions for every exposure.')
    frames.push(next)
  }
  return frames
}

function noise(frame: AstroFrame) {
  const { width, height } = frame
  const differences = new Float64Array((width - 1) * height).fill(NaN)
  let n = 0
  for (let y = 0; y < height; y++)
    for (let x = 1; x < width; x++) {
      const i = y * width + x
      if (frame.mask?.[i] === 0 || frame.mask?.[i - 1] === 0) continue
      const difference = (frame.data[i] ?? NaN) - (frame.data[i - 1] ?? NaN)
      if (Number.isFinite(difference)) differences[n++] = difference
    }
  return n
    ? estimateSkyBackground({ width: width - 1, height, data: differences }).noise / Math.SQRT2
    : null
}

export async function runStack(request: StackRequest, progress: (message: string) => void) {
  const { files, model, method } = request
  const inputs = await load(files)
  const reference = inputs[0]
  if (!reference) throw new Error('No exposures.')
  const { width, height } = reference
  const [low, high] = zScale(reference)
  const render = (frame: AstroFrame) =>
    luptonRgb(frame, frame, frame, { minimum: low, stretch: high > low ? (high - low) * 0.6 : 1 })
  const catalog = (frame: AstroFrame) =>
    detectStars(frame, { maxStars: 128 }).stars.filter(
      (star) => !star.touchesEdge && star.fwhm >= 1 && star.fwhm < 20,
    )
  const target = catalog(reference)
  const aligned = []
  const exposures = []
  let bytes = 0
  for (const [i, frame] of inputs.entries()) {
    progress(`Measuring sources in frame ${i + 1} of ${inputs.length}…`)
    bytes += frame.data.byteLength + (frame.mask?.byteLength ?? 0)
    const stars = i === 0 ? target : catalog(frame)
    let registration: ReturnType<typeof registerStars> | undefined
    if (i > 0 && model !== 'none') {
      try {
        registration = registerStars(stars, target, { model, tolerance: 1 })
      } catch {
        throw new Error(
          `Could not align frame ${i + 1}. Select overlapping star fields, or choose “Already aligned” only for a shared grid.`,
        )
      }
    }
    aligned.push(registration ? alignedSource(frame, registration.transform, reference) : frame)
    exposures.push({
      name: files[i]?.name ?? `M51 · simulated frame ${i + 1}`,
      stars,
      registration,
      noise: noise(frame),
      rgba: render(frame),
    })
  }
  progress('Combining measurements and counting rejected samples…')
  const stack = await stackFrames(
    aligned,
    method === 'sigma-clipped' ? { method, sigma: 2.3 } : { method },
  )
  for (const array of [stack.data, stack.mask, stack.coverage, stack.invalid, stack.rejected])
    bytes += array.byteLength
  const result = {
    width,
    height,
    exposures,
    rgba: render(stack),
    rejected: Uint8Array.from(stack.rejected),
    noise: noise(stack),
    bytes,
  }
  return { result, stack }
}

export type StackView = Awaited<ReturnType<typeof runStack>>['result']
export type StackReply =
  | { kind: 'progress' | 'error'; message: string }
  | { kind: 'result'; result: StackView }
  | { kind: 'file'; file: Uint8Array<ArrayBuffer> }

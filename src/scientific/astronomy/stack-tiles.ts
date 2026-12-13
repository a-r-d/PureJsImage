import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded } from '../../errors.ts'
import { defaultImageLimits, validateImageDimensions } from '../../limits.ts'
import { type AstroFrame, type AstroRegion, type AstroSource, asAstroSource } from './frame.ts'
import { middle, positiveInteger, positiveValue, validSample } from './stack-common.ts'

export type StackMethod =
  | 'sum'
  | 'mean'
  | 'weighted-mean'
  | 'median'
  | 'sigma-clipped'
  | 'winsorized'
export interface StackOptions extends AbortOptions {
  readonly method?: StackMethod
  /** Positive scalar per exposure. Only for weighted-mean. */
  readonly weights?: readonly number[]
  /** Symmetric clipping around the median in population standard deviations. Default 3. */
  readonly sigma?: number
  /** Maximum number of clipping passes, default 5. */
  readonly iterations?: number
  /** Winsorize floor(fraction * valid count) samples on each side. Default 0.1. */
  readonly fraction?: number
  /** Upper bound on tile side length, default 256. */
  readonly tileSize?: number
  /** Stack buffers and one input tile, excluding source internals. Default 32 MiB, capped at 1 GiB. */
  readonly maxWorkingBytes?: number
  /** Full output of stackFrames, default 1 GiB. */
  readonly maxOutputBytes?: number
}

export interface StackedFrame extends AstroFrame {
  readonly data: Float64Array
  readonly mask: Uint8Array
  /** Accepted samples, including any clamped by winsorization. */
  readonly coverage: Uint32Array
  /** Samples removed by sigma clipping. */
  readonly rejected: Uint32Array
  /** Masked and non-finite input samples. */
  readonly invalid: Uint32Array
}

const outputBytes = 21
const allocate = (width: number, height: number): StackedFrame => {
  const n = width * height
  return {
    width,
    height,
    data: new Float64Array(n),
    mask: new Uint8Array(n),
    coverage: new Uint32Array(n),
    rejected: new Uint32Array(n),
    invalid: new Uint32Array(n),
  }
}

const planStack = (inputs: readonly (AstroFrame | AstroSource)[], options: StackOptions) => {
  throwIfAborted(options.signal)
  const first = inputs[0]
  if (!first) throw invalidInput('Stacking requires at least one frame')
  if (inputs.length > 100_000) throw limitExceeded('At most 100000 exposures per stack')
  const { width, height } = first
  const method = options.method ?? 'mean'
  if (!['sum', 'mean', 'weighted-mean', 'median', 'sigma-clipped', 'winsorized'].includes(method))
    throw invalidInput('Unknown stacking method')
  if (
    method === 'weighted-mean'
      ? options.weights?.length !== inputs.length
      : options.weights !== undefined
  )
    throw invalidInput('Supply one weight per frame only for weighted-mean stacking')
  const weights = options.weights
    ? Array.from(options.weights, (w) => positiveValue(w, 'Weight'))
    : undefined
  const sigma = positiveValue(options.sigma ?? 3, 'Clipping sigma')
  const iterations = positiveInteger(options.iterations ?? 5, 'Clipping iterations', 100)
  const fraction = options.fraction ?? 0.1
  if (!Number.isFinite(fraction) || fraction < 0 || fraction >= 0.5)
    throw invalidInput('Winsorized fraction must be in [0,0.5)')
  if (
    method !== 'sigma-clipped' &&
    (options.sigma !== undefined || options.iterations !== undefined)
  )
    throw invalidInput('Only sigma-clipped stacking uses sigma or iterations')
  if (method !== 'winsorized' && options.fraction !== undefined)
    throw invalidInput('Only winsorized stacking uses fraction')
  const ordered = method === 'median' || method === 'sigma-clipped' || method === 'winsorized'
  const budget = Math.min(
    defaultImageLimits.maxDecodedBytes,
    positiveInteger(options.maxWorkingBytes ?? 32 * 1024 * 1024, 'Stack working bytes'),
  )
  const scratchBytes = ordered ? 8 * inputs.length : 0
  const perPixel = outputBytes + 9 + (ordered ? scratchBytes : weights ? 16 : 8)
  const side = Math.min(
    positiveInteger(options.tileSize ?? 256, 'Tile size'),
    Math.floor(Math.sqrt((budget - scratchBytes) / perPixel)),
    4096,
  )
  if (!Number.isFinite(side) || side < 1)
    throw limitExceeded('Stack working budget cannot hold one pixel')
  const sources: AstroSource[] = []
  for (const input of inputs) {
    if (!input) throw invalidInput('Missing exposure')
    const source = asAstroSource(input)
    if (source.width !== width || source.height !== height)
      throw invalidInput('Stack inputs must have the same dimensions')
    sources.push(source)
  }
  return {
    sources,
    width,
    height,
    method,
    weights,
    ordered,
    side,
    sigma,
    iterations,
    fraction,
    signal: options.signal,
  }
}
type StackPlan = ReturnType<typeof planStack>

// Neumaier compensation keeps a faint residual when opposite large values cancel.
const accumulate = (
  sums: Float64Array,
  corrections: Float64Array,
  i: number,
  value: number,
): void => {
  const a = sums[i] ?? 0
  const sum = a + value
  const adjustment = Math.abs(a) >= Math.abs(value) ? a - sum + value : value - sum + a
  corrections[i] = (corrections[i] ?? 0) + adjustment
  sums[i] = sum
}

const reduceOrdered = (
  plan: StackPlan,
  values: Float64Array,
  scratch: Float64Array,
  i: number,
  output: StackedFrame,
): number => {
  const stride = plan.sources.length
  const n = output.coverage[i] ?? 0
  const start = i * stride
  for (let k = 0; k < n; k++) scratch[k] = values[start + k] ?? Number.NaN
  // NaNs sort after finite numbers. One reusable row avoids allocating a view per pixel.
  scratch.fill(Number.NaN, n)
  scratch.sort()
  if (plan.method === 'median') return middle(scratch, n)
  let count = n
  if (plan.method === 'sigma-clipped') {
    for (let step = 0; step < plan.iterations && count > 1; step++) {
      const center = middle(scratch, count)
      let mean = 0,
        m2 = 0
      for (let k = 0; k < count; k++) {
        const v = scratch[k] ?? 0
        const change = v - mean
        mean += change / (k + 1)
        m2 += change * (v - mean)
      }
      const cutoff = plan.sigma * Math.sqrt(m2 / count)
      if (!Number.isFinite(cutoff)) throw invalidInput('Stack variance exceeds numeric range')
      let kept = 0
      for (let k = 0; k < count; k++) {
        const v = scratch[k] ?? 0
        if (Math.abs(v - center) <= cutoff) scratch[kept++] = v
      }
      if (kept === count) break
      count = kept
    }
    output.coverage[i] = count
    output.rejected[i] = n - count
    if (count === 0) return Number.NaN
  }
  const trim = plan.method === 'winsorized' ? Math.floor(n * plan.fraction) : 0
  let sum = 0,
    correction = 0
  for (let k = 0; k < count; k++) {
    const v = scratch[Math.min(count - 1 - trim, Math.max(trim, k))] ?? 0
    const next = sum + v
    correction += Math.abs(sum) >= Math.abs(v) ? sum - next + v : v - next + sum
    sum = next
  }
  return (sum + correction) / count
}

const combineTile = async (plan: StackPlan, region: AstroRegion): Promise<StackedFrame> => {
  const output = allocate(region.width, region.height)
  const n = output.data.length
  const depth = plan.sources.length
  const buffer = new Float64Array(plan.ordered ? n * depth : n)
  const totals = plan.weights ? new Float64Array(n) : undefined
  const scratch = new Float64Array(plan.ordered ? depth : 0)
  for (const [index, source] of plan.sources.entries()) {
    const frame = await source.read(region, plan.signal)
    const weight = plan.weights?.[index] ?? 1
    for (let i = 0; i < n; i++) {
      if (!validSample(frame, i)) {
        output.invalid[i] = (output.invalid[i] ?? 0) + 1
        continue
      }
      const value = frame.data[i] ?? 0
      const count = output.coverage[i] ?? 0
      if (plan.ordered) buffer[i * depth + count] = value
      else {
        accumulate(output.data, buffer, i, value * weight)
        if (totals) totals[i] = (totals[i] ?? 0) + weight
      }
      output.coverage[i] = count + 1
    }
  }
  for (let i = 0; i < n; i++) {
    const count = output.coverage[i] ?? 0
    const denominator = plan.method === 'sum' ? 1 : (totals?.[i] ?? count)
    const value = !count
      ? Number.NaN
      : plan.ordered
        ? reduceOrdered(plan, buffer, scratch, i, output)
        : ((output.data[i] ?? 0) + (buffer[i] ?? 0)) / denominator
    if ((output.coverage[i] ?? 0) > 0 && (!Number.isFinite(value) || !Number.isFinite(denominator)))
      throw invalidInput('Stack result exceeds numeric range')
    output.data[i] = value
    output.mask[i] = Number.isFinite(value) ? 1 : 0
  }
  return output
}

/** Yield independently owned tiles in row-major order. Only one input is read at a time. */
export async function* stackTiles(
  inputs: readonly (AstroFrame | AstroSource)[],
  options: StackOptions = {},
): AsyncGenerator<StackedFrame & AstroRegion> {
  const plan = planStack(inputs, options)
  for (let y = 0; y < plan.height; y += plan.side) {
    for (let x = 0; x < plan.width; x += plan.side) {
      const width = Math.min(plan.side, plan.width - x),
        height = Math.min(plan.side, plan.height - y)
      yield { x, y, ...(await combineTile(plan, { x, y, width, height })) }
    }
  }
}

/** Materialize the combined frame and count maps. Use stackTiles for larger outputs. */
export const stackFrames = async (
  inputs: readonly (AstroFrame | AstroSource)[],
  options: StackOptions = {},
): Promise<StackedFrame> => {
  const { width, height } = inputs[0] ?? { width: 0, height: 0 }
  const maxDecodedBytes = positiveInteger(
    options.maxOutputBytes ?? defaultImageLimits.maxDecodedBytes,
    'Stack output bytes',
  )
  validateImageDimensions(width, height, 1, { ...defaultImageLimits, maxDecodedBytes }, outputBytes)
  let output: StackedFrame | undefined
  const fields = ['data', 'mask', 'coverage', 'rejected', 'invalid'] as const
  for await (const tile of stackTiles(inputs, options)) {
    if (tile.width === width && tile.height === height) return tile
    output ??= allocate(width, height)
    for (let y = 0; y < tile.height; y++) {
      const dest = (tile.y + y) * width + tile.x
      const start = y * tile.width
      for (const field of fields)
        output[field].set(tile[field].subarray(start, start + tile.width), dest)
    }
  }
  if (!output) throw invalidInput('Stacking requires at least one frame')
  return output
}

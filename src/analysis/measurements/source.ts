import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, truncatedInput } from '../../errors.ts'
import type { EvidenceContext, EvidenceSession } from '../../evidence.ts'
import { positiveInteger, recordValue } from '../../scientific/dataset.ts'
import type { ScientificDatasetResourceIdentity } from '../../scientific/reader.ts'
import { type ImageSource, readLength } from '../../source.ts'
import { hashImageSource } from '../../source-identity.ts'
import { maxChannels, maxPixels, maxSubsetBytes, measurementKeys } from './request.ts'

export interface MeasurementLimits {
  /** Across all resources in a single metadata pass. */
  readonly maxMetadataBytes?: number
  readonly maxMetadataReads?: number
  /** Per complete SHA-256 pass, summed over the input resources. */
  readonly maxIdentityBytes?: number
  /** Cumulative ImageSource requests during one numeric execution. */
  readonly maxExecutionBytes?: number
  readonly maxExecutionReads?: number
  /** Numeric kernel budget. Result arrays and reader internals are separate. */
  readonly maxWorkingBytes?: number
}

export interface MeasurementReads {
  readonly reads: number
  readonly bytes: number
  readonly largestRead: number
}

const mib = 1024 * 1024
export const identityChunkBytes = mib
const defaults: Required<MeasurementLimits> = {
  maxMetadataBytes: 16 * mib,
  maxMetadataReads: 8192,
  maxIdentityBytes: 512 * mib,
  maxExecutionBytes: 128 * mib,
  maxExecutionReads: 65536,
  maxWorkingBytes: 16 * mib,
}
const ceilings: Required<MeasurementLimits> = {
  maxMetadataBytes: 128 * mib,
  maxMetadataReads: 65536,
  maxIdentityBytes: 4096 * mib,
  maxExecutionBytes: 1024 * mib,
  maxExecutionReads: 1048576,
  maxWorkingBytes: 128 * mib,
}

const optionNames = Object.keys(defaults)
const planNames = [...optionNames, 'maxPixels', 'maxSelectedChannels', 'maxSubsetBytes']

function readLimits(
  input: Readonly<Record<string, unknown>>,
  form: 'options' | 'plan',
): Required<MeasurementLimits> {
  measurementKeys(input, form === 'plan' ? planNames : optionNames, 'measurement limits')
  if (
    form === 'plan' &&
    (Object.keys(input).length !== planNames.length ||
      input.maxPixels !== maxPixels ||
      input.maxSelectedChannels !== maxChannels ||
      input.maxSubsetBytes !== maxSubsetBytes)
  )
    throw invalidInput('Measurement limits differ from the profile')
  function read(key: keyof MeasurementLimits) {
    const value = input[key]
    if (value === undefined && form === 'options') return defaults[key]
    const n = positiveInteger(value, key)
    if (n > ceilings[key]) throw limitExceeded(`${key} exceeds ${ceilings[key]}`)
    return n
  }
  return Object.freeze({
    maxMetadataBytes: read('maxMetadataBytes'),
    maxMetadataReads: read('maxMetadataReads'),
    maxIdentityBytes: read('maxIdentityBytes'),
    maxExecutionBytes: read('maxExecutionBytes'),
    maxExecutionReads: read('maxExecutionReads'),
    maxWorkingBytes: read('maxWorkingBytes'),
  })
}

export function resolveMeasurementLimits(value: unknown): Required<MeasurementLimits> {
  const input = recordValue(value === undefined ? {} : value, 'Measurement limits')
  // Reopening with job.limits must check the three fixed ceilings as well.
  return readLimits(input, Object.hasOwn(input, 'maxPixels') ? 'plan' : 'options')
}

export function savedLimits(job: unknown) {
  const saved = recordValue(recordValue(job, 'Measurement job').limits, 'Measurement job limits')
  return readLimits(saved, 'plan')
}

export interface MeasurementResource {
  readonly id: string
  readonly source: ImageSource
}

export function resourceBytes(resources: readonly MeasurementResource[]) {
  let total = 0
  for (const { source } of resources) {
    if (!Number.isSafeInteger(source.size) || source.size < 1 || typeof source.read !== 'function')
      throw invalidInput('Measurement requires a nonempty ImageSource')
    total += source.size
  }
  if (!Number.isSafeInteger(total))
    throw limitExceeded('Combined source size exceeds safe integers')
  return total
}

/** Count requested bytes at the ImageSource boundary, before adapter buffering. */
export class ReadMeter {
  #evidence: EvidenceContext | undefined
  #reads = 0
  #bytes = 0
  #largest = 0
  #failure: { readonly error: unknown } | undefined
  #phase: 'metadata' | 'execution' = 'metadata'
  readonly #limits: Required<MeasurementLimits>

  constructor(limits: Required<MeasurementLimits>) {
    this.#limits = limits
  }

  snapshot(): MeasurementReads {
    // Some readers preserve independent datasets on unsupported or oversized
    // members. A failure at our source boundary must still fail the job.
    if (this.#failure) throw this.#failure.error
    return Object.freeze({ reads: this.#reads, bytes: this.#bytes, largestRead: this.#largest })
  }

  beginExecution(evidence?: EvidenceContext) {
    // A preview session can issue a new request after a cancelled read. An
    // earlier metadata failure must still prevent any execution.
    if (this.#phase === 'execution') this.#failure = undefined
    this.#evidence = evidence
    this.#phase = 'execution'
    this.#reads = 0
    this.#bytes = 0
    this.#largest = 0
  }

  finishExecution(evidence: EvidenceSession) {
    const { managedMemory, session, logicalReads } = evidence.finalize()
    this.#evidence = undefined
    const execution = this.snapshot()
    if (logicalReads.count !== execution.reads || logicalReads.returnedBytes !== execution.bytes)
      throw invalidInput('Measurement evidence does not match the source reads')
    const kernel = Object.freeze({
      peakManagedBytes: managedMemory.peakLiveBytes,
      liveLeases: managedMemory.stillLiveLeases,
      droppedAllocations: session.droppedAllocations,
    })
    return { execution, kernel }
  }

  measure(source: ImageSource): ImageSource {
    const size = source.size
    // Deliberately omit external file and URL identity hooks. The project uses
    // only identities computed from full resource bytes at execution time.
    const read: ImageSource['read'] = async (offset, length, options) => {
      throwIfAborted(options?.signal)
      if (source.size !== size) throw invalidInput('Measurement source size changed')
      const bytes = readLength(size, offset, length)
      const metadata = this.#phase === 'metadata'
      const maxReads = metadata ? this.#limits.maxMetadataReads : this.#limits.maxExecutionReads
      const maxBytes = metadata ? this.#limits.maxMetadataBytes : this.#limits.maxExecutionBytes
      let data: Uint8Array
      try {
        if (this.#reads >= maxReads)
          throw limitExceeded(`Measurement ${this.#phase} read count exceeds ${maxReads}`)
        if (bytes > maxBytes - this.#bytes)
          throw limitExceeded(`Measurement ${this.#phase} reads exceed ${maxBytes} bytes`)
        this.#reads++
        this.#bytes += bytes
        this.#largest = Math.max(this.#largest, bytes)
        data = await source.read(offset, length, options)
      } catch (error) {
        this.#failure = { error }
        throw error
      }
      throwIfAborted(options?.signal)
      this.#evidence?.logicalRead({
        offset,
        requestedBytes: length,
        returnedBytes: data.byteLength,
        outcome: 'complete',
      })
      if (data.byteLength !== bytes)
        throw truncatedInput('Measurement source returned a short read')
      return data
    }
    return Object.freeze({ size, read })
  }
}

export async function identifyResources(
  resources: readonly MeasurementResource[],
  limits: Required<MeasurementLimits>,
  options: AbortOptions,
) {
  const bytes = resourceBytes(resources)
  if (bytes > limits.maxIdentityBytes)
    throw limitExceeded(`Source identity exceeds ${limits.maxIdentityBytes} bytes`)
  const identities: ScientificDatasetResourceIdentity[] = []
  let reads = 0
  let largestRead = 0
  let observed = 0
  for (const { id, source } of resources) {
    throwIfAborted(options.signal)
    let previous = 0
    const identity = await hashImageSource(source, {
      ...options,
      chunkBytes: identityChunkBytes,
      maxBytes: limits.maxIdentityBytes - observed,
      onProgress({ bytesRead }) {
        const amount = bytesRead - previous
        if (amount > 0) reads++
        largestRead = Math.max(largestRead, amount)
        previous = bytesRead
        observed += amount
      },
    })
    identities.push(Object.freeze({ id, identity }))
  }
  return Object.freeze({
    identities: Object.freeze(identities),
    observed: Object.freeze({ reads, bytes: observed, largestRead }),
  })
}

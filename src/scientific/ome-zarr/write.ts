import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { MemorySource } from '../../source.ts'
import { onlyKeys, recordValue, type ScientificDataset } from '../dataset.ts'
import { getScientificDatasetIdentity } from '../reader.ts'
import { encode, readStackChunk, receiptKey, stackChunks, stackMetadata } from './layout.ts'
import { type OmeZarrStackPlan, prepareStack } from './plan.ts'
import type {
  OmeZarrSink,
  OmeZarrWriteOptions,
  OmeZarrWriteResult,
  OmeZarrWriteSession,
} from './sink.ts'
import {
  checkDigest,
  checkNames,
  checkPrefix,
  digest,
  digestBytes,
  resumeChunks,
  verifyObject,
} from './verify.ts'

async function storeObject(
  store: OmeZarrWriteSession,
  key: string,
  expected: Uint8Array,
  resume: boolean,
  abort: AbortOptions,
) {
  throwIfAborted(abort.signal)
  const existing = resume ? await store.resolve(key, abort.signal) : undefined
  if (existing) {
    await checkPrefix(existing.source, expected, key, abort)
    if (existing.source.size === expected.length) return 'reused'
  }
  await store.put(key, expected, existing?.source.size, abort.signal)
  throwIfAborted(abort.signal)
  return existing ? 'repaired' : 'created'
}

async function verifyData(
  store: OmeZarrWriteSession,
  plan: OmeZarrStackPlan,
  table: Uint8Array,
  abort: AbortOptions,
) {
  for (const { index, key } of stackChunks(plan)) {
    throwIfAborted(abort.signal)
    const file = await store.resolve(key, abort.signal)
    if (!file || file.source.size !== plan.chunkBytes)
      throw invalidInput(`Missing or truncated OME-Zarr chunk ${key}`)
    await checkDigest(file.source, table, index, key, abort)
  }
}

/**
 * Stream one regular CZYX stack. The selected scientific dataset, including
 * its calibration, is the source. Hashing logical samples also covers inputs
 * where each plane lives in a different object. A path or a .zgroup hash alone
 * cannot identify such a stack.
 */
export async function writeOmeZarrStack(
  dataset: ScientificDataset,
  sink: OmeZarrSink,
  options: Readonly<OmeZarrWriteOptions> = {},
): Promise<OmeZarrWriteResult> {
  onlyKeys(
    recordValue(options, 'OME-Zarr writer'),
    ['conversion', 'mode', 'signal', 'onProgress'],
    'OME-Zarr writer',
  )
  const { conversion, mode = 'create', signal, onProgress } = options
  const abort: AbortOptions = signal ? { signal } : {}
  throwIfAborted(signal)
  if (mode !== 'create' && mode !== 'checkpoint' && mode !== 'resume')
    throw invalidInput('Unknown OME-Zarr write mode')
  const preflight = prepareStack(dataset.descriptor, conversion)
  if (preflight.status === 'refused') {
    const issues = preflight.fields.filter((f) => f.disposition === 'unsupported')
    throw unsupportedOperation(issues.map((f) => `${f.field} ${f.reason}`).join(' '))
  }
  const { plan, fields, descriptor } = preflight
  const source = { descriptor, readPlane: dataset.readPlane.bind(dataset) }
  const identity = getScientificDatasetIdentity(dataset)
  const selection = identity ? { reader: identity.reader, datasetId: identity.datasetId } : null
  const metadata = stackMetadata(plan)
  const objects = Object.entries(metadata).map(([key, value]) => ({ key, bytes: encode(value) }))
  const group = encode({ zarr_format: 2 })
  const resume = mode === 'resume'
  const store = await sink.begin(resume ? 'resume' : 'create', signal)
  let discard = !resume
  try {
    throwIfAborted(signal)
    await checkNames(store, plan, resume ? 'resume' : 'create', signal)
    const table = new Uint8Array(plan.digestTableBytes)
    const buffer = new Uint8Array(plan.chunkBytes)
    const memory = new MemorySource(buffer)
    const total = plan.chunkCount
    for (const chunk of stackChunks(plan)) {
      throwIfAborted(signal)
      await readStackChunk(source, plan, chunk, buffer, signal)
      digestBytes(
        await digest(buffer, abort),
        table.subarray(32 * chunk.index, 32 * chunk.index + 32),
      )
      await onProgress?.({ phase: 'identify', completed: chunk.index + 1, total, key: chunk.key })
    }
    throwIfAborted(signal)
    const chunkTableSha256 = await digest(table, abort)
    const receipt = encode({
      schemaVersion: 1,
      writer: 'purejsimage/czyx-v1',
      source: { selection, chunkTableSha256, order: 'czyx-padded-sha256' },
      plan,
      fields,
      metadataSha256: await digest(encode(metadata), abort),
    })
    // Keep the expected metadata independent of the sink's borrowed bytes.
    // Chunk contents are already checked against the private digest table.
    if (!resume) await store.put(receiptKey, receipt.slice(), undefined, signal)
    await verifyObject(store, receiptKey, receipt, abort)
    if (mode === 'checkpoint') discard = false
    const prior = resume ? await resumeChunks(store, plan, table, abort) : undefined
    let writtenChunks = 0
    let repairedChunks = 0
    let reusedChunks = 0
    for (const chunk of stackChunks(plan)) {
      throwIfAborted(signal)
      const { index, key } = chunk
      if (prior?.[index] === 1) reusedChunks++
      else {
        await readStackChunk(source, plan, chunk, buffer, signal)
        await checkDigest(memory, table, index, `source ${key}`, abort)
        const action = await storeObject(store, key, buffer, prior?.[index] === 2, abort)
        if (action === 'reused') throw invalidInput('OME-Zarr destination changed during resume')
        if (action === 'repaired') repairedChunks++
        writtenChunks++
      }
      await onProgress?.({ phase: 'write', completed: index + 1, total, key })
    }
    let outputBytes = plan.paddedBytes + receipt.length + group.length
    for (const { key, bytes } of objects) {
      await storeObject(store, key, bytes.slice(), resume, abort)
      outputBytes += bytes.length
    }
    // No user progress callbacks between readback and the commit point.
    await checkNames(store, plan, 'complete', signal)
    await verifyObject(store, receiptKey, receipt, abort)
    for (const { key, bytes } of objects) await verifyObject(store, key, bytes, abort)
    await verifyData(store, plan, table, abort)
    throwIfAborted(signal)
    await store.publish(group, signal)
    return {
      plan,
      chunkTableSha256,
      writtenChunks,
      repairedChunks,
      reusedChunks,
      verifiedChunks: total,
      sourceChunkReads: total + writtenChunks,
      outputBytes,
    }
  } catch (error) {
    try {
      await store.abort(discard)
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], 'OME-Zarr write and cleanup failed')
    }
    throw error
  }
}

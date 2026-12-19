import {
  memoryZarrSink,
  openMemoryStack,
} from '../../../../examples/verified-measurements/memory-zarr.ts'
import { createScientificFileContext } from '../../../../src/scientific/browser.ts'
import type { ScientificDataset } from '../../../../src/scientific/dataset.ts'
import {
  type OmeZarrSink,
  type OmeZarrStackPlan,
  preflightOmeZarrStack,
  writeOmeZarrStack,
} from '../../../../src/scientific/ome-zarr/index.ts'
import { lifReader } from '../../../../src/scientific/readers/lif.ts'
import { readRasterSample, validateRasterBlock } from '../../../../src/scientific/samples.ts'
import { isDedicatedWorkerMessage } from '../worker-message.ts'
import { storeZip } from './archive.ts'
import { folderDestination, isStackChunk } from './conversion-folder.ts'
import {
  chunkLimit,
  folderPayloadLimit,
  memoryPayloadLimit,
  type StackPhase,
  type StackPreview,
  type StackReply,
  type StackRequest,
  type StackSelection,
} from './conversion-model.ts'
import { stackCommand } from './worker-commands.ts'

function send(reply: StackReply) {
  const transfer = reply.status === 'finished' && reply.archive ? [reply.archive.buffer] : []
  globalThis.postMessage(reply, { transfer })
}

async function openSource(file: File, signal: AbortSignal) {
  const { primary } = createScientificFileContext(file, { id: 'primary', signal })
  const cost = { reads: 0, bytes: 0 }
  const doc = await lifReader.open({
    primary: {
      ...primary,
      source: {
        size: primary.source.size,
        async read(offset, length, options) {
          const bytes = await primary.source.read(offset, length, options)
          cost.reads++
          cost.bytes += bytes.length
          return bytes
        },
      },
    },
    signal,
  })
  if (!doc.datasets.length || doc.datasets.length > 1024) {
    await doc.close?.()
    throw new Error('Choose a Leica LIF with 1 to 1,024 datasets.')
  }
  return { doc, cost }
}

type Source = Awaited<ReturnType<typeof openSource>>
type Destination = ReturnType<typeof memoryZarrSink> | ReturnType<typeof folderDestination>
interface Checkpoint {
  readonly target: Destination
  readonly selection: StackSelection
  stored: number
  identified: boolean
}

let source: Source | undefined
let checkpoint: Checkpoint | undefined
let active: AbortController | undefined

async function readPreview(
  dataset: ScientificDataset,
  channelAxis: string,
  channel: number,
  depth: number,
  signal: AbortSignal,
): Promise<StackPreview> {
  const axis = (id: string) => dataset.descriptor.axes.find((axis) => axis.id === id)
  const width = Math.min(240, axis('x')?.length ?? 0)
  const height = Math.min(160, axis('y')?.length ?? 0)
  const values = new Float64Array(width * height)
  let count = 0
  for await (const block of dataset.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: [
      { axisId: channelAxis, index: channel },
      { axisId: 'z', index: depth },
    ],
    x: 0,
    y: 0,
    width,
    height,
    signal,
  })) {
    try {
      const { bytesPerSample } = validateRasterBlock(block)
      const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
      for (let y = 0; y < block.height; y++) {
        let index = (block.y + y) * width + block.x
        for (let x = 0; x < block.width; x++) {
          values[index++] = readRasterSample(
            block.data,
            view,
            y * block.stride + x * bytesPerSample,
            block.format.sampleType,
          )
        }
      }
      count += block.width * block.height
    } finally {
      block.release?.()
    }
  }
  if (count !== width * height || !count) throw new Error('Incomplete XY preview.')
  return { width, height, values }
}

async function inspect(input: Source, selection: StackSelection, signal: AbortSignal) {
  const { doc, cost } = input
  const { dataset, channel, depth, conversion } = selection
  const data = await doc.openDataset(dataset, { signal })
  const descriptor = data.descriptor
  const preflight = preflightOmeZarrStack(descriptor, conversion)
  // In strict mode, also show the proposed costs without authorizing the write.
  const proposal =
    preflight.status === 'refused' && conversion.fidelity !== 'report'
      ? preflightOmeZarrStack(descriptor, { ...conversion, fidelity: 'report' })
      : preflight
  const plan = proposal.status === 'ready' ? proposal.plan : undefined
  const preview = plan
    ? await readPreview(data, plan.channelAxis, channel, depth, signal)
    : undefined
  signal.throwIfAborted()
  const axes = descriptor.axes.map((axis) => `${axis.id.toUpperCase()} ${axis.length}`)
  send({
    status: 'inspected',
    view: {
      dataset,
      datasets: doc.datasets.map(({ id, name }) => ({ id, name: name ?? id })),
      shape: `${axes.join(' · ')} · ${descriptor.sampleType}`,
      fields: preflight.fields,
      report: conversion.fidelity === 'report',
      allowed: preflight.status === 'ready',
      ...(plan && preview ? { plan, preview } : {}),
      channel,
      depth,
      reads: cost.reads,
      bytes: cost.bytes,
    },
  })
}

async function compare(
  input: ScientificDataset,
  output: ScientificDataset,
  plan: OmeZarrStackPlan,
  selection: StackSelection,
  signal: AbortSignal,
) {
  const [channels, planes, height, width] = plan.shape
  const { axes, sampleType } = output.descriptor
  if (axes.length !== 4 || sampleType !== plan.sampleType)
    throw new Error('Reopened dimensions or sample type differ.')
  for (const [i, id] of ['c', 'z', 'y', 'x'].entries()) {
    const axis = axes[i]
    const grid = axis?.coordinates
    if (
      axis?.id !== id ||
      axis.length !== plan.shape[i] ||
      grid?.type !== 'linear' ||
      grid.origin !== plan.translation[i] ||
      grid.step !== plan.scale[i] ||
      (i !== 0 && axis.unit !== plan.spaceUnits[i - 1])
    )
      throw new Error(`Reopened ${id} axis or physical positions differ.`)
  }
  for (const [index, channel] of plan.channels.entries())
    if (axes[0]?.entries?.[index]?.name !== channel.label)
      throw new Error(`Reopened channel ${index} has a different label.`)
  const all = channels * planes <= 32 && height <= 32 && width <= 32
  let matches = 0
  for (let i = 0; i < (all ? channels * planes : 1); i++) {
    const c = all ? Math.floor(i / planes) : selection.channel
    const z = all ? i % planes : selection.depth
    const outputZ = plan.reverseZ ? planes - 1 - z : z
    const a = await readPreview(input, plan.channelAxis, c, z, signal)
    const b = await readPreview(output, 'c', c, outputZ, signal)
    if (a.width !== b.width || a.height !== b.height)
      throw new Error('Reopened preview dimensions differ.')
    for (let index = 0; index < a.values.length; index++) {
      if (!Object.is(a.values[index], b.values[index]))
        throw new Error(`Reopened samples differ at channel ${c}, source plane ${z}.`)
      matches++
    }
  }
  return matches
}

async function convert(
  input: Source,
  run: Checkpoint,
  resume: boolean,
  pause: boolean,
  controller: AbortController,
) {
  const { signal } = controller
  const { selection, target } = run
  const dataset = await input.doc.openDataset(selection.dataset, { signal })
  const check = preflightOmeZarrStack(dataset.descriptor, selection.conversion)
  if (check.status !== 'ready') throw new Error('Preflight declined this selection.')
  const { plan } = check
  const memory = 'objects' in target
  if (
    plan.chunkCount > chunkLimit ||
    plan.paddedBytes > (memory ? memoryPayloadLimit : folderPayloadLimit)
  )
    throw new Error('The proposed output exceeds the lab limit. Use a smaller series or Node.js.')

  const total = plan.chunkCount
  const progress = (phase: StackPhase, completed: number) => {
    if (completed === total || completed % Math.ceil(total / 100) === 0)
      send({ status: 'progress', phase, completed, total })
  }
  const started = performance.now()
  const before = { ...input.cost }
  let identifyBytes = 0
  let verifying = false
  let checked = 0
  const observed: OmeZarrSink = {
    async begin(mode, signal) {
      const session = await target.sink.begin(mode, signal)
      return {
        ...session,
        async resolve(key, signal) {
          // The writer asks for another chunk only after the preceding digest matched.
          if (verifying && isStackChunk(key)) progress('verify', checked++)
          return session.resolve(key, signal)
        },
        async abort(discard) {
          await session.abort(discard)
          // Only the writer knows when the source receipt has been verified.
          run.identified = !discard
        },
      }
    },
  }
  const result = await writeOmeZarrStack(dataset, observed, {
    conversion: selection.conversion,
    mode: resume ? 'resume' : 'checkpoint',
    signal,
    onProgress({ phase, completed }) {
      progress(phase, completed)
      if (phase === 'identify' && completed === total)
        identifyBytes = input.cost.bytes - before.bytes
      if (phase === 'write') {
        run.stored = Math.max(run.stored, completed)
        if (pause && completed === 1) controller.abort()
        if (completed === total) verifying = true
      }
    },
  })
  checkpoint = undefined
  progress('verify', result.verifiedChunks)
  const sourceBytes = input.cost.bytes - before.bytes
  const sourceReads = input.cost.reads - before.reads
  const doc = memory ? await openMemoryStack(target.objects) : await target.finish(signal)
  try {
    const image = await doc.openDataset('image', { signal })
    const matches = await compare(dataset, image, plan, selection, signal)
    signal.throwIfAborted()
    send({
      status: 'finished',
      bytes: result.outputBytes,
      written: result.writtenChunks,
      reused: result.reusedChunks,
      verified: result.verifiedChunks,
      sourceTiles: result.sourceChunkReads,
      sourceBytes,
      sourceReads,
      identifyBytes,
      comparisonBytes: input.cost.bytes - before.bytes - sourceBytes,
      totalBytesRead: input.cost.bytes,
      matches,
      elapsed: performance.now() - started,
      ...(memory ? { archive: storeZip(target.objects) } : {}),
    })
  } finally {
    await doc.close?.()
  }
}

async function processRequest(request: StackRequest, controller: AbortController) {
  const { signal } = controller
  if (request.action === 'open') {
    if (checkpoint) throw new Error('Resume or discard the current checkpoint first.')
    await source?.doc.close?.()
    source = undefined
    source = await openSource(request.file, signal)
    const series = source.doc.datasets.find((item) => item.id === 'Scan') ?? source.doc.datasets[0]
    if (!series) throw new Error('No series found in this file.')
    return inspect(
      source,
      { dataset: series.id, channel: 0, depth: 0, conversion: { fidelity: 'strict' } },
      signal,
    )
  }
  if (!source) throw new Error('Open the example or a local Leica file.')
  if (request.action === 'inspect') return inspect(source, request.selection, signal)
  if (request.action === 'start') {
    if (checkpoint) throw new Error('The destination already has a checkpoint.')
    checkpoint = {
      selection: request.selection,
      target: request.folder ? folderDestination(request.folder) : memoryZarrSink(),
      stored: 0,
      identified: false,
    }
    await convert(source, checkpoint, false, request.pause, controller)
  } else if (request.action === 'resume') {
    if (!checkpoint) throw new Error('No complete checkpoint is available.')
    const candidate = request.file ? await openSource(request.file, signal) : source
    try {
      await convert(candidate, checkpoint, true, false, controller)
    } finally {
      if (candidate !== source) await candidate.doc.close?.()
    }
  }
}

globalThis.addEventListener('message', async (event: MessageEvent<unknown>) => {
  if (!isDedicatedWorkerMessage(event)) return
  let request: StackRequest
  try {
    request = stackCommand(event.data)
  } catch (error) {
    send({
      status: 'stopped',
      message: error instanceof Error ? error.message : 'Invalid conversion command.',
      checkpoint: Boolean(checkpoint),
    })
    return
  }
  if (request.action === 'cancel') {
    active?.abort()
    return
  }
  if (active) return
  if (request.action === 'discard') {
    checkpoint = undefined
    return
  }
  const controller = new AbortController()
  active = controller
  try {
    await processRequest(request, controller)
  } catch (error) {
    if (!checkpoint?.identified) checkpoint = undefined
    const message = controller.signal.aborted
      ? checkpoint
        ? `Paused after ${checkpoint.stored} ${checkpoint.stored === 1 ? 'chunk' : 'chunks'}. Resume to recheck the source.`
        : 'Cancelled. No resumable checkpoint is available.'
      : error instanceof Error
        ? error.message
        : 'Cannot convert this file.'
    send({ status: 'stopped', message, checkpoint: Boolean(checkpoint) })
  } finally {
    active = undefined
  }
})

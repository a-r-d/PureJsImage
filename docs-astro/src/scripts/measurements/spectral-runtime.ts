import eds from '../../../../examples/verified-measurements/eds.json' with { type: 'json' }
import tiny from '../../../../examples/verified-measurements/raman.json' with { type: 'json' }
import wood from '../../../../examples/verified-measurements/wood.json' with { type: 'json' }
import {
  createMeasurementBundle,
  type MeasurementInput,
  type MeasurementPreviewSession,
  measurementCosts,
  openMeasurement,
  openMeasurementPreview,
  type PeakRatioRequest,
  parseMeasurementRequest,
  verifyMeasurement,
} from '../../../../src/analysis/measurements/index.ts'
import { measurementJson } from '../../../../src/analysis/measurements/request.ts'
import { BlobSource } from '../../../../src/source.ts'
import { storeZip } from './archive.ts'
import { extent, type MapGrid, type SpectralReply, type Task } from './spectral-model.ts'
import { spectralCommand } from './worker-commands.ts'

type Work = (Task | { action: 'close' }) & { id: number }
const waiting = new Map<Work['action'], Work>()
let running: { task: Work['action']; abort: AbortController } | undefined
let session: MeasurementPreviewSession | undefined
let input: MeasurementInput | undefined

function send(reply: SpectralReply, transfer: Transferable[] = []) {
  globalThis.postMessage(reply, { transfer })
}

function suggestedWindows(
  grid: MapGrid,
  axis: Float64Array,
  unit: string,
  spectralAxis: string,
  datasetId: string,
): PeakRatioRequest {
  const at = (portion: number) => {
    const value = axis[Math.floor(portion * (axis.length - 1))]
    if (value === undefined) throw new Error('The spectrum has no channels.')
    return { from: value, to: value }
  }
  return {
    schemaVersion: 1,
    operation: 'peak-ratio',
    datasetId,
    spectralAxis,
    unit,
    roi: { x: 0, y: 0, width: Math.min(grid.x.length, 256), height: Math.min(grid.y.length, 256) },
    peakA: at(0.33),
    backgroundA: at(0),
    peakB: at(0.67),
    backgroundB: at(1),
  }
}

async function open(task: Extract<Work, { action: 'open' }>, signal: AbortSignal) {
  const { kind, file, id } = task
  input = { kind, source: new BlobSource(file) }
  session = await openMeasurementPreview(input, { signal })
  const { inspection } = session
  const operation = inspection.operations[0]
  const map = inspection.datasets.find((d) => d.id === operation?.datasetId)
  const x = map?.axes.find((a) => a.id === 'x')
  const y = map?.axes.find((a) => a.id === 'y')
  const axis = map?.axes.find((a) => a.id === 'shift' || a.id === 'energy')
  if (!map || !operation || !x || !y || !axis) {
    send({ id, action: 'open', inspection })
    return
  }
  const grid = { x, y }
  const woodSize = kind === 'wdf' && x.length === 75 && y.length === 56 && axis.length === 128
  const tinySize = kind === 'wdf' && x.length === 3 && y.length === 2 && axis.length === 4
  const at = woodSize ? { x: 16, y: 21 } : { x: tinySize ? 1 : 0, y: 0 }
  const data = await session.readSpectrum(at.x, at.y, { signal })
  const trace = { at, data }
  const { coordinateUnit: unit, coordinates: centers } = data
  if (!unit || !operation.available) {
    send({ id, action: 'open', inspection, grid, trace })
    return
  }
  const { min, max } = extent(centers)
  const sample =
    woodSize && min === 891.1982421875 && max === 1514.751953125
      ? wood
      : tinySize &&
          centers[0] === 500 &&
          centers[1] === 525 &&
          centers[2] === 575 &&
          centers[3] === 610
        ? tiny
        : kind === 'bcf' &&
            x.length === 3 &&
            y.length === 2 &&
            axis.length === 4 &&
            min === 0.25 &&
            max === 0.625
          ? eds
          : undefined
  const useExample = sample?.unit === unit
  const preset = parseMeasurementRequest(
    useExample ? sample : suggestedWindows(grid, centers, unit, axis.id, map.id),
  )
  if (preset.operation !== 'peak-ratio') throw new Error('This example requires a spectral map.')
  send({ id, action: 'open', inspection, grid, trace, preset, suggested: !useExample })
}

async function execute(task: Work, signal: AbortSignal) {
  if (task.action === 'close') {
    const current = session
    session = undefined
    input = undefined
    await current?.close()
    return
  }
  if (task.action === 'open') return open(task, signal)
  if (!session || !input) throw new Error('Open a map before starting a measurement.')
  const { id } = task
  const start = performance.now()
  if (task.action === 'point') {
    const { at } = task
    const data = await session.readSpectrum(at.x, at.y, { signal })
    send({ id, action: 'point', trace: { at, data } }, [
      data.coordinates.buffer,
      data.values.buffer,
    ])
  } else if (task.action === 'preview') {
    const result = await session.preview(task.request, { signal })
    send({ id, action: 'preview', result, elapsed: performance.now() - start }, [
      result.values.buffer,
      result.mask.buffer,
    ])
  } else if (task.action === 'save') {
    const full = await openMeasurement(input, { signal })
    try {
      const plan = await full.plan(task.request, { signal })
      const result = await full.run(plan, { embedSubset: task.embed, signal })
      const { files } = await createMeasurementBundle(result, { signal })
      const verified = await verifyMeasurement(files, {
        mode: task.embed ? 'subset' : 'integrity',
        signal,
      })
      if (!verified.verified) throw new Error('The saved measurement did not pass verification.')
      const archive = storeZip(files)
      const estimate = task.embed ? plan.withSubset : plan.costs
      const planned = {
        reads: estimate?.estimatedExecutionReads ?? null,
        bytes: estimate?.estimatedExecutionBytes ?? null,
      }
      const output = {
        plan: `${measurementJson(plan)}\n`,
        costs: measurementCosts(result, files),
        files,
        archive,
        planned,
        embedded: task.embed,
        elapsed: performance.now() - start,
      }
      send({ id, action: 'save', output }, [archive.buffer])
    } finally {
      await full.close()
    }
  }
}

// Keep one session for pointer motion. Only the latest request of each kind
// can run next. A new cursor position never cancels a reduction or a save.
async function pump() {
  if (running) return
  for (const [action, task] of waiting) {
    waiting.delete(action)
    const abort = new AbortController()
    running = { task: action, abort }
    try {
      await execute(task, abort.signal)
    } catch (error) {
      if (!abort.signal.aborted && action !== 'close')
        send({
          id: task.id,
          action: 'error',
          task: action,
          message: error instanceof Error ? error.message : 'Could not read this map.',
        })
    } finally {
      running = undefined
    }
  }
}

export function receive(value: unknown) {
  const task = spectralCommand(value)
  if (task.action === 'close') {
    running?.abort.abort()
    waiting.clear()
  }
  const action = task.action === 'cancel' ? task.target : task.action
  if (running?.task === action) running.abort.abort()
  waiting.delete(action)
  if (task.action !== 'cancel') waiting.set(action, task)
  void pump()
}

import assert from 'node:assert/strict'
import type { ScientificDataset } from '../../src/scientific/dataset.ts'
import { reduceSpectralRange } from '../../src/scientific/spectral.ts'
import type { SpectralWindowRequest } from '../../src/scientific/spectral-window-plan.ts'
import { prepareSpectralWindows } from '../../src/scientific/spectral-windows.ts'

// Both benchmarks fill the same planar buffers before checking their oracle.
// The four-window case uses peak A, background A, peak B, background B.
type Task = SpectralWindowRequest & {
  readonly selection: { readonly width: number; readonly height: number }
}

export async function separate(
  dataset: ScientificDataset,
  request: Task,
  values: Float64Array,
  valid: Uint8Array,
  peakChannels: readonly [number, number] | undefined,
) {
  const { selection, windows, spectralAxis } = request
  const pixels = selection.width * selection.height
  for (const [plane, w] of windows.entries()) {
    assert(w.reduction === 'sum' || w.reduction === 'mean')
    const derived = reduceSpectralRange(dataset, {
      spectralAxis,
      from: w.from,
      to: w.to,
      reduction: w.reduction,
    })
    let target = plane * pixels
    for await (const block of derived.readPlane(selection)) {
      try {
        assert.equal(block.x, selection.x ?? 0)
        assert.equal(block.y, (selection.y ?? 0) + (target - plane * pixels) / selection.width)
        assert.equal(block.width, selection.width)
        assert.equal(block.format.sampleType, 'float64')
        const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
        for (let y = 0; y < block.height; y++)
          for (let x = 0; x < block.width; x++)
            values[target++] = view.getFloat64(y * block.stride + x * 8)
      } finally {
        block.release?.()
      }
    }
    assert.equal(target, (plane + 1) * pixels)
  }
  if (windows.length === 4) {
    // Use the selected channel counts even on irregular or descending axes.
    assert(peakChannels)
    const [countA, countB] = peakChannels
    for (let p = 0; p < pixels; p++) {
      const a = (values[p] ?? 0) - countA * (values[p + pixels] ?? 0)
      const b = (values[p + 2 * pixels] ?? 0) - countB * (values[p + 3 * pixels] ?? 0)
      values[p + 4 * pixels] = a
      values[p + 5 * pixels] = b
      values[p + 6 * pixels] = b === 0 ? Number.NaN : a / b
    }
  }
  for (let i = 0; i < values.length; i++) valid[i] = Number(Number.isFinite(values[i]))
  return undefined
}

export async function fused(
  dataset: ScientificDataset,
  request: Task,
  values: Float64Array,
  valid: Uint8Array,
) {
  const prepared = prepareSpectralWindows(dataset, request)
  const { selection } = request
  let emitted = false
  for await (const tile of prepared.read()) {
    try {
      assert(!emitted)
      assert.equal(tile.x, selection.x ?? 0)
      assert.equal(tile.y, selection.y ?? 0)
      assert.equal(tile.width, selection.width)
      assert.equal(tile.height, selection.height)
      assert.equal(tile.data.length, values.length)
      emitted = true
      values.set(tile.data)
      valid.set(tile.valid)
    } finally {
      tile.release()
    }
  }
  assert(emitted)
  const { access, maximumReadBytes, maximumWorkingBytes, selectedIndices } = prepared.plan
  return { access, maximumReadBytes, maximumWorkingBytes, channels: selectedIndices.length }
}

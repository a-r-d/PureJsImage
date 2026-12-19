// node --expose-gc benchmark/scientific/run-bcf-windows.ts FILE generic|reader SCENARIO
// Use a separate process per strategy and scenario. Keep one open document for a repeat.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { cpus } from 'node:os'
import { setImmediate } from 'node:timers/promises'
import { collectSpectral } from '../../src/analysis/measurements/spectral.ts'
import { createEvidenceSession } from '../../src/evidence.ts'
import { FileSource } from '../../src/node-source.ts'
import type { ScientificDataset } from '../../src/scientific/dataset.ts'
import { ScientificReaderRegistry } from '../../src/scientific/reader.ts'
import { bcfReader } from '../../src/scientific/readers/bcf.ts'
import type { SpectralWindowRequest } from '../../src/scientific/spectral-window-plan.ts'
import { prepareSpectralWindows } from '../../src/scientific/spectral-windows.ts'
import { withSourceSession } from '../../src/source.ts'
import { CountingImageSource } from '../scientific-readers/sources.ts'

// PureJsImage-corpus 9003598. Regenerate with oracles/bcf_measurements.py.
// Each product has one big-endian float64 and a validity byte. Samples are big-endian uint32.
const fixtures = {
  '16x16_12bit_packed_8bit.bcf': {
    input: '086da87287d2cb8938020e80c165337dd72d63706260c4b8fc2364c3219ae741',
    shape: [16, 16, 2048],
    single: 'fa47b57aa596613fc9d309509f6aca98ed35c0c104f03d6b21b96887c7b399b7',
    pair: '8a71a3e19d3f949c4ed77f394a9206416f3ffe17cb4af8285501fe1731e675a3',
    distant: 'c2e778d2982fc8bd925b8533472fbbf761e26944fc93eb62deb064d6a436cff0',
    map: '81e86b87709479bcb3c998e85ae36d2a00ef3d075e1a20749a72acfe86dc55c2',
    samples: '99bae5115492196731b91505b32893342321fb1ced6a2cfa26104055c2105200',
    invalidRatios: 2,
    channels: 82,
    crop: '8ade9b703fbd7ff16ea128beb68fb20672a5f1ca73769235bbb983654bccf97f',
    point: '11a29125161292e99c75347c0c9e040aa3df54dcfc2053299ffe2b868783261d',
  },
  '30x30_instructively_packed_16bit_compressed.bcf': {
    input: '2ed9597332ee09e760ccc192f84750c18fa6c260b72e4916ac1939691efa259e',
    shape: [30, 30, 2048],
    single: '99a4a8ec742c4bad24f31d0e9d02f5482c2b63713ecd12f32cea55a665e9f5f6',
    pair: '42e00d82516704386ab05eeebd1aef851fb6165d77ddaa6f8936e61be82fab7d',
    distant: 'ae1169f2b4ec984236292d844646fd9bcf2930375342cb6f2eb9c10db9d6b91b',
    map: '3f7fb5d76a77188293ccacecf96bc4d185de16ff52cd1b953128605376c096a4',
    samples: 'bbd75dbecff773d389f380560ddfbc7dc2b7903970ed1ba2b88fe290eaf65b03',
    invalidRatios: 0,
    channels: 82,
    crop: 'bd8621f8deb163cbf59e05f7e88bc1bad759d1db31de79a95cc4de148a45156e',
    point: 'dc08c43f8efb2fdc234efd7c6eb107ad137c6b0f016426ddc581fe793be5028e',
  },
  'bcf_v2_50x50px.bcf': {
    input: 'b3200c747c96f50dd3d58cd5cd7effedc1bf2c0304f69332335d84db78adc1ba',
    shape: [50, 50, 2048],
    single: 'f3644ceedb685f0e2457a3b531b5d49307f4d485266f8412f8a977575acb1ef3',
    pair: '0a59d46a7c76a917821cee8634c9812ff079b897a95fc29db6583f8d33b4b2f1',
    distant: 'ca82793526d4a055e47685ee5f80fe1bfa95b5e076ee932f773c1d6bb9f27797',
    map: '9caf6fc6540f3d4f88beb9430ab5ca6f603cf92013eb3b01ae29946513bf4024',
    samples: '203ab55c30304f399157b86f8b42e860830cafedb43e5b778851fbe8ee167d4a',
    invalidRatios: 96,
    channels: 82,
    crop: 'dde0d5c72cf60eefe2b82cddd231a4e46c475052f68cd661224b88a8afcc0d37',
    point: '372574e069a83e1c83c76b24d1aeffe4f9d3558bb97fe54673f5f1fb683e58d5',
  },
} as const
const scenarios = ['single', 'pair', 'distant', 'crop', 'point', 'map', 'embed'] as const
type Scenario = (typeof scenarios)[number]
type Fixture = (typeof fixtures)[keyof typeof fixtures]

function task(
  dataset: ScientificDataset,
  fixture: Fixture,
  scenario: Scenario,
): SpectralWindowRequest {
  const [height, width, bands] = fixture.shape
  const axis = dataset.descriptor.axes.find((a) => a.id === 'energy')
  assert(axis && axis.coordinates.type === 'linear' && axis.length === bands)
  const { origin, step } = axis.coordinates
  const at = (index: number) => origin + step * index
  const roi =
    scenario === 'crop'
      ? { x: 1, y: 2, width: 3, height: 2 }
      : scenario === 'point'
        ? { x: width - 1, y: height - 1, width: 1, height: 1 }
        : { x: 0, y: 0, width, height }
  const common = {
    spectralAxis: 'energy',
    unit: 'keV',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], ...roi },
  } as const
  if (scenario === 'single' || scenario === 'pair' || scenario === 'distant') {
    const windows = [
      {
        name: 'first',
        from: at(100),
        to: at(scenario === 'pair' ? 101 : 100),
        reduction: 'sum' as const,
      },
    ]
    if (scenario === 'distant')
      windows.push({ name: 'last', from: at(bands - 1), to: at(bands - 1), reduction: 'sum' })
    return { ...common, windows }
  }
  return {
    ...common,
    retainSamples: scenario === 'embed',
    windows: [
      { name: 'sumA', from: 0.42, to: 0.69, reduction: 'sum' },
      { name: 'meanA', from: 0.8, to: 1, reduction: 'mean' },
      { name: 'sumB', from: 1.6, to: 1.85, reduction: 'sum' },
      { name: 'meanB', from: 1.9, to: 2, reduction: 'mean' },
    ],
    corrections: [
      { name: 'netA', peak: 'sumA', background: 'meanA' },
      { name: 'netB', peak: 'sumB', background: 'meanB' },
    ],
    ratios: [{ name: 'ratio', numerator: 'netA', denominator: 'netB' }],
  }
}

async function reclaim(gc: () => void) {
  let previous = -1
  for (let attempt = 0; attempt < 10; attempt++) {
    await setImmediate()
    gc()
    const usage = process.memoryUsage()
    if (attempt >= 2 && previous === usage.arrayBuffers) return usage
    previous = usage.arrayBuffers
  }
  throw new Error('Retained ArrayBuffer bytes did not stabilize')
}

function check(
  fixture: Fixture,
  scenario: Scenario,
  pixels: number,
  products: number,
  result: Awaited<ReturnType<typeof collectSpectral>>,
) {
  const { values, mask, samples } = result
  assert.equal(values.length, pixels * products)
  assert.equal(mask.length, values.length)
  const binary = new Uint8Array(values.length * 9)
  const view = new DataView(binary.buffer)
  let invalid = 0
  for (let p = 0; p < pixels; p++)
    for (let k = 0; k < products; k++) {
      const i = k * pixels + p
      const value = values[i]
      assert(value !== undefined)
      const valid = mask[i]
      assert.equal(valid, Number(Number.isFinite(value)))
      if (!valid) {
        assert(Number.isNaN(value))
        invalid++
      }
      const offset = 9 * (p * products + k)
      view.setFloat64(offset, valid ? value : 0)
      view.setUint8(offset + 8, valid ?? 0)
    }
  const sha256 = createHash('sha256').update(binary).digest('hex')
  assert.equal(sha256, fixture[scenario === 'embed' ? 'map' : scenario])
  if (scenario === 'map' || scenario === 'embed') assert.equal(invalid, fixture.invalidRatios)
  if (scenario === 'embed') {
    assert(samples instanceof Uint32Array && samples.length === pixels * fixture.channels)
    const packed = new DataView(new ArrayBuffer(samples.byteLength))
    for (let i = 0; i < samples.length; i++) packed.setUint32(i * 4, samples[i] ?? 0)
    assert.equal(createHash('sha256').update(packed).digest('hex'), fixture.samples)
  } else assert.equal(samples, undefined)
  return { sha256, invalid, sampleBytes: samples?.byteLength ?? 0 }
}
async function main() {
  const [path, strategy, mode] = process.argv.slice(2)
  const scenario = scenarios.find((name) => name === mode)
  const gc = globalThis.gc
  if (!gc || !path || (strategy !== 'generic' && strategy !== 'reader') || !scenario)
    throw new Error(`Use node --expose-gc with FILE generic|reader ${scenarios.join('|')}`)
  const startSource = performance.now()
  const file = await FileSource.open(path)
  const sourceMs = performance.now() - startSource
  assert(file.size <= 3 * 1024 * 1024, 'Unexpected BCF size')
  const input = createHash('sha256')
    .update(await file.read(0, file.size))
    .digest('hex')
  const fixture = Object.values(fixtures).find((f) => f.input === input)
  assert(fixture, 'Unknown BCF fixture')
  const registry = new ScientificReaderRegistry([bcfReader])
  const initial = await reclaim(gc)
  const start = performance.now()
  await withSourceSession(file, async () => {
    const source = new CountingImageSource(file)
    const doc = await registry.open({
      primary: { id: 'primary', source },
      readerId: bcfReader.descriptor.id,
    })
    try {
      const map = await doc.openDataset('map/0')
      const openMs = sourceMs + (performance.now() - start)
      const { readCalls, requestedBytes, uniqueSourceBytesTouched } = source.snapshot
      const dataset =
        strategy === 'generic'
          ? { descriptor: map.descriptor, readPlane: map.readPlane.bind(map) }
          : map
      const request = task(dataset, fixture, scenario)
      const planning = performance.now()
      const prepared = prepareSpectralWindows(dataset, request)
      const planMs = performance.now() - planning
      const {
        selection,
        outputs,
        access,
        maximumWorkingBytes,
        maximumReadBytes,
        selectedIndices,
        tileWidth,
        tileHeight,
      } = prepared.plan
      const pixels = selection.width * selection.height
      const channels = selectedIndices.length
      assert.equal(
        channels,
        scenario === 'single'
          ? 1
          : scenario === 'pair' || scenario === 'distant'
            ? 2
            : fixture.channels,
      )
      if (strategy === 'generic') assert.equal(access, 'selected-planes')
      const open = { openMs, readCalls, requestedBytes, uniqueSourceBytesTouched }
      const execute = async () => {
        const baseline = await reclaim(gc)
        const evidence = createEvidenceSession({ mode: 'summary' })
        const begin = performance.now()
        const result = await collectSpectral(prepared, { evidence: evidence.context })
        const elapsedMs = performance.now() - begin
        const peakRss = process.resourceUsage().maxRSS * 1024
        const after = process.memoryUsage()
        const { managedMemory, session } = evidence.finalize()
        assert.equal(managedMemory.stillLiveLeases, 0)
        assert.equal(session.droppedAllocations, 0)
        assert(managedMemory.peakLiveBytes <= maximumWorkingBytes)
        assert.equal(source.snapshot.readCalls, readCalls)
        const correctness = check(fixture, scenario, pixels, outputs.length, result)
        return {
          baseline,
          after,
          peakRss,
          elapsedMs,
          pixelsPerSecond: (pixels * 1000) / elapsedMs,
          peakManagedBytes: managedMemory.peakLiveBytes,
          readCalls: source.snapshot.readCalls - readCalls,
          requestedBytes: source.snapshot.requestedBytes - requestedBytes,
          ...correctness,
        }
      }
      const cold = await execute()
      const repeat = await execute()
      console.log(
        JSON.stringify({
          node: process.version,
          cpu: cpus()[0]?.model,
          input,
          strategy,
          scenario,
          initial,
          open,
          planMs,
          pixels,
          channels,
          access,
          maximumWorkingBytes,
          maximumReadBytes,
          tileWidth,
          tileHeight,
          cold,
          repeat,
        }),
      )
    } finally {
      await doc.close?.()
    }
  })
}
await main()

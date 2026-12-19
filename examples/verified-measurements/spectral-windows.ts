import { deepStrictEqual } from 'node:assert'
import { FileSource } from 'purejsimage'
import { prepareSpectralWindows, ScientificReaderRegistry } from 'purejsimage/scientific'
import { wdfReader } from 'purejsimage/scientific/readers/wdf'

// Run with the 3 × 2 example map. Its selected pixel has four samples.
const source = await FileSource.open(process.argv[2] ?? 'raman.wdf')
const document = await new ScientificReaderRegistry([wdfReader]).open({
  primary: { id: 'map', source },
})
try {
  const dataset = await document.openDataset('image')
  const job = prepareSpectralWindows(dataset, {
    spectralAxis: 'shift',
    unit: 'cm⁻¹',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 1, y: 0, width: 1, height: 1 },
    windows: [
      { name: 'sumA', from: 525, to: 575, reduction: 'sum' },
      { name: 'baseA', from: 500, to: 500, reduction: 'mean' },
      { name: 'sumB', from: 610, to: 610, reduction: 'sum' },
      { name: 'baseB', from: 575, to: 575, reduction: 'mean' },
      { name: 'area', from: 500, to: 575, reduction: 'integral' },
    ],
    corrections: [
      { name: 'netA', peak: 'sumA', background: 'baseA' },
      { name: 'netB', peak: 'sumB', background: 'baseB' },
    ],
    ratios: [{ name: 'ratio', numerator: 'netA', denominator: 'netB' }],
  })

  const products: Record<string, number | null> = {}
  for await (const tile of job.read()) {
    try {
      // One pixel per plane in this selection. Keep missing values distinct from zero.
      for (const [i, output] of job.plan.outputs.entries()) {
        const p = i * tile.planeStrideElements
        products[output.name] = tile.valid[p] === 1 ? (tile.data[p] ?? null) : null
      }
    } finally {
      tile.release()
    }
  }
  deepStrictEqual(products, {
    sumA: 34,
    baseA: 2,
    sumB: 32,
    baseB: 22,
    area: 1025,
    netA: 30,
    netB: 10,
    ratio: 3,
  })
  console.log(JSON.stringify({ centers: job.plan.centers, access: job.plan.access, products }))
} finally {
  await document.close?.()
}

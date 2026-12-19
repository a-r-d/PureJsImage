import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { readZip } from '../docs-astro/src/scripts/measurements/archive.ts'
import { measurementSiteSamples } from '../scripts/measurement-site-samples.ts'
import {
  openMeasurementPreview,
  parseMeasurementRequest,
  verifyMeasurement,
} from '../src/analysis/measurements/index.ts'
import { MemorySource } from '../src/source.ts'

const samples = measurementSiteSamples()
function file(name: string) {
  const bytes = samples.get(name)
  if (!bytes) throw new Error(`Missing sample ${name}`)
  return bytes
}

describe('published workbench samples', () => {
  it('recreates all generated entries and accounts for public files', () => {
    const again = measurementSiteSamples()
    const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
    for (const [name, bytes] of again) expect(digest(bytes)).toBe(digest(file(name)))
    const manifest = new TextDecoder().decode(file('manifest.json'))
    for (const [name, bytes] of samples) {
      if (name === 'manifest.json') continue
      expect(manifest).toContain(digest(bytes))
      expect(manifest).toContain(JSON.stringify(name))
    }
    expect(manifest).toContain('10.5281/zenodo.20675391')
    expect(manifest).toContain('CC BY 4.0')
    expect(manifest).toContain('628392690ca65d9dbad30c4afe9c49e361f1ab92c6fed57c6e7d49ad76a02ffd')
    expect(readZip(file('sentinel.zip')).has('MTD_MSIL2A.xml')).toBe(true)
    const envi = readZip(file('envi.zip'))
    expect([...envi.keys()].sort()).toEqual(['signal.bin', 'signal.hdr'])
    expect(manifest).toContain('CC0 1.0')
    expect(digest(envi.get('signal.hdr') ?? new Uint8Array())).toBe(
      'd87eef3808f4131905f67157989c9660ada3c3a33f53d333af75bc67de017bd1',
    )
    expect(digest(envi.get('signal.bin') ?? new Uint8Array())).toBe(
      'c6d9a7a339fdc0aa45a6bf213527fbfea5d5dd0cb21fe511ba90694f8c1487e7',
    )
  })
  it('keeps file integrity distinct from reproducible measurements', async () => {
    const saved = readZip(file('raman-embedded.zip'))
    expect((await verifyMeasurement(saved, { mode: 'subset' })).verified).toBe(true)
    const reference = readZip(file('raman-reference.zip'))
    expect((await verifyMeasurement(reference, { mode: 'integrity' })).replay.subset).toBe(
      'missing-samples',
    )
    const changed = readZip(file('raman-mismatch.zip'))
    expect((await verifyMeasurement(changed, { mode: 'integrity' })).verified).toBe(true)
    const mismatch = await verifyMeasurement(changed, { mode: 'subset' })
    expect(mismatch.verified).toBe(false)
    expect(mismatch.firstDifference).toMatchObject({
      x: 1,
      y: 0,
      product: 'meanA',
      saved: 2,
      recomputed: 3,
    })
  })
  it('uses descending nonuniform centers and reproduces the independent wood measurements', async () => {
    const source = new MemorySource(readFileSync('docs-astro/public/measurements/v1/wood.wdf'))
    const session = await openMeasurementPreview({ kind: 'wdf', source })
    try {
      const request = parseMeasurementRequest(
        JSON.parse(new TextDecoder().decode(file('wood.json'))),
      )
      const spectrum = await session.readSpectrum(16, 21)
      expect(spectrum.coordinates[0]).toBe(1514.751953125)
      expect(spectrum.coordinates.at(-1)).toBe(891.1982421875)
      const preview = await session.preview(request)
      expect(preview.status).toBe('unverified')
      expect(preview.observed.execution).toMatchObject({ bytes: 2145248, reads: 56 })
      const p = 21 * 75 + 16
      const expected = [
        326.362152, 30.784623, 246.818798, 24.674054, 203.22366, 148.122583, 1.371996,
      ]
      for (const [index, value] of expected.entries()) {
        expect(preview.values[index * 75 * 56 + p]).toBeCloseTo(value, 5)
        expect(preview.mask[index * 75 * 56 + p]).toBe(1)
      }
    } finally {
      await session.close()
    }
  })
})

import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { verifyMeasurement } from '../src/analysis/measurements/index.ts'
import { openMeasurementFile, readMeasurementDirectory } from '../src/analysis/measurements/node.ts'
import { recordValue } from '../src/scientific/dataset.ts'

const pkg = recordValue(JSON.parse(await readFile('package.json', 'utf8')), 'package')

// Each receipt pins the manifest, which in turn pins every payload.
const cases = [
  {
    name: 'raman',
    reader: 'wdf',
    input: 'scientific-containers/raman.wdf',
    valid: 4,
    invalid: 0,
    reference: '7c2ec8557e96edba76168587780532cc4fd89d43a2f5436a0eea13441572b8c4',
    embedded: '734119144e6a017ef08b8b6b022776cb17a7dd71269bc34fdfaa822b502c8173',
  },
  {
    name: 'eds',
    reader: 'bcf',
    input: 'scientific-containers/bcf-map.bcf',
    valid: 6,
    invalid: 0,
    reference: 'ba7c3344e15b2c833791dde388cd138ca65a961e71060ffe77e22102b1e26379',
    embedded: '8b7acbac78d2fb7794d6dd0a0716948b16c85cd507d79cb59b3f61909a8729bc',
  },
  {
    name: 'ndvi',
    reader: 'sentinel2',
    input: 'optical/MTD_MSIL2A.xml',
    valid: 4,
    invalid: 11,
    reference: '66de9ae67be7f117f462b63ef082158afab86480b6b3ca3ed7cf4a0144aea118',
    embedded: '70a61981fe5145f25619b958e209f98ffa8928bef1079fb1fa9b79ef12277880',
  },
] as const

for (const sample of cases) {
  for (const encoding of ['reference', 'embedded'] as const) {
    const name = `${sample.name}-${encoding}`
    it(`verifies the original ${name} saved at 7568de05`, async () => {
      const files = await readMeasurementDirectory(`tests/fixtures/measurement-v1/${name}`)
      const receipt = files.get('complete.json')
      if (!receipt) throw new Error('Missing original receipt')
      expect(createHash('sha256').update(receipt).digest('hex')).toBe(sample[encoding])
      const integrity = await verifyMeasurement(files, { mode: 'integrity' })
      expect(integrity.verified).toBe(true)
      expect(integrity.producer).toEqual({
        packageVersion: '0.27.0',
        buildFingerprint: 'purejsimage-measurements-v1',
        implementationVersion: '1.0.0',
        providerId: 'purejsimage.measurements.reference',
        providerVersion: 1,
      })
      expect(integrity.verifier.packageVersion).toBe(pkg.version)
      expect(integrity.verifier.buildFingerprint).toMatch(
        /^purejsimage-measurements-dev-sha256-[a-f0-9]{64}$/u,
      )
      expect(integrity.replay).toEqual({
        subset: encoding === 'embedded' ? 'available' : 'missing-samples',
        original: 'requires-source',
        reason: null,
      })
      expect(integrity.summary.products.at(-1)).toMatchObject({
        valid: sample.valid,
        invalid: sample.invalid,
      })
      const subset = verifyMeasurement(files, { mode: 'subset' })
      if (encoding === 'embedded') await expect(subset).resolves.toMatchObject({ verified: true })
      else await expect(subset).rejects.toThrow('No numeric subset')
      const source = await openMeasurementFile(sample.reader, `tests/fixtures/${sample.input}`)
      try {
        await expect(verifyMeasurement(files, { mode: 'original', source })).resolves.toMatchObject(
          {
            verified: true,
            checks: {
              originalContentMatched: true,
              numericValuesAndMaskMatched: true,
              embeddedSamplesMatched: encoding === 'embedded' ? true : null,
            },
          },
        )
      } finally {
        await source.close()
      }
    })
  }
}

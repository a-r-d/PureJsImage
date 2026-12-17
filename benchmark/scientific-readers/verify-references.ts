// Run with Node 24 and local files. No reference input is downloaded or uploaded.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { join } from 'node:path'
import { ScientificReaderRegistry, reduceSpectralRange } from '../../src/scientific/index.ts'
import { createScientificPathContext } from '../../src/scientific/node.ts'
import { compareReference } from './references/compare.ts'
import type { Reference } from './references/reference.ts'

import { crystals } from './references/crystals.ts'
import { detectors } from './references/detectors.ts'
import { diffraction } from './references/diffraction.ts'
import { electron } from './references/electron.ts'
import { events } from './references/events.ts'
import { fields } from './references/fields.ts'
import { hdf5 } from './references/hdf5.ts'
import { imaging } from './references/imaging.ts'
import { metrology } from './references/metrology.ts'
import { microscopy } from './references/microscopy.ts'
import { mirax } from './references/mirax.ts'
import { planetary } from './references/planetary.ts'
import { satellite } from './references/satellite.ts'
import { series } from './references/series.ts'
import { signals } from './references/signals.ts'
import { slides } from './references/slides.ts'
import { stores } from './references/stores.ts'
import { surfaces } from './references/surfaces.ts'
import { ventana } from './references/ventana.ts'
import { weather } from './references/weather.ts'
const references: readonly Reference[] = [
  ...crystals,
  ...detectors,
  ...diffraction,
  ...electron,
  ...events,
  ...fields,
  ...hdf5,
  ...imaging,
  ...metrology,
  ...microscopy,
  ...mirax,
  ...planetary,
  ...satellite,
  ...series,
  ...signals,
  ...slides,
  ...stores,
  ...surfaces,
  ...ventana,
  ...weather,
]

const directory = process.argv[2]
const folders = process.argv.slice(3)
const selected = references.filter(({ folder }) => !folders.length || folders.includes(folder))
for (const name of folders)
  assert(
    selected.some(({ folder }) => folder === name),
    `No reference for ${name}`,
  )
if (!directory || directory === '--list') {
  for (const { folder, files, oracle } of selected) {
    console.log(folder, oracle)
    for (const { name, url, sha256 } of files) console.log(' ', join(folder, name), sha256, url)
  }
  console.log(
    'Pass the local corpus directory followed by optional folder names to verify the files.',
  )
} else {
  const digests = new Map<string, string>()
  let passed = 0
  let samples = 0
  for (const item of selected) {
    try {
      const { reader, files, folder, dataset, reduction } = item
      const [primary] = files
      assert(primary)
      for (const file of files) {
        const path = join(directory, folder, file.name)
        if (!digests.has(path)) {
          const sha = createHash('sha256')
          for await (const chunk of createReadStream(path)) {
            assert(chunk instanceof Uint8Array)
            sha.update(chunk)
          }
          digests.set(path, sha.digest('hex'))
        }
        assert.equal(digests.get(path), file.sha256, `Check the local input ${path}`)
      }
      const context = await createScientificPathContext(join(directory, folder, primary.name), {
        readerId: reader.descriptor.id,
      })
      const doc = await new ScientificReaderRegistry([reader]).open(context)
      try {
        const source = await doc.openDataset(dataset)
        const plane = reduction ? reduceSpectralRange(source, reduction) : source
        const count = await compareReference(plane, item)
        samples += count
        passed++
        console.log('PASS', folder, primary.name, dataset, count, 'samples')
      } finally {
        await doc.close?.()
      }
    } catch (error) {
      process.exitCode = 1
      console.error('FAIL', item.folder, item.files[0]?.name, item.dataset, error)
    }
  }
  console.log(
    `${passed}/${selected.length} checks passed on ${digests.size} files, ${samples} samples matched`,
  )
}

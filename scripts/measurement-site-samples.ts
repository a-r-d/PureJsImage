import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { storeZip } from '../docs-astro/src/scripts/measurements/archive.ts'
import { sparseBcf, uncalibratedBcf } from '../tests/helpers/bcf.ts'

const base = 'tests/fixtures'
const examples = 'examples/verified-measurements'
const published = 'docs-astro/public/measurements/v1'
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const woodCredit =
  'Md. Tipu Sultan, Mikko Juhani Valkonen, Muhammad Awais, Paula Nousiainen, Kristiina Lillqvist, Shennan Wang and Lauri Rautkari. Acetylation of Never-Dried Wood via Diffusion-Driven Solvent Exchange. Zenodo (2026). https://doi.org/10.5281/zenodo.20675391'
const reviewed = '7568de0516a6aea3c62fe2a7ca95f5566934bad6'

function readDirectory(directory: string, prefix = ''): Map<string, Uint8Array> {
  const result = new Map<string, Uint8Array>()
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    const key = prefix + entry.name
    if (entry.isDirectory()) {
      for (const [name, data] of readDirectory(path, `${key}/`)) result.set(name, data)
    } else if (entry.isFile()) result.set(key, readFileSync(path))
  }
  return result
}

// A valid ZIP with internally consistent hashes but an incorrect numerical claim.
// Change a copy of the first big-endian float. Never rewrite the golden on disk.
function mismatch(original: ReadonlyMap<string, Uint8Array>) {
  const files = new Map(original)
  const samples = files.get('samples.npy')
  if (!samples) throw new Error('Missing Raman samples')
  const changed = new Uint8Array(samples)
  const view = new DataView(changed.buffer)
  if (view.getFloat32(128) !== 2) throw new Error('Unexpected Raman fixture')
  view.setFloat32(128, 3)
  files.set('samples.npy', changed)
  let before = sha256(samples)
  let after = sha256(changed)
  for (const name of ['measurement.json', 'complete.json']) {
    const bytes = files.get(name)
    if (!bytes) throw new Error(`Missing ${name}`)
    const text = new TextDecoder().decode(bytes)
    if (!text.includes(before)) throw new Error(`Missing digest in ${name}`)
    const output = new TextEncoder().encode(text.replace(before, after))
    files.set(name, output)
    before = sha256(bytes)
    after = sha256(output)
  }
  return files
}

export function measurementSiteSamples() {
  const files = new Map<string, Uint8Array>()
  const entries: {
    name: string
    bytes: number
    sha256: string
    source: string
    license: string
  }[] = []
  function add(name: string, data: Uint8Array, source: string, fixed = false) {
    if (!fixed) files.set(name, data)
    entries.push({
      name,
      bytes: data.length,
      sha256: sha256(data),
      source,
      license:
        name === 'wood.wdf'
          ? 'CC BY 4.0 https://creativecommons.org/licenses/by/4.0/'
          : name === 'envi.zip'
            ? 'CC0 1.0 https://creativecommons.org/publicdomain/zero/1.0/'
            : 'MIT',
    })
  }

  for (const name of ['raman.wdf', 'channels.lif', 'signal.nxs', 'bcf-map.bcf']) {
    const path = `${base}/scientific-containers/${name}`
    add(name, readFileSync(path), `Synthetic data from ${path}`)
  }
  const bcf = files.get('bcf-map.bcf')
  if (!bcf) throw new Error('Missing BCF sample')
  add('partial.bcf', sparseBcf(bcf), 'bcf-map.bcf with the final pixel spectrum removed')
  add('raw.bcf', uncalibratedBcf(bcf), 'bcf-map.bcf without energy calibration')
  add(
    'envi.zip',
    storeZip(
      new Map(
        ['signal.hdr', 'signal.bin'].map((name) => [
          name,
          readFileSync(`${base}/measurement-envi/${name}`),
        ]),
      ),
    ),
    'Synthetic ENVI pair, revision 1. https://github.com/PureJsImage/PureJsImage-corpus/blob/d175ac8f7e93a76d24ff4476be9a0125b7906672/catalog/cases/scientific/scientific-envi-signal-bip.json',
  )
  const safe = readDirectory(`${base}/optical/GRANULE`, 'GRANULE/')
  safe.set('MTD_MSIL2A.xml', readFileSync(`${base}/optical/MTD_MSIL2A.xml`))
  add(
    'sentinel.zip',
    storeZip(safe),
    'Synthetic Sentinel-2 grid and companions from tests/fixtures/optical',
  )
  const embedded = readDirectory(`${base}/measurement-v1/raman-embedded`)
  add(
    'raman-embedded.zip',
    storeZip(embedded),
    `Original synthetic Raman job at ${reviewed} with samples`,
  )
  add(
    'raman-reference.zip',
    storeZip(readDirectory(`${base}/measurement-v1/raman-reference`)),
    `Reference-only synthetic Raman job at ${reviewed}`,
  )
  add(
    'raman-mismatch.zip',
    storeZip(mismatch(embedded)),
    'Changed first count from 2 to 3 in raman-embedded.zip and updated digests, keeping the original results',
  )
  for (const name of [
    'raman.json',
    'wood.json',
    'eds.json',
    'envi.json',
    'headwall.json',
    'ndvi.json',
    'index.ts',
    'check.ts',
    'memory-zarr.ts',
    'export-stack.ts',
    'spectral-windows.ts',
    'hdf5-cache.ts',
  ]) {
    const path = `${examples}/${name}`
    add(name, readFileSync(path), path)
  }
  add(
    'wood.wdf',
    readFileSync(`${published}/wood.wdf`),
    `${woodCredit}. Adapted with scripts/wood-raman-sample.ts from Wood Delignified SE acetylated. Cropped, averaged over 2 × 2 positions and three channels, recentered coordinates and removed identifying metadata.`,
    true,
  )
  add(
    'verify-raman.py',
    readFileSync(`${published}/verify-raman.py`),
    'Independent NumPy recipe for the Raman example',
    true,
  )
  const manifest = {
    schemaVersion: 1,
    status: 'unreleased',
    path: '/measurements/v1/',
    files: entries,
  }
  files.set('manifest.json', new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`))
  return files
}

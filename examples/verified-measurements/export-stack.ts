import { parseArgs } from 'node:util'
import { createScientificPathContext } from 'purejsimage/scientific/node'
import { cziReader } from 'purejsimage/scientific/readers/czi'
import { lifReader } from 'purejsimage/scientific/readers/lif'
import { omeZarrReader } from 'purejsimage/scientific/readers/ome-zarr'
import {
  type OmeZarrStackOptions,
  preflightOmeZarrStack,
  writeOmeZarrStack,
} from 'purejsimage/scientific/writers/ome-zarr'
import { createOmeZarrDirectorySink } from 'purejsimage/scientific/writers/ome-zarr/node'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    report: { type: 'boolean' },
    progress: { type: 'boolean' },
    'tile-width': { type: 'string' },
    'tile-height': { type: 'string' },
  },
})
const [mode, format, input, id, directory] = positionals
const usage =
  'Usage: export-stack.ts plan|create|checkpoint|resume lif|ome-zarr|czi INPUT DATASET [OUTPUT] [--report] [--progress] [--tile-width N] [--tile-height N]'
if (
  (mode !== 'plan' && mode !== 'create' && mode !== 'checkpoint' && mode !== 'resume') ||
  (format !== 'lif' && format !== 'ome-zarr' && format !== 'czi') ||
  !input ||
  !id ||
  positionals.length !== (mode === 'plan' ? 4 : 5)
)
  throw Error(usage)
const conversion: OmeZarrStackOptions = {
  fidelity: values.report ? 'report' : 'strict',
  ...(values['tile-width'] === undefined ? {} : { tileWidth: Number(values['tile-width']) }),
  ...(values['tile-height'] === undefined ? {} : { tileHeight: Number(values['tile-height']) }),
}
const controller = new AbortController()
const stop = () => controller.abort(Error('Cancelled'))
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
const { signal } = controller
const reader = format === 'lif' ? lifReader : format === 'czi' ? cziReader : omeZarrReader
const context = await createScientificPathContext(input, { id: 'primary', signal })
const companions = context.companions
// Keep calibration locators reproducible when the same directory moves.
const doc = await reader.open(
  format === 'ome-zarr' && companions
    ? {
        ...context,
        companions: {
          async resolve(request, options) {
            const resource = await companions.resolve(request, options)
            const name = request.kind === 'relative-name' ? request.name : request.relativeName
            return resource && name ? { ...resource, id: name } : resource
          },
        },
      }
    : context,
)
try {
  const dataset = await doc.openDataset(id, { signal })
  const check = preflightOmeZarrStack(dataset.descriptor, conversion)
  if (mode === 'plan' || check.status === 'refused') {
    console.log(JSON.stringify(check))
    if (check.status === 'refused') process.exitCode = 2
  } else {
    if (!directory) throw Error(usage)
    const result = await writeOmeZarrStack(dataset, createOmeZarrDirectorySink(directory), {
      mode,
      conversion,
      signal,
      onProgress(progress) {
        if (values.progress) console.error(JSON.stringify(progress))
      },
    })
    console.log(JSON.stringify(result))
  }
} finally {
  process.off('SIGINT', stop)
  process.off('SIGTERM', stop)
  await doc.close?.()
}

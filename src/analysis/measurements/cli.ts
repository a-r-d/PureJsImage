import { parseArgs } from 'node:util'
import { ImageError, invalidInput } from '../../errors.ts'
import { openMeasurementBundle } from './bundle.ts'
import { readJobJson } from './directory.ts'
import {
  createMeasurementBundle,
  type MeasurementSession,
  parseMeasurementRequest,
  verifyMeasurement,
} from './index.ts'
import { openMeasurementFile, readMeasurementDirectory, writeMeasurementDirectory } from './node.ts'
import { measurementJson } from './request.ts'
import { resolveMeasurementLimits, savedLimits } from './source.ts'
import { verifyOpenedMeasurement } from './verify.ts'

const usage = {
  schemaVersion: 1,
  commands: [
    'inspect --reader wdf|bcf|sentinel2 --input FILE [--verbose]',
    'plan --reader wdf|bcf|sentinel2 --input FILE --request REQUEST.json',
    'run --reader wdf|bcf|sentinel2 --input FILE --plan PLAN.json --output NEW_DIRECTORY [--embed-subset]',
    'verify --bundle DIRECTORY --mode integrity|subset',
    'verify --bundle DIRECTORY --mode original --reader wdf|bcf|sentinel2 --input FILE',
  ],
  limits: 'Add --limits LIMITS.json to set source budgets when opening a reader.',
}

const string = { type: 'string' } as const
const flags = {
  reader: string,
  input: string,
  request: string,
  plan: string,
  limits: string,
  output: string,
  bundle: string,
  mode: string,
  verbose: { type: 'boolean' },
  'embed-subset': { type: 'boolean' },
} as const

function argumentsFor(args: string[]) {
  try {
    return parseArgs({ args, options: flags, allowPositionals: true, tokens: true })
  } catch {
    throw invalidInput('Invalid command-line flags. Use --help.')
  }
}

function required(value: string | undefined, name: string) {
  if (!value) throw invalidInput(`Missing --${name}`)
  return value
}

async function command(args: string[], signal: AbortSignal) {
  if (args.length === 1 && args[0] === '--help') return usage
  const { values, positionals, tokens } = argumentsFor(args)
  const [action] = positionals
  if (
    positionals.length !== 1 ||
    (action !== 'inspect' && action !== 'plan' && action !== 'run' && action !== 'verify')
  )
    throw invalidInput('Choose inspect, plan, run or verify. Use --help.')
  const mode = values.mode
  if (action === 'verify' && mode !== 'integrity' && mode !== 'subset' && mode !== 'original')
    throw invalidInput('Choose --mode integrity, subset or original')
  const source = action !== 'verify' || mode === 'original'
  const allowed = new Set(source ? ['reader', 'input', 'limits'] : [])
  const parameters = {
    inspect: ['verbose'],
    plan: ['request'],
    run: ['plan', 'output', 'embed-subset'],
    verify: ['mode', 'bundle'],
  }
  for (const key of parameters[action]) allowed.add(key)
  for (const token of tokens) {
    if (token.kind !== 'option') continue
    if (!allowed.delete(token.name)) throw invalidInput(`Unexpected or duplicate --${token.name}`)
  }
  const files =
    action === 'verify'
      ? await readMeasurementDirectory(required(values.bundle, 'bundle'), { signal })
      : undefined
  if (files && (mode === 'integrity' || mode === 'subset'))
    return verifyMeasurement(files, { mode, signal })
  if (values.reader !== 'wdf' && values.reader !== 'bcf' && values.reader !== 'sentinel2')
    throw invalidInput('Choose --reader wdf, bcf or sentinel2')
  const path = required(values.input, 'input')
  const plan =
    action === 'run' ? await readJobJson(required(values.plan, 'plan'), { signal }) : undefined
  const saved = files ? await openMeasurementBundle(files, { signal }) : undefined
  const recorded = action === 'run' || saved ? savedLimits(saved?.job ?? plan) : undefined
  const limits =
    values.limits === undefined
      ? (recorded ?? resolveMeasurementLimits(undefined))
      : resolveMeasurementLimits(await readJobJson(values.limits, { signal }))
  const request =
    action === 'plan'
      ? parseMeasurementRequest(await readJobJson(required(values.request, 'request'), { signal }))
      : undefined
  const output = action === 'run' ? required(values.output, 'output') : undefined
  const session: MeasurementSession = await openMeasurementFile(values.reader, path, {
    limits,
    verbose: values.verbose === true,
    signal,
  })
  try {
    if (action === 'inspect') return session.inspection
    if (request) return await session.plan(request, { signal })
    if (saved)
      return await verifyOpenedMeasurement(saved, { mode: 'original', source: session, signal })
    if (!output) throw invalidInput('Missing --output')
    const result = await session.run(plan, { embedSubset: values['embed-subset'] === true, signal })
    const bundle = await createMeasurementBundle(result, { signal })
    await writeMeasurementDirectory(output, bundle.files, { signal })
    return { ...bundle.summary, observed: result.observed }
  } finally {
    await session.close()
  }
}

const cancellation = new AbortController()
const stop = () => cancellation.abort()
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
try {
  const result = await command(process.argv.slice(2), cancellation.signal)
  process.stdout.write(`${measurementJson(result)}\n`)
  if ('verified' in result && !result.verified) process.exitCode = 1
} catch (error) {
  const aborted = cancellation.signal.aborted
  const code = aborted ? 'ABORTED' : error instanceof ImageError ? error.code : 'IO_ERROR'
  const message = aborted
    ? 'Measurement cancelled'
    : error instanceof ImageError
      ? error.message
      : 'Cannot read or write the requested measurement files'
  // Node filesystem exceptions include absolute paths. Do not dump the exception,
  // the command line, a stack or an unbounded user-supplied string.
  process.stderr.write(
    `${JSON.stringify({ schemaVersion: 1, error: { code, message: message.slice(0, 512) } })}\n`,
  )
  process.exitCode = aborted ? 130 : 1
} finally {
  process.off('SIGINT', stop)
  process.off('SIGTERM', stop)
}

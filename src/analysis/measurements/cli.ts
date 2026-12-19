#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { ImageError, invalidInput, unsupportedOperation } from '../../errors.ts'
import { openMeasurementBundle } from './bundle.ts'
import { readJobJson } from './directory.ts'
import {
  createMeasurementBundle,
  type MeasurementSession,
  measurementCosts,
  parseMeasurementRequest,
  verifyMeasurement,
} from './index.ts'
import { openMeasurementFile, readMeasurementDirectory, writeMeasurementDirectory } from './node.ts'
import { measurementJson } from './request.ts'
import { resolveMeasurementLimits, savedLimits } from './source.ts'
import { verifyOpenedMeasurement } from './verify.ts'

const sourceFlags = '--reader wdf|bcf|envi|sentinel2 --input FILE [--limits LIMITS.json]'
const exampleInput = '--reader wdf --input raman.wdf'
const usage = {
  inspect: {
    commands: [`inspect ${sourceFlags} [--verbose]`],
    examples: [`purejsimage inspect ${exampleInput} --verbose`],
    result: 'Check datasets, calibration, raw reads, missing companions and available operations.',
  },
  plan: {
    commands: [`plan ${sourceFlags} --request REQUEST.json`],
    examples: [
      `purejsimage plan ${exampleInput} --request raman.json > job.json 2> diagnostic.json`,
    ],
    result:
      'On success review the region, channels, read budgets and both identity passes in job.json. On failure read diagnostic.json. The plan file will be empty.',
  },
  run: {
    commands: [`run ${sourceFlags} --plan PLAN.json --output NEW_DIRECTORY [--embed-subset]`],
    examples: [`purejsimage run ${exampleInput} --plan job.json --output result --embed-subset`],
    result: 'Create a new result directory. Add --embed-subset to include selected native samples.',
  },
  verify: {
    commands: [
      'verify --bundle DIRECTORY --mode integrity|subset',
      `verify --bundle DIRECTORY --mode original ${sourceFlags}`,
    ],
    examples: [
      'purejsimage verify --bundle result --mode integrity',
      'purejsimage verify --bundle result --mode subset',
      `purejsimage verify --bundle result --mode original ${exampleInput}`,
    ],
    result:
      'Check saved files, recompute embedded samples or compare with the original acquisition.',
  },
}

function help(action?: keyof typeof usage) {
  const entries = action ? [usage[action]] : Object.values(usage)
  return {
    schemaVersion: 1,
    commands: entries.flatMap((entry) => entry.commands),
    examples: entries.flatMap((entry) => entry.examples),
    result: action ? usage[action].result : 'Use purejsimage COMMAND --help for details.',
    readers:
      'Select the reader explicitly. Open an ENVI .hdr beside its data file or Sentinel-2 MTD_MSIL2A.xml with its SAFE companions.',
    limits:
      'Use --limits for a JSON object of positive integers. Run and original replay restore the saved limits. To change them, plan again.',
    defaults: resolveMeasurementLimits(undefined),
    output:
      'Read one JSON result on stdout. Errors use JSON on stderr. A comparison that differs returns verified=false on stdout.',
    exitCodes: { success: 0, errorOrMismatch: 1, cancelled: 130 },
  }
}

const string = { type: 'string' } as const
const flags = {
  help: { type: 'boolean', short: 'h' },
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
  const { values, positionals, tokens } = argumentsFor(args)
  if (values.help && args.length === 1) return help()
  const [action] = positionals
  if (
    positionals.length !== 1 ||
    (action !== 'inspect' && action !== 'plan' && action !== 'run' && action !== 'verify')
  )
    throw invalidInput('Choose inspect, plan, run or verify. Use --help.')
  if (values.help) {
    if (args.length !== 2) throw invalidInput('Use COMMAND --help without other flags.')
    return help(action)
  }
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
  if (
    values.reader !== 'wdf' &&
    values.reader !== 'bcf' &&
    values.reader !== 'envi' &&
    values.reader !== 'sentinel2'
  )
    throw invalidInput('Choose --reader wdf, bcf, envi or sentinel2')
  const path = required(values.input, 'input')
  const plan =
    action === 'run' ? await readJobJson(required(values.plan, 'plan'), { signal }) : undefined
  const saved = files ? await openMeasurementBundle(files, { signal }) : undefined
  if (saved?.replayIssue) throw unsupportedOperation(saved.replayIssue)
  const recorded = action === 'run' || saved ? savedLimits(saved?.job ?? plan) : undefined
  const limits =
    values.limits === undefined
      ? (recorded ?? resolveMeasurementLimits(undefined))
      : resolveMeasurementLimits(await readJobJson(values.limits, { signal }))
  if (recorded && measurementJson(limits) !== measurementJson(recorded))
    throw invalidInput('Limits differ from the saved job. Plan again to change the budgets.')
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
    return {
      ...bundle.summary,
      observed: result.observed,
      costs: measurementCosts(result, bundle.files),
    }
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
  const json = 'commands' in result ? JSON.stringify(result, null, 2) : measurementJson(result)
  process.stdout.write(`${json}\n`)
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

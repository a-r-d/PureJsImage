import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFile, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import packageJson from '../package.json' with { type: 'json' }
import { measurementBuild } from '../src/analysis/measurements/build-id.generated.ts'

// Test the literal commands from /cli/ without executing shell code from Markdown.
export async function checkMeasurementCli(tarball: string) {
  assert.equal(measurementBuild.packageVersion, packageJson.version)
  const root = resolve(import.meta.dirname, '..')
  const guide = (await readFile(join(root, 'docs/measurement-cli.md'), 'utf8')).replace(
    / \\\r?\n +/gu,
    ' ',
  )
  const cwd = await mkdtemp(join(tmpdir(), 'purejsimage CLI consumer '))
  try {
    const filename = `purejsimage-${packageJson.version}.tgz`
    await copyFile(tarball, join(cwd, filename))
    await copyFile(
      join(root, 'tests/fixtures/scientific-containers/raman.wdf'),
      join(cwd, 'raman.wdf'),
    )
    await copyFile(join(root, 'examples/verified-measurements/raman.json'), join(cwd, 'raman.json'))
    await writeFile(join(cwd, 'package.json'), '{"private":true,"type":"module"}\n')
    const npm = (args: string[], status = 0) => {
      const line = [
        'npm',
        ...args.map((arg) => (arg.includes(' ') ? JSON.stringify(arg) : arg)),
      ].join(' ')
      assert.ok(guide.includes(line), `Missing CLI example in the guide: ${line}`)
      const run = spawnSync('npm', args, {
        cwd,
        encoding: 'utf8',
        timeout: 30_000,
        env: {
          ...process.env,
          npm_config_cache: join(cwd, 'empty-cache'),
          npm_config_dry_run: 'false',
          npm_config_offline: 'true',
          npm_config_update_notifier: 'false',
        },
      })
      if (run.error) throw run.error
      assert.equal(run.status, status, `${line}\n${run.stdout}${run.stderr}`)
      if (status === 0) return run.stdout
      assert.equal(run.stdout, '')
      return run.stderr
    }
    npm(['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', `./${filename}`])
    if (process.platform !== 'win32')
      assert.equal(
        await realpath(join(cwd, 'node_modules/.bin/purejsimage')),
        await realpath(join(cwd, 'node_modules/purejsimage', packageJson.bin.purejsimage)),
      )
    const cli = (args: string[], status = 0) =>
      npm(['exec', '--offline', '--yes=false', '--', 'purejsimage', ...args], status)
    const check = (text: string, expected: unknown) => {
      const result: unknown = JSON.parse(text)
      assert.partialDeepStrictEqual(result, expected)
    }
    check(cli(['--help']), { schemaVersion: 1 })
    const input = ['--reader', 'wdf', '--input', 'raman.wdf']
    check(cli(['inspect', ...input]), { sourceBytes: 920 })
    const plan = ['plan', ...input, '--request', 'raman.json']
    const job = cli(plan)
    check(job, { output: { shape: [7, 2, 2] } })
    await writeFile(join(cwd, 'job.json'), job)
    const output = 'Raman result'
    const result = cli([
      'run',
      ...input,
      '--plan',
      'job.json',
      '--output',
      output,
      '--embed-subset',
    ])
    check(result, {
      products: [{ name: 'ratio', valid: 4, invalid: 0, minimum: 3, maximum: 3 }],
      costs: { logical: { total: { bytes: 3592, reads: 38 } } },
    })
    for (const mode of ['integrity', 'subset', 'original']) {
      const args = ['verify', '--bundle', output, '--mode', mode]
      if (mode === 'original') args.push(...input)
      check(cli(args), {
        mode,
        verified: true,
        producer: measurementBuild,
        verifier: measurementBuild,
      })
    }
    await writeFile(join(cwd, 'tiny.json'), '{"maxExecutionBytes":1}\n')
    check(cli([...plan, '--limits', 'tiny.json'], 1), {
      schemaVersion: 1,
      error: { code: 'LIMIT_EXCEEDED' },
    })
    console.log(`Verified the installed CLI and offline guide on Node ${process.versions.node}`)
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  const tarball = process.argv[2]
  if (!tarball || process.argv.length !== 3)
    throw new Error('Usage: node scripts/check-measurement-cli.ts path/to/purejsimage.tgz')
  await checkMeasurementCli(tarball)
}

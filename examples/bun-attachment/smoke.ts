import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFile, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'

const cwd = await mkdtemp(join(tmpdir(), 'jpeg-limit-'))
const binary = join(cwd, 'jpeg-limit')
const photo = new URL(
  '../../docs-astro/public/assets/readme/whole-slide-viewer.jpg',
  import.meta.url,
)
const run = (input: string, limit: string) => {
  const result = spawnSync(binary, [input, limit], { cwd, timeout: 30_000 })
  if (result.error) throw result.error
  assert.equal(result.signal, null)
  return result
}

try {
  const version = execFileSync('bun', ['--version'], { encoding: 'utf8' }).trim()
  execFileSync('bun', ['build', '--compile', 'cli.ts', '--outfile', binary], {
    cwd: import.meta.dirname,
    stdio: 'inherit',
  })
  console.log('Bun', version, process.platform, process.arch, (await stat(binary)).size, 'bytes')
  await copyFile(photo, join(cwd, 'input.jpg'))
  await writeFile(join(cwd, 'broken.jpg'), Uint8Array.of(0xff, 0xd8, 0xff))
  const { stdout, stderr, status } = run('input.jpg', '100000')
  assert.equal(status, 0, stderr.toString())
  assert(stdout.length > 0 && stdout.length <= 100_000)
  const jpeg = sharp(stdout)
  assert.equal((await jpeg.metadata()).format, 'jpeg')
  const { info } = await jpeg.raw().toBuffer({ resolveWithObject: true })
  assert(info.width > 0 && info.width <= 1600 && info.height > 0 && info.height <= 1600)
  console.log('JPEG', info.width, info.height, stdout.length, 'bytes')

  for (const [input, limit] of [
    ['input.jpg', '500'],
    ['broken.jpg', '100000'],
    ['input.jpg', '-1'],
  ] as const) {
    const result = run(input, limit)
    assert.notEqual(result.status, 0)
    assert(result.stderr.toString().trim().length > 0)
    assert.equal(result.stdout.length, 0)
    console.log(input, limit, result.stderr.toString().trim())
  }
} finally {
  await rm(cwd, { recursive: true, force: true })
}

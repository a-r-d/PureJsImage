import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { expect, it, vi } from 'vitest'
import { compareDecoded, damagedCopies, release, startCase } from './error-handling-cases.ts'

it('produces repeatable, independent whole-file edits', () => {
  const seed = Buffer.alloc(64, 42)
  const generate = () => Array.from(damagedCopies('repeatability', seed, 8))
  const cases = generate()
  expect(generate()).toEqual(cases)
  for (const [i, { input }] of cases.entries()) {
    if (i < 6) {
      const changed = input.filter((value) => value !== 42)
      if (i < 4) {
        expect(changed).toHaveLength(1)
        const difference = (changed[0] ?? 0) ^ 42
        expect(difference & (difference - 1)).toBe(0)
      } else {
        expect(changed.length).toBeGreaterThan(1)
      }
    } else if (i === 6) {
      expect(input.length).toBeGreaterThan(seed.length)
    } else {
      expect(input.length).toBeLessThan(seed.length)
    }
    input.fill(0)
  }
  expect(seed).toEqual(Buffer.alloc(64, 42))
})

it('saves the input and diagnostic when decoded pixels disagree', async () => {
  const directory = await mkdtemp(join(process.cwd(), '.pixel-comparison-'))
  vi.stubEnv('PUREJSIMAGE_FUZZ_CRASH_DIR', directory)
  try {
    const input = Uint8Array.of(1, 2, 3)
    startCase('synthetic comparison')
    await expect(compareDecoded(input, 'test', 'a', 'b')).rejects.toThrow()
    const seed = Number(process.env.PUREJSIMAGE_FUZZ_SEED ?? 0x5eed_2026)
    const base = join(directory, `test-seed-${seed}-synthetic-comparison`)
    expect(await readFile(`${base}.bin`)).toEqual(Buffer.from(input))
    expect(JSON.parse(await readFile(`${base}.json`, 'utf8'))).toMatchObject({
      name: 'AssertionError',
    })
  } finally {
    vi.unstubAllEnvs()
    await rm(directory, { recursive: true, force: true })
  }
})

// A decoder stuck in synchronous TypeScript or WASM cannot service its own timeout.
async function run(workerFile: string, args: string[] = []): Promise<void> {
  const worker = new Worker(new URL(workerFile, import.meta.url), { argv: args, execArgv: [] })
  try {
    await new Promise<void>((resolve, reject) => {
      let current = 'worker startup'
      const timer = setTimeout(() => reject(new Error(`Timed out during ${current}`)), 15_000)
      worker.on('message', (label: unknown) => {
        if (typeof label === 'string') {
          current = label
          timer.refresh()
        } else if (
          label &&
          typeof label === 'object' &&
          'summary' in label &&
          typeof label.summary === 'string'
        ) {
          console.info(label.summary)
        }
      })
      worker.once('error', reject)
      worker.once('exit', (code) => {
        clearTimeout(timer)
        if (code === 0) resolve()
        else reject(new Error(`Worker exited with status ${code} during ${current}`))
      })
    })
  } finally {
    await worker.terminate()
  }
}

it.each(['scalar', 'simd'])(
  'checks AVIF file damage with the %s WASM build',
  async (variant) => run('./avif-error-worker.ts', [variant]),
  release ? 3_300_000 : 60_000,
)

it(
  'checks font file damage through loading and text rendering',
  async () => {
    await run('./font-error-worker.ts')
  },
  release ? 3_300_000 : 60_000,
)

it(
  'checks astronomy file damage through headers and lazy data reads',
  async () => {
    await run('./astronomy-error-worker.ts')
  },
  release ? 3_300_000 : 60_000,
)

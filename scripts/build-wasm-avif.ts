import { spawnSync } from 'node:child_process'
import { copyFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

const cargo = (() => {
  if (process.env.CARGO) return process.env.CARGO
  const probe = spawnSync('cargo', ['--version'], { stdio: 'ignore' })
  return probe.status === 0 ? 'cargo' : join(homedir(), '.cargo', 'bin', 'cargo')
})()

const manifest = 'wasm/avif-decoder/Cargo.toml'
const output =
  'wasm/avif-decoder/target/wasm32-unknown-unknown/release/purejsimage_avif_decoder.wasm'
const build = async (name: string, flags: string) => {
  const result = spawnSync(
    cargo,
    ['build', '--manifest-path', manifest, '--target', 'wasm32-unknown-unknown', '--release'],
    {
      stdio: 'inherit',
      env: { ...process.env, RUSTFLAGS: flags },
    },
  )
  if (result.error) throw result.error
  if (result.status !== 0)
    throw new Error(`Rust AVIF WASM build exited with status ${result.status}`)
  await copyFile(output, `src/accelerator-entries/${name}.wasm`)
}
const flags = '-C link-arg=-zstack-size=131072 -C link-arg=--export-memory'
await build('avif-decoder', flags)
await build('avif-decoder-simd', `${flags} -C target-feature=+simd128`)

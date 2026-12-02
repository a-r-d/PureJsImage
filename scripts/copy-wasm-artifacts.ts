import { copyFile, mkdir } from 'node:fs/promises'

const outputDirectory = 'dist/accelerator-entries'
await mkdir(outputDirectory, { recursive: true })
await copyFile('src/accelerator-entries/jpeg-decoder.wasm', `${outputDirectory}/jpeg-decoder.wasm`)
await copyFile(
  'src/accelerator-entries/jpeg-decoder-simd.wasm',
  `${outputDirectory}/jpeg-decoder-simd.wasm`,
)
await copyFile('src/accelerator-entries/jpeg-encoder.wasm', `${outputDirectory}/jpeg-encoder.wasm`)
await copyFile(
  'src/accelerator-entries/jpeg-encoder-simd.wasm',
  `${outputDirectory}/jpeg-encoder-simd.wasm`,
)
await copyFile('src/accelerator-entries/png-codec.wasm', `${outputDirectory}/png-codec.wasm`)
await copyFile(
  'src/accelerator-entries/png-codec-simd.wasm',
  `${outputDirectory}/png-codec-simd.wasm`,
)
await copyFile('src/accelerator-entries/webp-codec.wasm', `${outputDirectory}/webp-codec.wasm`)
await copyFile(
  'src/accelerator-entries/webp-codec-simd.wasm',
  `${outputDirectory}/webp-codec-simd.wasm`,
)
for (const name of [
  'resize.wasm',
  'resize-simd.wasm',
  'avif-decoder.wasm',
  'avif-decoder-simd.wasm',
]) {
  await copyFile(`src/accelerator-entries/${name}`, `${outputDirectory}/${name}`)
}

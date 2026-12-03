// Build-time only. Both decoders use the same normative default probabilities.
import { writeFileSync } from 'node:fs'
import { coefficientQ0Defaults } from '../../src/codecs/av1-coeff-q0.ts'
import { coefficientQ1Defaults, coefficientQ3Defaults } from '../../src/codecs/av1-coeff-q1-q3.ts'
import { coefficientQ2Defaults } from '../../src/codecs/av1-coeff-q2.ts'

const groups = {
  EOB: ['eob4', 'eob4x8', 'eob8', 'eob8x16', 'eob16', 'eob16x32', 'eob32'],
  EXTRA: ['extra4', 'extra8', 'extra16', 'extra32', 'extra64'],
  BASE_EOB: ['baseEob4', 'baseEob8', 'baseEob16', 'baseEob32', 'baseEob64'],
  BASE: ['base4', 'base8', 'base16', 'base32', 'base64'],
  RANGE: ['range4', 'range8', 'range16', 'range32'],
} as const
const defaults = [
  coefficientQ0Defaults,
  coefficientQ1Defaults,
  coefficientQ2Defaults,
  coefficientQ3Defaults,
]
const tables: number[][] = []
const definitions: string[] = []
for (const [q, values] of defaults.entries()) {
  const table: number[] = []
  for (const [name, keys] of Object.entries(groups)) {
    const layouts: string[] = []
    for (const key of keys) {
      const offset = table.length
      const planes = values[key]
      for (const plane of planes) table.push(...plane.flat())
      const contexts = typeof planes[0][0] === 'number' ? 1 : planes[0].length
      const length = (table.length - offset) / (2 * contexts)
      layouts.push(`Bank { offset: ${offset}, contexts: ${contexts}, length: ${length} }`)
    }
    const definition = `const ${name}: [Bank; ${keys.length}] = [${layouts.join(',')}];`
    if (q === 0) definitions.push(definition)
    else if (!definitions.includes(definition))
      throw new Error('Inconsistent coefficient CDF layout')
  }
  tables.push(table)
}
const output = process.argv[2]
if (!output) throw new Error('Missing generated Rust table path')
writeFileSync(
  output,
  definitions.join('\n') +
    `\nconst CDF_WORDS: usize = ${tables[0]?.length};\nstatic DEFAULTS: [[u16; CDF_WORDS]; 4] = ${JSON.stringify(tables)};\n`,
)

// Share the 8-bit and 10-bit quantizers with the reference decoder.
// Matrix weights use its
// [column, row] order and are shared by transforms with the same coded extent.
const { av1AcQuantizers, av1DcQuantizers } = await import('../../src/codecs/av1-quant.ts')
const { tileMatrixShapes } = await import('../../src/accelerator-entries/wasm-avif-tiles.ts')
const { dirname, join } = await import('node:path')
let offset = 0
const offsets = tileMatrixShapes.map(([w, h]) => {
  const arm = `(${w}, ${h}) => ${offset},`
  offset += w * h
  return arm
})
const dir = dirname(output)
writeFileSync(
  join(dir, 'quantizers.rs'),
  [
    `const AC: [i32;256] = [${av1AcQuantizers[0]}];`,
    `const DC: [i32;256] = [${av1DcQuantizers[0]}];`,
    `const AC10: [i32;256] = [${av1AcQuantizers[1]}];`,
    `const DC10: [i32;256] = [${av1DcQuantizers[1]}];`,
    `const COS: [i32;256] = [${Array.from({ length: 256 }, (_, x) => Math.round(4096 * Math.cos((Math.PI * x) / 128)))}];`,
    `const MATRIX_SIZE: usize = ${offset};`,
    `fn matrix_offset(w:usize,h:usize)->Decode<usize> { Ok(match (w,h) { ${offsets.join('\n')} _=>return Err(()) }) }`,
  ].join('\n'),
)

const { paletteYModeDefaults, paletteUvModeDefaults, paletteSizeDefaults, colorMapDefaults } =
  await import('../../src/codecs/av1-palette-cdfs.ts')
const colorMaps = colorMapDefaults.map((plane) =>
  plane.map((size) => size.map((cdf) => [...cdf, ...Array<number>(9 - cdf.length).fill(0)])),
)
writeFileSync(
  join(dir, 'palette_tables.rs'),
  [
    `const Y_MODE: [[[u16;3];3];7] = ${JSON.stringify(paletteYModeDefaults)};`,
    `const UV_MODE: [[u16;3];2] = ${JSON.stringify(paletteUvModeDefaults)};`,
    `const SIZES: [[[u16;8];7];2] = ${JSON.stringify(paletteSizeDefaults)};`,
    `const MAPS: [[[[u16;9];5];7];2] = ${JSON.stringify(colorMaps)};`,
  ].join('\n'),
)

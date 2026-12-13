/**
 * Untimed audit of private work. Only instrument disposable copies. No counters
 * or Node imports enter the portable library, including in timed comparisons.
 */
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'

const temp = mkdtempSync(join(tmpdir(), 'jpegxl-audit-'))
try {
  const copies = process.argv.slice(2).map((source, i) => {
    const dir = join(temp, `${i}-${basename(source)}`)
    cpSync(join(source, 'src'), join(dir, 'src'), { recursive: true })
    cpSync(join(source, 'package.json'), join(dir, 'package.json'))
    const modules = join(dir, 'src/codecs')
    writeFileSync(
      join(modules, 'audit.ts'),
      `
 export const counts={filters:0,requests:0,misses:0,raw:0,correlated:0,candidates:0,writes:0}
 `,
    )
    function instrument(file: string, changes: readonly [string, string][]) {
      const path = join(modules, `jpegxl-${file}.ts`)
      let text = readFileSync(path, 'utf8')
      for (const [marker, code] of changes) {
        if (text.split(marker).length !== 2)
          throw new Error(`Expected exactly one ${marker} in ${path}`)
        text = text.replace(marker, code)
      }
      writeFileSync(path, `import { counts } from './audit.ts'\n${text}`)
    }
    instrument('libjxl-transforms', [
      ['const left = bx * 8 - 2,', 'counts.filters++\nconst left = bx * 8 - 2,'],
      ['if (!present[index]) {', 'counts.requests++\nif (!present[index]) {counts.misses++'],
    ])
    const old = readFileSync(join(modules, 'jpegxl-vardct-encode.ts'), 'utf8').includes(
      'readBlock: (x, y, correlated)',
    )
    const read = old ? 'readBlock: (x, y, correlated) => {' : 'readBlock: (x, y) => {'
    instrument('vardct-encode', [
      [
        read,
        read + (old ? 'if(correlated)counts.correlated++;else counts.raw++;' : 'counts.raw++;'),
      ],
    ])
    instrument('libjxl-strategy', [
      [
        'const quantizer = jpegXlLibjxlTransformQuantization(',
        'counts.candidates++\nconst quantizer = jpegXlLibjxlTransformQuantization(',
      ],
      ['const size = bw * bh * 64,', 'counts.writes++\nconst size = bw * bh * 64,'],
      [
        'let restoredGroup = -1',
        `console.error(JSON.stringify({...counts,peak:memory.peakBytes,layout:createHash('sha256').update(strategies).update(first).update(q).digest('hex'),offsets:packedGroups.map(g=>createHash('sha256').update(g.offsets).digest('hex'))}))
 let restoredGroup = -1`,
      ],
      [
        'const largestTransform = 1024',
        "import {createHash} from 'node:crypto'\nconst largestTransform = 1024",
      ],
    ])
    return dir
  })
  execFileSync(process.execPath, ['benchmark/jpegxl/run-selector.ts', 'cold', ...copies], {
    stdio: 'inherit',
  })
} finally {
  rmSync(temp, { recursive: true, force: true })
}

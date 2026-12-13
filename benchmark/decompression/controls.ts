/** Assemble isolated controls in the experiment directory. Never edit a checkout. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(process.argv[2] ?? '.')
for (const [name, rev] of [
  ['base', 'a2f3d592'],
  ['candidate', '4d011ef8'],
] as const) {
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', resolve(root, name), ...args], { encoding: 'utf8' }).trim()
  assert.equal(git('rev-parse', 'HEAD'), git('rev-parse', rev))
  assert.equal(git('status', '--porcelain', '--', 'src', 'package.json'), '')
  console.log(name, git('rev-parse', 'HEAD'), git('rev-parse', 'HEAD:src'))
}
const source = (name: string, file: string) => resolve(root, name, 'src', file)
const read = (name: string, file: string) => readFileSync(source(name, file), 'utf8')
const put = (name: string, file: string, text: string) => writeFileSync(source(name, file), text)
function replace(s: string, from: string, to: string) {
  assert.equal(s.split(from).length, 2, from)
  return s.replace(from, to)
}
const prefix = 'compression/zstd/'
const huff = `${prefix}huffman.ts`,
  decode = `${prefix}decode.ts`,
  hash = `${prefix}xxhash64.ts`
const lz = 'compression/lz4/block.ts',
  match = 'compression/copy-match.ts'
for (const name of [
  'table',
  'huff',
  'bits',
  'states',
  'copies',
  'reserve',
  'period',
  'bulk',
  'shuffle',
  'view',
  'round',
  'split',
]) {
  mkdirSync(resolve(root, name))
  for (const f of [
    'src/compression',
    'src/errors.ts',
    'src/abort.ts',
    'src/zarr/blosc.ts',
    'package.json',
  ])
    cpSync(resolve(root, 'base', f), resolve(root, name, f), { recursive: true })
  const adopt = (file: string) => put(name, file, read('candidate', file))
  switch (name) {
    case 'table': {
      // Keep the original per-symbol reader to separate packing from refill.
      const original = read('base', huff)
      const packed = read('candidate', huff)
      const before = packed.slice(0, packed.indexOf('  if (start < 0 || end <= start'))
      const after = original.slice(original.indexOf('  const reader = new ReverseBitReader'))
      put(
        name,
        huff,
        "import { ReverseBitReader } from './bitstream.ts'\n" +
          before +
          replace(after, 'entry === undefined', '!entry')
            .replace('entry.bits', 'entry >>> 8')
            .replace('entry.symbol', 'entry & 255'),
      )
      break
    }
    case 'huff':
      adopt(huff)
      break
    case 'bits':
      adopt(`${prefix}bitstream.ts`)
      break
    case 'states':
      put(
        name,
        decode,
        execFileSync('git', ['show', `0b718ce2:src/${decode}`], { encoding: 'utf8' }),
      )
      break
    case 'copies': {
      adopt(match)
      const a = read('base', decode),
        b = read('candidate', decode)
      const output = (s: string) => s.slice(s.indexOf('  append(data:'), s.indexOf('  view(start'))
      put(
        name,
        decode,
        `import { copyMatch } from '../copy-match.ts'\n${replace(a, output(a), output(b))}`,
      )
      break
    }
    case 'reserve':
    case 'period':
    case 'bulk': {
      adopt(lz)
      const code = read('candidate', match)
      put(
        name,
        match,
        name === 'reserve'
          ? code.slice(0, code.indexOf('  if (count')) +
              'for (let i=0;i<count;i++) buffer[written+i]=buffer[written+i-offset]??0\n}\n'
          : name === 'period'
            ? replace(code, 'count < 32', 'count < 32 || count <= offset')
            : code,
      )
      break
    }
    case 'shuffle':
      adopt('zarr/blosc.ts')
      break
    case 'view': {
      const s = replace(
        read('base', hash),
        '  let offset = 0',
        '  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)\n  let offset = 0',
      )
      put(
        name,
        hash,
        s.replace(/read64Le\(data, (offset(?: \+ \d+)?)\)/g, 'view.getBigUint64($1, true)'),
      )
      break
    }
    case 'round': {
      const s = read('candidate', hash)
      put(
        name,
        hash,
        s.slice(0, s.indexOf('// Split both')) +
          s
            .slice(s.indexOf('const bulkLanes'))
            .replace('highWord(x, p2, acc)', 'Math.round((x * p2 + acc - a) / 4294967296)')
            .replace('highWord(u, p1, 0)', 'Math.round((u * p1 - result) / 4294967296)'),
      )
      break
    }
    case 'split':
      adopt(hash)
      break
  }
}

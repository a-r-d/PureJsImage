import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  maxZipBytes,
  maxZipEntries,
  readZip,
  storeZip,
} from '../docs-astro/src/scripts/measurements/archive.ts'

const sequence = new TextEncoder().encode('123456789')

describe('measurement lab ZIP transport', () => {
  it('matches a ZIP_STORED file written by Python zipfile and its CRC-32', () => {
    // z.writestr(ZipInfo('sample/test.bin'), b'123456789') using default attributes.
    const python = Buffer.from(
      '504b0304140000000000000021002639f4cb09000000090000000f00000073616d706c652f746573742e62696e313233343536373839504b01021403140000000000000021002639f4cb09000000090000000f000000000000000000000080010000000073616d706c652f746573742e62696e504b050600000000010001003d000000360000000000',
      'hex',
    )
    const files = readZip(new Uint8Array(python))
    expect(files.size).toBe(1)
    expect(files.get('sample/test.bin')).toEqual(sequence)
    const stored = storeZip(files)
    expect(new DataView(stored.buffer).getUint32(14, true)).toBe(0xcbf43926)
    // The lab sets the UTF-8 bit and records DOS host attributes.
    python.writeUInt16LE(0x0800, 6)
    python.writeUInt16LE(0x0800, 54 + 8)
    python.writeUInt16LE(20, 54 + 4)
    python.writeUInt32LE(0, 54 + 38)
    expect(stored).toEqual(new Uint8Array(python))
  })

  it('preserves byte-exact results and nested Zarr dot files from a nonzero byte offset', () => {
    const root = 'tests/fixtures/measurement-v1/raman-embedded'
    const files = new Map<string, Uint8Array>()
    for (const name of readdirSync(root))
      files.set(name, new Uint8Array(readFileSync(`${root}/${name}`)))
    for (const path of ['.zgroup', '.zattrs', '0/.zarray', '0/2.0.0.0', 'résumé/sidecar.json']) {
      files.set(path, sequence)
    }
    files.set('empty-file', new Uint8Array())
    const stored = storeZip(files)
    expect(storeZip(new Map([...files].reverse()))).toEqual(stored)
    const padded = new Uint8Array(stored.length + 18)
    padded.set(stored, 9)
    expect(readZip(padded.subarray(9, -9))).toEqual(files)
  })

  it('rejects incomplete and out-of-profile archives before reading file contents', () => {
    const zip = storeZip(new Map([['foo', sequence]]))
    const central = 30 + 3 + 9
    const end = central + 46 + 3
    for (let size = 0; size < zip.length; size++)
      expect(() => readZip(zip.subarray(0, size))).toThrow()
    for (const at of [
      0,
      6,
      8,
      14,
      18,
      22,
      26,
      28,
      30,
      33,
      central,
      central + 8,
      central + 10,
      central + 20,
      central + 24,
      central + 28,
      central + 30,
      central + 32,
      central + 34,
      central + 42,
      central + 46,
      end,
      end + 4,
      end + 8,
      end + 10,
      end + 12,
      end + 16,
      end + 20,
    ]) {
      const changed = zip.slice()
      changed[at] = (changed[at] ?? 0) ^ 0x01
      expect(() => readZip(changed), `changed byte ${at}`).toThrow()
    }
    const link = zip.slice()
    new DataView(link.buffer).setUint32(central + 38, 0xa0000000, true)
    expect(() => readZip(link)).toThrow(/regular/)
    const invalid = zip.slice()
    invalid[30] = invalid[central + 46] = 255
    expect(() => readZip(invalid)).toThrow()
  })

  it('rejects ambiguous names, duplicates and file-directory conflicts on write and read', () => {
    for (const name of [
      '',
      '.',
      '..',
      '../root',
      '/path',
      'C:/raw',
      'a\\b',
      'a//b',
      'b/',
      'a\0',
      'CON.csv',
      'a/b .',
      'e\u0301',
      'x'.repeat(513),
      'µ'.repeat(257),
      '\ud800',
    ]) {
      expect(() => storeZip(new Map([[name, sequence]])), name).toThrow()
    }
    for (const names of [
      ['a', 'a/b'],
      ['a/b', 'a'],
      ['X', 'x'],
    ]) {
      expect(() => storeZip(new Map(names.map((name) => [name, sequence])))).toThrow()
    }
    const zip = storeZip(
      new Map([
        ['foo', sequence],
        ['bar', sequence],
      ]),
    )
    // Match both local and central records to exercise the path checks.
    for (const badName of ['bar', 'BAR', '../', 'a/b']) {
      const replaced = zip.slice()
      for (const at of [42 + 30, 84 + 49 + 46]) {
        replaced.set(new TextEncoder().encode(badName), at)
      }
      if (badName === 'a/b') expect(readZip(replaced).has(badName)).toBe(true)
      else expect(() => readZip(replaced)).toThrow()
    }
  })

  it('bounds entry count and complete size including both copies of each file name', () => {
    expect(() => storeZip(new Map())).toThrow()
    const names = new Map<string, Uint8Array>()
    for (let i = 0; i <= maxZipEntries; i++) names.set(String(i), sequence)
    expect(() => storeZip(names)).toThrow()
    const block = new Uint8Array(maxZipBytes / 64)
    const payloads = new Map<string, Uint8Array>()
    for (let i = 0; i < 64; i++) payloads.set(String(i), block)
    expect(() => storeZip(payloads)).toThrow(/64 MiB/)
  })
})

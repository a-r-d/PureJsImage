import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { describe, expect, it, vi } from 'vitest'
import { openFits } from '../src/scientific/readers/fits.ts'
import { MemorySource } from '../src/source.ts'

// Synthetic tables written, reopened and verified by astropy.io.fits 8.0.3.
// Expected cells below use its values in FITS storage order. Undefined cells map to null.
const oracle = await readFile(new URL('./fixtures/fits/tables.fits', import.meta.url))

type Cards = Readonly<Record<string, string | number | bigint | boolean>>
const header = (cards: Cards): string => {
  let text = ''
  for (const [key, value] of Object.entries(cards)) {
    const raw =
      typeof value === 'string'
        ? `'${value}'`
        : typeof value === 'boolean'
          ? value
            ? 'T'
            : 'F'
          : String(value)
    text += `${key.padEnd(8)}= ${raw}`.padEnd(80)
  }
  return `${text}END`.padEnd(2880)
}

const makeTable = (
  kind: 'TABLE' | 'BINTABLE',
  width: number,
  rows: number,
  cards: Cards,
  data: Uint8Array,
): Uint8Array => {
  const primary = header({ SIMPLE: true, BITPIX: 8, NAXIS: 0, EXTEND: true })
  const extension = header({
    XTENSION: kind,
    BITPIX: 8,
    NAXIS: 2,
    NAXIS1: width,
    NAXIS2: rows,
    PCOUNT: data.length - width * rows,
    GCOUNT: 1,
    TFIELDS: Object.keys(cards).filter((key) => key.startsWith('TFORM')).length,
    ...cards,
  })
  const bytes = new Uint8Array(5760 + Math.ceil(data.byteLength / 2880) * 2880)
  bytes.set(new TextEncoder().encode(primary + extension))
  bytes.set(data, 5760)
  return bytes
}

describe('FITS table HDUs', () => {
  it('opens the Astropy ASCII table lazily and selects typed rows and columns', async () => {
    expect(createHash('sha256').update(oracle).digest('hex')).toBe(
      'f69a60bfd6c6ac0ab8f36adea58634082ca8bc31b24a8c1b41f7af5ac937e543',
    )
    const doc = await openFits(oracle)
    const before = doc.sourceBytesRead
    const table = await doc.openTable(1)
    expect(doc.sourceBytesRead).toBe(before)
    expect(table).toMatchObject({ kind: 'ascii', rowCount: 3, rowBytes: 45, hdu: { index: 1 } })
    expect(table.columns[2]).toMatchObject({
      name: 'Flux',
      unit: 'Jy',
      index: 2,
      format: 'F7.2',
      byteOffset: 11,
      byteLength: 7,
    })
    expect(await table.readRows({ start: 1, count: 1, columns: ['epoch', 2] })).toEqual([
      [51544.5, 101.25],
    ])
    expect(doc.sourceBytesRead - before).toBe(16 + 7)
    expect(await table.readRows({ count: 3 })).toEqual([
      ['Vega', 11, -1.25, 123, -400000],
      [' Rigel', -42, 101.25, 0.001, 51544.5],
      ['Altair', 0, 0, 0, 0],
    ])
    expect(await table.readColumn('id', { start: 1, count: 2 })).toEqual([-42, 0])
    expect(await table.readRows({ start: 3, count: 0 })).toEqual([])
    await expect(doc.openTable(0)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    await expect(doc.openTable(3)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(doc.openImage(1)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
  })

  it('reads unaligned Astropy binary fields, 64-bit integers, complex pairs, bits and P/Q arrays', async () => {
    const doc = await openFits(oracle)
    const table = await doc.openTable(2)
    expect(table).toMatchObject({ kind: 'binary', rowCount: 3, rowBytes: 117 })
    expect(table.columns[5]).toMatchObject({ format: '4I', dimensions: [2, 2], repeat: 4 })
    expect(table.columns[11]).toMatchObject({
      format: 'QJ(2)',
      descriptor: 'Q',
      code: 'J',
      maxElements: 2,
    })
    const before = doc.sourceBytesRead
    expect(await table.readColumn('Waves', { start: 1, count: 1 })).toEqual([[6, 7]])
    expect(doc.sourceBytesRead - before).toBe(16 + 2 * 4)
    expect(await table.readRows({ count: 1 })).toEqual([
      [
        'Vega',
        9007199254740993n,
        18446744073709551615n,
        true,
        [true, false, true, true, false, false, false, false, false, true],
        [-1, 0, 2, 3],
        -2.25,
        [0.125, 0.25],
        { real: 1.25, imaginary: 2.5 },
        [
          { real: 0, imaginary: 1 },
          { real: 2, imaginary: 0 },
        ],
        [255, 3, 1],
        [-5],
      ],
    ])
    expect(
      await table.readRows({
        start: 1,
        count: 2,
        columns: ['ID', 'OID', 'Quality', 'Signal', 'Pixels', 'Waves'],
      }),
    ).toEqual([
      [-9223372036854775808n, 9223372036854775809n, false, 0.0078125, [], [6, 7]],
      [-1n, 0n, true, null, [7], []],
    ])
    await expect(doc.openImage(2)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
  })

  it('handles ASCII gaps, overlaps, implicit decimals, bare exponents, nulls and exact wide integers', async () => {
    const data = new TextEncoder().encode('!1234-1  NA    9007199254740993    ')
    const bytes = makeTable(
      'TABLE',
      data.length,
      1,
      {
        TFORM1: 'F6.2',
        TBCOL1: 2,
        TSCAL1: 2,
        TZERO1: 1,
        TFORM2: 'I4',
        TBCOL2: 10,
        TNULL2: 'NA',
        TFORM3: 'I16',
        TBCOL3: 16,
        TFORM4: 'I4',
        TBCOL4: 32,
        TFORM5: 'A4',
        TBCOL5: 2,
      },
      data,
    )
    const table = await (await openFits(bytes)).openTable(1)
    expect(await table.readRows({ count: 1 })).toEqual([
      [3.468, null, 9007199254740993n, 0, '1234'],
    ])
  })

  it('applies stored nulls before scaling, including variable-length arrays after a heap gap', async () => {
    const data = new Uint8Array(33)
    const view = new DataView(data.buffer)
    view.setInt16(0, -32768)
    view.setInt16(2, -32767)
    view.setInt32(4, 3)
    view.setInt32(8, 1)
    view.setFloat32(12, 2)
    view.setFloat32(16, -3)
    data.set([0x54, 0x46, 0], 20)
    data.set([1, 255, 3], 30)
    const bytes = makeTable(
      'BINTABLE',
      23,
      1,
      {
        TFORM1: '2I',
        TNULL1: -32768,
        TZERO1: 32768,
        TFORM2: '1PB(3)',
        TNULL2: 255,
        TSCAL2: 0.5,
        TZERO2: 1,
        TFORM3: 'C',
        TSCAL3: 2,
        TZERO3: 3,
        TFORM4: '3L',
        THEAP: 29,
      },
      data,
    )
    const table = await (await openFits(bytes)).openTable(1)
    expect(await table.readRows({ count: 1 })).toEqual([
      [[null, 1], [1.5, null, 2.5], { real: 7, imaginary: -6 }, [true, false, null]],
    ])
  })

  it('retains positional duplicate, unnamed and empty fields and respects TDIM fill', async () => {
    const bytes = makeTable(
      'BINTABLE',
      12,
      1,
      {
        TTYPE1: 'ID',
        TFORM1: '0J',
        TTYPE2: 'id',
        TFORM2: '8A',
        TDIM2: '(3,2)',
        TFORM3: '4B',
        TDIM3: '(2)',
      },
      new Uint8Array([65, 0, 111, 0, 65, 66, 67, 68, 1, 2, 3, 4]),
    )
    const table = await (await openFits(bytes)).openTable(1)
    expect(await table.readRows({ count: 1 })).toEqual([[[], ['A', null], [1, 2]]])
    await expect(table.readColumn('ID', { count: 1 })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    expect(await table.readColumn(1, { count: 1 })).toEqual([['A', null]])
  })

  it('rejects invalid row and column selections and cancellation before I/O', async () => {
    const doc = await openFits(oracle)
    const table = await doc.openTable(2)
    const before = doc.sourceBytesRead
    for (const options of [
      { start: -1, count: 1 },
      { start: 3, count: 1 },
      { count: 0.5 },
      { count: -1 },
      { count: 1, columns: ['missing'] },
      { count: 1, columns: [12] },
    ]) {
      await expect(table.readRows(options)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
    const reason = new Error('cancel table')
    await expect(table.readRows({ count: 1, signal: AbortSignal.abort(reason) })).rejects.toBe(
      reason,
    )
    expect(doc.sourceBytesRead).toBe(before)
  })

  it('batches narrow light curve records and skips unselected data in wide rows', async () => {
    const count = 2000
    const data = new Uint8Array(count * 100)
    const view = new DataView(data.buffer)
    for (let i = 0; i < count; i++) {
      view.setFloat64(i * 100, i + 0.5)
      view.setFloat32(i * 100 + 16, i)
      view.setFloat32(i * 100 + 32, -i)
      view.setInt32(i * 100 + 40, i & 7)
    }
    const lightCurve = makeTable(
      'BINTABLE',
      100,
      count,
      {
        TFORM1: 'D',
        TFORM2: '8B',
        TFORM3: 'E',
        TFORM4: '12B',
        TFORM5: 'E',
        TFORM6: 'J',
        TFORM7: 'J',
        TFORM8: '56B',
      },
      data,
    )
    const narrow = await (await openFits(lightCurve)).openTable(1)
    const read = vi.spyOn(MemorySource.prototype, 'read')
    try {
      const rows = await narrow.readRows({ start: 1, count: 1998, columns: [0, 2, 4, 6] })
      expect(read.mock.calls.length).toBeLessThanOrEqual(4)
      expect(read.mock.calls.every(([, length]) => length <= 65536)).toBe(true)
      expect(read.mock.calls.reduce((n, [, length]) => n + length, 0)).toBe(199800)
      for (let i = 1; i < count - 1; i++) {
        expect(rows[i - 1]).toEqual([i + 0.5, i, -i, i & 7])
      }
    } finally {
      read.mockRestore()
    }

    const wide = await openFits(
      makeTable(
        'BINTABLE',
        4096,
        8,
        {
          TFORM1: 'J',
          TFORM2: '4092B',
        },
        new Uint8Array(4096 * 8),
      ),
    )
    const table = await wide.openTable(1)
    const before = wide.sourceBytesRead
    expect(await table.readColumn(0, { count: 8 })).toEqual([0, 0, 0, 0, 0, 0, 0, 0])
    expect(wide.sourceBytesRead - before).toBe(32)
  })

  it('reports invalid selected cells and unsupported precision without hiding other columns', async () => {
    const data = new Uint8Array(17)
    const view = new DataView(data.buffer)
    view.setBigInt64(0, 9007199254740993n)
    view.setFloat32(8, Number.NaN)
    view.setUint8(16, 1)
    const bytes = makeTable(
      'BINTABLE',
      17,
      1,
      {
        TFORM1: 'K',
        TSCAL1: 0.25,
        TFORM2: 'C',
        TFORM3: 'L',
      },
      data,
    )
    const table = await (await openFits(bytes)).openTable(1)
    await expect(table.readColumn(0, { count: 1 })).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
    expect(await table.readColumn(1, { count: 1 })).toEqual([null])
    await expect(table.readColumn(2, { count: 1 })).rejects.toMatchObject({ code: 'INVALID_INPUT' })

    const ascii = await openFits(
      makeTable('TABLE', 3, 1, { TFORM1: 'F3.1', TBCOL1: 1 }, new TextEncoder().encode('1 2')),
    )
    await expect((await ascii.openTable(1)).readRows({ count: 1 })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
  })

  it('rejects malformed layouts only on opening the table and keeps unsupported formats explicit', async () => {
    const layouts: readonly Cards[] = [
      { TFORM1: '7B' },
      { TFORM1: '9B' },
      { TFORM1: '2PB(1)' },
      { TFORM1: '8B', TDIM1: '(3,3)' },
      { TFORM1: '8B', THEAP: 2 },
      { TFORM1: 'D', TNULL1: 5 },
      { TFORM1: '8A', TSCAL1: 1 },
      { TFORM1: '8B', TFIELDS: 1000 },
    ]
    for (const cards of layouts) {
      const doc = await openFits(makeTable('BINTABLE', 8, 1, cards, new Uint8Array(8)))
      await expect(doc.openTable(1)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
    const ascii = await openFits(
      makeTable('TABLE', 8, 1, { TFORM1: 'A8', TBCOL1: 2 }, new Uint8Array(8)),
    )
    await expect(ascii.openTable(1)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    for (const cards of [{ TFORM1: '8Z' }, { TFORM1: '8B', ZTABLE: true }]) {
      const doc = await openFits(makeTable('BINTABLE', 8, 1, cards, new Uint8Array(8)))
      await expect(doc.openTable(1)).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    }
  })

  it('checks heap extents, declared maxima and safe P/Q offsets before any payload read', async () => {
    for (const [count, offset, code] of [
      [2n, 1n, 'INVALID_INPUT'],
      [3n, 0n, 'INVALID_INPUT'],
      [-1n, 0n, 'INVALID_INPUT'],
      [1n, -1n, 'INVALID_INPUT'],
      [1n, 2n ** 54n, 'LIMIT_EXCEEDED'],
    ] as const) {
      const data = new Uint8Array(24)
      const view = new DataView(data.buffer)
      view.setBigInt64(0, count)
      view.setBigInt64(8, offset)
      const doc = await openFits(makeTable('BINTABLE', 16, 1, { TFORM1: 'QJ(2)' }, data))
      const table = await doc.openTable(1)
      const before = doc.sourceBytesRead
      await expect(table.readRows({ count: 1 })).rejects.toMatchObject({ code })
      expect(doc.sourceBytesRead - before).toBe(16)
    }
  })

  it('bounds decoded windows and counts each repeated heap reference against maxDecodedBytes', async () => {
    const data = new Uint8Array(24)
    const view = new DataView(data.buffer)
    view.setInt32(0, 64)
    view.setInt32(8, 64)
    data[16] = 0x80
    const doc = await openFits(makeTable('BINTABLE', 8, 2, { TFORM1: 'PX(64)' }, data), {
      maxDecodedBytes: 3000,
    })
    const table = await doc.openTable(1)
    expect(await table.readColumn(0, { count: 1 })).toEqual([[true, ...Array(63).fill(false)]])
    await expect(table.readColumn(0, { count: 2 })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
    const limited = await openFits(oracle, { maxDecodedBytes: 256 })
    const binary = await limited.openTable(2)
    const before = limited.sourceBytesRead
    await expect(binary.readRows({ count: 1 })).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    expect(limited.sourceBytesRead).toBe(before)
    expect(await binary.readColumn('ID', { count: 1 })).toEqual([9007199254740993n])
  })
})

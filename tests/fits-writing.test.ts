import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { describe, expect, it, vi } from 'vitest'
import { openFits } from '../src/scientific/readers/fits.ts'
import {
  createFitsCompressedExtension,
  encodeFits,
  encodeFitsCutout,
  type FitsTableWriteOptions,
  type FitsWriteOptions,
  verifyFitsChecksums,
  writeFits,
  writeFitsGzip,
} from '../src/scientific/writers/fits.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { webSink } from '../src/streams.ts'

const source = readFileSync(new URL('./fixtures/fits/tables.fits', import.meta.url))
const table: FitsTableWriteOptions = {
  kind: 'binary',
  header: { EXTNAME: 'Light curve' },
  columns: [
    { name: 'ROW', format: 'K' },
    { name: 'FLAG', format: 'PJ', nullValue: -1 },
    { name: 'RATE', format: 'QD()', unit: 'ADU/s' },
    { name: 'OK', format: 'L' },
  ],
  rows: [
    [9007199254740993n, [1, null, 2], [3.125], true],
    [-1n, [], [null, 1e-10], null],
  ],
}

describe('FITS extension writing', () => {
  it('cancels a blocked web sink from the plain or gzip writer signal', async () => {
    for (const write of [writeFits, writeFitsGzip]) {
      const controller = new AbortController()
      const started = Promise.withResolvers<void>()
      const blocked = Promise.withResolvers<void>()
      const stream = new WritableStream<Uint8Array>({
        write() {
          started.resolve()
          return blocked.promise
        },
      })
      const pending = write(
        { dimensions: [2], values: Uint8Array.of(1, 2), signal: controller.signal },
        webSink(stream),
      )
      try {
        await started.promise
        controller.abort()
        await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
        expect(stream.locked).toBe(false)
      } finally {
        blocked.resolve()
      }
    }
  })

  it('retains source redshift in a compressed HDU without allowing layout overrides', async () => {
    const image = await createFitsCompressedExtension({
      dimensions: [2, 2],
      compression: 'RICE_1',
      values: new Int16Array([5, 6, -7, 8]),
      header: { ZSOURCE: 0.005, ZSOURCEA: 0.003 },
    })
    const file = await encodeFits({ extensions: [table, image], checksum: true })
    const hdu = (await openFits(file)).hdus[2]
    expect(hdu?.cards.find((c) => c.keyword === 'ZSOURCE')?.value).toBe(0.005)
    expect(hdu?.cards.find((c) => c.keyword === 'ZSOURCEA')?.value).toBe(0.003)
    expect((await verifyFitsChecksums(file))[2]).toMatchObject({
      checksum: 'valid',
      datasum: 'valid',
    })
    for (const key of ['ZTILE1', 'ZBITPIX', 'ZNAME1', 'ZQUANTIZ', 'TFORM1']) {
      await expect(
        encodeFits({ extensions: [{ ...image, header: { [key]: 3 } }] }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
  })

  it('round-trips both Astropy tables and preserves TFORM, TDIM, units, K and P/Q arrays', async () => {
    const doc = await openFits(source)
    const ascii = await doc.openTable(1)
    const binary = await doc.openTable(2)
    const rows = await ascii.readRows({ count: 3 })
    const values = await binary.readRows({ count: 3 })
    // The reader exposes physical values. Write the third column as stored K + TZERO3.
    const stored = values.map((row) =>
      row.map((v, i) => (i === 2 && typeof v === 'bigint' ? v - (1n << 63n) : v)),
    )
    const file = await encodeFits({
      checksum: true,
      extensions: [
        { kind: 'ascii', columns: ascii.columns, rows },
        { kind: 'binary', columns: binary.columns, rows: stored },
        { dimensions: [2, 1], values: new Float64Array([Math.PI, -Infinity]) },
      ],
    })
    const out = await openFits(file)
    expect(out.hdus.map((h) => h.extensionType)).toEqual([undefined, 'TABLE', 'BINTABLE', 'IMAGE'])
    expect((await out.openTable(1)).columns).toEqual(ascii.columns)
    expect((await out.openTable(2)).columns).toEqual(binary.columns)
    expect(await (await out.openTable(1)).readRows({ count: 3 })).toEqual(rows)
    expect(await (await out.openTable(2)).readRows({ count: 3 })).toEqual(values)
    expect(await verifyFitsChecksums(file)).toEqual(
      [0, 1, 2, 3].map((hdu) => ({ hdu, datasum: 'valid', checksum: 'valid' })),
    )
    const start = out.hdus[1]?.dataByteOffset ?? 0
    expect(file.slice(start + 135, start + 2880).every((v) => v === 32)).toBe(true)
    // Compare stored bytes against the independent fixture, excluding string padding and heap offsets.
    const a = binary.hdu.dataByteOffset
    const b = out.hdus[2]?.dataByteOffset ?? 0
    for (let i = 0; i < 3; i++) {
      const first = 117 * i
      expect(file.slice(b + first + 6, b + first + 93)).toEqual(
        new Uint8Array(source.subarray(a + first + 6, a + first + 93)),
      )
    }
  })

  it('writes nulls, scaling, empty arrays, complex fields, bit packing and strings', async () => {
    const file = await encodeFits({
      extensions: [
        table,
        {
          kind: 'ascii',
          columns: [
            { format: 'I5', nullValue: 'N/A' },
            { format: 'F8.2', scale: 0.5, zero: 10 },
          ],
          rows: [
            [null, 2.25],
            [-5, 3.75],
          ],
        },
        {
          kind: 'binary',
          columns: [
            { format: '4A', dimensions: [2, 2] },
            { format: '1QA' },
            { format: 'D' },
            { format: '1PX' },
            { format: 'C' },
          ],
          rows: [[['a', null], 'XYZ', Infinity, [false, true], null]],
        },
        { kind: 'binary', columns: [{ format: 'I' }], rows: [] },
      ],
    })
    const doc = await openFits(file)
    const first = await doc.openTable(1)
    expect(first.columns.map((c) => c.format)).toEqual(['K', '1PJ(3)', '1QD(2)', 'L'])
    expect(await first.readRows({ count: 2 })).toEqual(table.rows)
    expect(await (await doc.openTable(2)).readRows({ count: 2 })).toEqual([
      [null, 11.125],
      [-5, 11.875],
    ])
    expect(await (await doc.openTable(3)).readRows({ count: 1 })).toEqual([
      [['a', null], 'XYZ', Infinity, [false, true], null],
    ])
    expect((await doc.openTable(4)).rowCount).toBe(0)
  })

  it('rejects unsafe lengths, incompatible fields and sentinel collisions before sink writes', async () => {
    const cases: FitsTableWriteOptions[] = [
      { ...table, header: { TFORM1: '1I' } },
      { ...table, header: { ZIMAGE: true } },
      { ...table, rows: [[1, [], [1]]] },
      { ...table, columns: [{ format: '1PB(1)' }], rows: [[[1, 2]]] },
      { ...table, columns: [{ format: 'K' }], rows: [[1n << 63n]] },
      { ...table, columns: [{ format: 'K' }], rows: [[2 ** 54]] },
      { ...table, columns: [{ format: '4I', dimensions: [3, 2] }], rows: [[[1, 2, 3, 4]]] },
      { ...table, columns: [{ format: '1B', nullValue: 255 }], rows: [[255]] },
      { ...table, columns: [{ format: 'J' }], rows: [[null]] },
      { ...table, columns: [{ format: 'E' }], rows: [[1e100]] },
      { ...table, columns: [{ format: '10X' }], rows: [[[]]] },
      { ...table, columns: [{ format: '1L' }], rows: [[1]] },
      { ...table, columns: [{ format: '10A' }], rows: [['𐐨']] },
      { kind: 'ascii', columns: [{ format: 'I2' }], rows: [[-100]] },
      { kind: 'ascii', columns: [{ format: 'E8.1000' }], rows: [[1]] },
      { kind: 'ascii', columns: [{ format: 'A8', nullValue: '?' }], rows: [[null]] },
      { kind: 'ascii', columns: [{ format: 'F4.2' }], rows: [[NaN]] },
    ]
    const sink = {
      write: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
      abort: vi.fn(async () => {}),
    }
    for (const extension of cases)
      await expect(writeFits({ extensions: [extension] }, sink)).rejects.toMatchObject({
        code: expect.any(String),
      })
    expect(sink.write).not.toHaveBeenCalled()
    expect(sink.close).not.toHaveBeenCalled()
    await expect(
      encodeFits({
        extensions: [{ ...table, columns: [{ format: '1000000000K' }], rows: [[[]]] }],
        maxOutputBytes: 8640,
      }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })
})

describe('FITS checksums', () => {
  it('checks physical data padding and distinguishes header corruption, blank and missing checksums', async () => {
    const file = await encodeFits({
      checksum: true,
      dimensions: [2],
      values: new Uint8Array([1, 2]),
      header: { OBJECT: 'Albireo' },
      extensions: [table],
    })
    const valid = [0, 1].map((hdu) => ({ hdu, datasum: 'valid', checksum: 'valid' }))
    expect(await verifyFitsChecksums(file)).toEqual(valid)
    expect(await verifyFitsChecksums(gzipSync(file))).toEqual(valid)
    const object = new TextDecoder().decode(file).indexOf('Albireo')
    expect(object).toBeGreaterThan(0)
    file[object] = 66
    expect(await verifyFitsChecksums(file)).toEqual([
      { hdu: 0, datasum: 'valid', checksum: 'invalid' },
      valid[1],
    ])
    file[object] = 65
    file[5759] = 1
    expect(await verifyFitsChecksums(file)).toEqual([
      { hdu: 0, datasum: 'invalid', checksum: 'invalid' },
      valid[1],
    ])
    expect((await verifyFitsChecksums(source))[0]).toEqual({
      hdu: 0,
      datasum: 'missing',
      checksum: 'missing',
    })
    await expect(verifyFitsChecksums(file.subarray(0, file.length - 1))).rejects.toMatchObject({
      code: 'TRUNCATED_INPUT',
    })
    await expect(
      verifyFitsChecksums(file, { signal: AbortSignal.abort(new Error('cancelled')) }),
    ).rejects.toThrow('cancelled')
  })

  it('buffers only one bounded checksummed HDU per sink emission and matches the memory encoder', async () => {
    const options: FitsWriteOptions = {
      dimensions: [200000],
      values: new Uint32Array(200000).fill(0xffff_ffff),
      extensions: [table],
      checksum: true,
    }
    const sink = new Uint8ArraySink()
    await expect(
      writeFits({ ...options, maxChecksumBufferBytes: 5000 }, sink),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    await writeFits(options, sink)
    const file = sink.toUint8Array()
    const expected = await encodeFits(options)
    expect(file.every((value, index) => value === expected[index])).toBe(true)
    expect((await verifyFitsChecksums(file))[0]).toMatchObject({
      datasum: 'valid',
      checksum: 'valid',
    })
  })
})

describe('FITS cutout', () => {
  it('rejects legacy matrices instead of silently dropping a sky reflection', async () => {
    for (const prefix of ['PC', 'CD']) {
      const input = await encodeFits({
        dimensions: [4, 1],
        values: Uint8Array.of(1, 2, 3, 4),
        header: {
          CTYPE1: 'RA---TAN',
          CTYPE2: 'DEC--TAN',
          CRPIX1: 1,
          CRPIX2: 1,
          CRVAL1: 40,
          CRVAL2: 20,
          CDELT1: 1,
          CDELT2: 1,
          [`${prefix}001001`]: -1,
          [`${prefix}002002`]: 1,
        },
      })
      await expect(
        encodeFitsCutout(input, { x: 1, y: 0, width: 1, height: 1 }),
      ).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    }
  })

  it('reads only selected Hubble rows and preserves all sky and filter axes on a singleton slice', async () => {
    const bytes = readFileSync(
      new URL('../docs-astro/public/fixtures/astronomy/galaxy.fits', import.meta.url),
    )
    const calls: number[][] = []
    const input = {
      size: bytes.length,
      async read(offset: number, length: number) {
        calls.push([offset, length])
        return bytes.subarray(offset, offset + length)
      },
    }
    const region = { x: 48, y: 57, width: 7, height: 2, higherAxisIndices: [1], checksum: true }
    const out = await encodeFitsCutout(input, region)
    expect(calls).toEqual([
      [0, 2880],
      [2880 + 2 * (696 * (472 + 57) + 48), 14],
      [2880 + 2 * (696 * (472 + 58) + 48), 14],
    ])
    const doc = await openFits(out)
    expect(doc.hdus[0]?.dimensions).toEqual([7, 2, 1])
    const old = (await openFits(bytes)).hdus[0]?.cards
    const cards = doc.hdus[0]?.cards
    for (const [i, shift] of [48, 57, 1].entries()) {
      const keyword = `CRPIX${i + 1}`
      expect(cards?.find((c) => c.keyword === keyword)?.value).toBe(
        Number(old?.find((c) => c.keyword === keyword)?.value ?? 0) - shift,
      )
    }
    expect(cards?.some((c) => c.keyword === 'FILTER2' && c.value === 'F555W')).toBe(true)
    expect((await verifyFitsChecksums(out))[0]?.checksum).toBe('valid')
    await expect(encodeFitsCutout(bytes, { ...region, higherAxisIndices: [] })).rejects.toThrow()
  })

  it('requires explicit interpretation of unmarked SIP polynomials on TAN cutouts', async () => {
    const file = await encodeFits({
      dimensions: [2, 2],
      values: new Uint8Array(4),
      header: {
        CTYPE1: 'RA---TAN',
        CTYPE2: 'DEC--TAN',
        WAT0_001: 'system=image',
        LTV1: 0.375,
        A_ORDER: 2,
        B_ORDER: 2,
        A_0_2: 0.001,
      },
    })
    const region = { x: 0, y: 1, width: 1, height: 1 }
    await expect(encodeFitsCutout(file, region)).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
    for (const unmarkedSip of ['apply', 'ignore'] as const) {
      const output = await openFits(await encodeFitsCutout(file, { ...region, unmarkedSip }))
      const cards = output.hdus[0]?.cards
      expect(cards?.find((c) => c.keyword === 'CTYPE1')?.value).toBe(
        unmarkedSip === 'apply' ? 'RA---TAN-SIP' : 'RA---TAN',
      )
      expect(cards?.some((c) => c.keyword === 'A_0_2')).toBe(unmarkedSip === 'apply')
      expect(cards?.some((c) => c.keyword === 'LTV1')).toBe(false)
    }
  })

  it('keeps scaled physical samples and blank pixels exactly once and adjusts alternate CRPIX', async () => {
    const image = {
      dimensions: [3, 2],
      values: new Int16Array([-1, 0, 1, -3, 2, 3]),
      blank: -3,
      bscale: 0.5,
      bzero: 1.75,
    }
    const input = await encodeFits({
      ...image,
      header: { CTYPE1A: 'WAVE', CRPIX1A: 1.5, BUNIT: 'Jy', DATAMAX: 999 },
    })
    const region = { x: 0, y: 1, width: 2, height: 1 }
    const doc = await openFits(await encodeFitsCutout(input, region))
    const cards = Object.fromEntries(doc.hdus[0]?.cards.map((c) => [c.keyword, c.value]) ?? [])
    expect(cards).toMatchObject({ BITPIX: -64, BUNIT: 'Jy', CRPIX1A: 1.5, CRPIX2A: -1 })
    for (const name of ['BLANK', 'BSCALE', 'BZERO', 'DATAMAX'])
      expect(cards).not.toHaveProperty(name)
    for await (const block of (await doc.openImage(0)).readPlane({ z: 0, t: 0 })) {
      const view = new DataView(block.data.buffer, block.data.byteOffset)
      expect(view.getFloat64(0)).toBeNaN()
      expect(view.getFloat64(8)).toBe(2.75)
    }
    const lookup = await encodeFits({ ...image, header: { CTYPE1: 'WAVE-TAB' } })
    await expect(encodeFitsCutout(lookup, region)).rejects.toMatchObject({
      code: 'UNSUPPORTED_OPERATION',
    })
    await expect(encodeFitsCutout(input, { ...region, y: 2 })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
  })
})

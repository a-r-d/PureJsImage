import { readFile } from 'node:fs/promises'

import sharp from 'sharp'
import { describe, expect, test } from 'vitest'

import { avifCodec, inspectAvifBitstreams } from '../src/codecs/avif.ts'
import { createEvidenceSession } from '../src/evidence.ts'
import {
  assembleGainMapAvif,
  normalizeGainMapMetadata,
  openGainMapImage,
  writeGainMapAvif,
} from '../src/hdr/index.ts'
import { resolveLimits } from '../src/limits.ts'
import { type ImageSink, Uint8ArraySink } from '../src/sink.ts'
import { MemorySource } from '../src/source.ts'

describe('ISO gain-map AVIF output', () => {
  test('reports bounded coded-item and container assembly evidence', async () => {
    const session = createEvidenceSession({ mode: 'summary' })
    const opened = await openGainMapImage(
      new Uint8Array(await readFile('benchmark/corpus/files/hdr-surgery-synthetic-dual.jpg')),
      { evidence: session.context },
    )
    try {
      await opened.resize({ width: 64, height: 36 }).avif()
    } finally {
      opened.close()
    }
    const report = session.finalize()
    expect(report.scopes.map((scope) => scope.label)).toEqual(
      expect.arrayContaining(['AVIF coded-item assembly', 'AVIF container assembly']),
    )
  })

  test('writes one base, one gain-map, and one preferred tone-map item', async () => {
    const jpeg = new Uint8Array(
      await readFile('benchmark/corpus/files/hdr-surgery-synthetic-dual.jpg'),
    )
    const opened = await openGainMapImage(jpeg)
    const resized = opened.resize({ width: 64, height: 36, kernel: 'bilinear' })
    const avif = await resized.avif()
    const inspection = await inspectAvifBitstreams(new MemorySource(avif))
    expect(inspection.primaryItemType).toBe('av01')
    for (const item of inspection.codedImages) expect(item.configurationMatchesSequence).toBe(true)
    expect(inspection.gainMap).toMatchObject({
      gainMapItemType: 'av01',
      metadata: { channelCount: 1, baseRendition: 'sdr', useBaseColorSpace: true },
    })
    expect(inspection.displayRegion).toMatchObject({ width: 64, height: 36 })
    const gain = inspection.codedImages.find((image) => image.role === 'gain-map')
    // The 9-row map needs the unconstrained level, unlike the base image.
    expect(gain?.sequence.operatingPoints[0]?.level).toBe(31)
    expect(gain).toMatchObject({
      width: 16,
      height: 9,
      nclx: {
        primaries: 2,
        transferCharacteristics: 2,
        matrixCoefficients: 1,
        fullRange: true,
      },
      sequence: {
        colorPrimaries: 2,
        transferCharacteristics: 2,
        matrixCoefficients: 1,
        fullRange: true,
      },
    })

    if (!avifCodec.createDecoder) throw new Error('AVIF decoder is unavailable')
    const decoder = await avifCodec.createDecoder(new MemorySource(avif), resolveLimits({}))
    let rows = 0
    for await (const block of decoder.decode()) rows += block.height
    expect(rows).toBe(36)

    const generic = await openGainMapImage(avif)
    // The AVIF decoder returns RGBA even when the gain map is scalar.
    // Channel extraction must skip the opaque alpha byte on every pixel.
    expect((await generic.previewTransformedComponents()).gainMap).toEqual(
      (await resized.previewTransformedComponents()).gainMap,
    )
    expect(generic.inspection()).toMatchObject({
      container: 'avif',
      metadata: {
        baseDimensions: { width: 64, height: 36 },
        gainMapDimensions: { width: 16, height: 9 },
        selectedRepresentation: 'iso-21496-1',
      },
    })
    expect((await generic.extractBase()).byteLength).toBeGreaterThan(0)
    expect((await generic.extractGainMap()).byteLength).toBeGreaterThan(0)
    let genericRows = 0
    let genericMaximum = 0
    for await (const block of generic.render({ displayBoost: 8 })) {
      genericRows += block.height
      for (const value of block.data) genericMaximum = Math.max(genericMaximum, value)
    }
    expect(genericRows).toBe(36)
    expect(genericMaximum).toBeGreaterThan(1)
    generic.close()
    opened.close()
  })

  test('opens the pinned HDR-base AVIF through the generic selected-boost API', async () => {
    const source = new Uint8Array(
      await readFile('benchmark/corpus/files/avif/libavif-seine-hdr-gainmap-srgb.avif'),
    )
    const opened = await openGainMapImage(source)
    expect(opened.inspection()).toMatchObject({
      container: 'avif',
      metadata: {
        baseRendition: 'hdr',
        channelCount: 3,
        capacityMinimum: 0,
        capacityMaximum: 1.3,
      },
    })
    let sdrMaximum = 0
    for await (const block of opened.render({ displayBoost: 1 })) {
      for (const value of block.data) sdrMaximum = Math.max(sdrMaximum, value)
    }
    let rows = 0
    let maximum = 0
    for await (const block of opened.render({ displayBoost: 2 ** 1.3 })) {
      rows += block.height
      expect(block.colorSemantics).toMatchObject({
        primaries: 'srgb',
        transfer: { kind: 'linear' },
        matrix: 'identity',
        range: 'full',
      })
      for (const value of block.data) maximum = Math.max(maximum, value)
    }
    expect(rows).toBe(300)
    expect(maximum).toBeGreaterThan(sdrMaximum)
    const resized = opened.resize({ width: 64, height: 48 })
    const roundTrip = await openGainMapImage(await resized.avif())
    expect(roundTrip.inspection().metadata).toMatchObject({
      baseRendition: 'hdr',
      baseColor: { transfer: { kind: 'pq' } },
      alternateColor: { transfer: { kind: 'srgb' } },
      exactIso: opened.inspection().metadata.exactIso,
    })
    expect(await roundTrip.previewTransformedComponents()).toEqual(
      await resized.previewTransformedComponents(),
    )
    roundTrip.close()
    await expect(opened.jpeg()).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    opened.close()
  })

  test('propagates cancellation through AVIF gain-map inspection reads', async () => {
    const bytes = new Uint8Array(
      await readFile('benchmark/corpus/files/avif/libavif-seine-hdr-gainmap-srgb.avif'),
    )
    const controller = new AbortController()
    let reads = 0
    const source = {
      size: bytes.byteLength,
      async read(offset: number, length: number): Promise<Uint8Array> {
        reads += 1
        if (reads === 1) controller.abort()
        return bytes.subarray(offset, Math.min(bytes.byteLength, offset + length))
      },
    }
    await expect(openGainMapImage(source, { signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(reads).toBe(1)
  })

  test('rejects a gain-map relationship that needs an unimplemented gamut conversion', async () => {
    const source = new Uint8Array(
      await readFile('benchmark/corpus/files/avif/libavif-seine-hdr-gainmap-srgb.avif'),
    )
    const marker = new TextEncoder().encode('nclx')
    let occurrence = 0
    let alternateOffset = -1
    for (let offset = 0; offset <= source.byteLength - marker.byteLength; offset += 1) {
      if (marker.every((value, index) => source[offset + index] === value)) {
        occurrence += 1
        if (occurrence === 2) {
          alternateOffset = offset
          break
        }
      }
    }
    expect(alternateOffset).toBeGreaterThan(0)
    source[alternateOffset + 4] = 0
    source[alternateOffset + 5] = 12
    await expect(openGainMapImage(source)).rejects.toThrow(
      /different base and alternate primaries/u,
    )
  })

  test('preserves RGB gain-map samples and channel-specific metadata from JPEG', async () => {
    const jpeg = new Uint8Array(
      await readFile('benchmark/corpus/files/hdr-surgery-synthetic-rgb-progressive.jpg'),
    )
    const opened = await openGainMapImage(jpeg)
    const resized = opened.resize({ width: 64, height: 36, kernel: 'bilinear' })
    const encoded = await resized.avif()
    const decoded = await openGainMapImage(encoded)
    expect(decoded.inspection().metadata).toMatchObject({
      channelCount: 3,
      minimum: [-1, -0.5, 0],
      gamma: [1, 1.25, 1.5],
      maximum: [2, 2.5, 3],
    })
    expect(await decoded.previewTransformedComponents()).toEqual(
      await resized.previewTransformedComponents(),
    )
    expect(await decoded.avif()).toEqual(encoded)
    decoded.close()
    opened.close()
  })

  test('preserves straight Display P3 alpha and RGB gain through encoding, rendering and resize', async () => {
    const source = await openGainMapImage(
      new Uint8Array(
        await readFile('benchmark/corpus/files/hdr-surgery-synthetic-rgb-progressive.jpg'),
      ),
    )
    const original = source.inspection().metadata
    source.close()
    const size = { width: 32, height: 24 }
    const metadata = normalizeGainMapMetadata({
      ...original,
      baseColor: { ...original.baseColor, primaries: 'display-p3', alpha: 'straight' },
      alternateColor: { ...original.alternateColor, primaries: 'display-p3' },
      baseDimensions: size,
      gainMapDimensions: size,
    })
    const base = {
      ...size,
      channels: 4 as const,
      data: Uint8Array.from({ length: 32 * 24 * 4 }, (_, i) =>
        i % 4 === 3 ? (i >> 2) & 255 : (123 * i + (i % 7)) % 80,
      ),
    }
    const gainMap = {
      ...size,
      channels: 3 as const,
      data: Uint8Array.from({ length: 32 * 24 * 3 }, (_, i) => (37 * i + (i % 41)) & 255),
    }
    const rasters = { base, gainMap, metadata }
    const avif = await assembleGainMapAvif(rasters)
    const inspection = await inspectAvifBitstreams(new MemorySource(avif))
    expect(inspection.alphaItemId).toBeDefined()
    for (const item of inspection.codedImages) expect(item.configurationMatchesSequence).toBe(true)
    expect(inspection.nclx).toMatchObject({
      primaries: 12,
      transferCharacteristics: 13,
      matrixCoefficients: 0,
    })
    expect(inspection.gainMap?.alternateColor).toMatchObject({
      primaries: 12,
      transferCharacteristics: 8,
    })
    expect(Uint8Array.from(await sharp(avif).raw().toBuffer())).toEqual(base.data)
    const opened = await openGainMapImage(avif)
    expect(await opened.previewTransformedComponents()).toEqual({ base, gainMap })

    // libavif 1.2.1 avifgainmaputil tonemap --headroom 1 and 3
    // --cicp-output 12/8/6 -y 444 -q 100 -d 12, then Sharp raw RGBA8.
    const samples = [0, 1, 2, 3, 7, 19, 64, 81, 128, 154, 191, 246, 255, 438, 492, 767]
    for (const [displayBoost, expected] of [
      [
        2,
        [
          2, 6, 0, 0, 4, 17, 1, 1, 8, 14, 2, 2, 8, 1, 7, 3, 2, 8, 0, 7, 20, 5, 27, 19, 17, 1, 11,
          64, 3, 14, 0, 81, 5, 19, 2, 128, 5, 16, 0, 154, 19, 3, 11, 191, 27, 9, 0, 246, 7, 25, 3,
          255, 21, 1, 15, 182, 16, 4, 26, 236, 4, 13, 0, 255,
        ],
      ],
      [
        8,
        [
          0, 7, 0, 0, 5, 35, 14, 1, 19, 12, 5, 2, 8, 3, 28, 3, 1, 11, 2, 7, 19, 9, 79, 19, 37, 0,
          19, 64, 3, 23, 8, 81, 7, 45, 18, 128, 11, 55, 0, 154, 48, 16, 16, 191, 44, 28, 6, 246, 12,
          70, 24, 255, 49, 1, 27, 182, 16, 9, 78, 236, 6, 34, 10, 255,
        ],
      ],
    ] as const) {
      const pixels = new Uint8Array(base.data.length)
      for await (const block of opened.render({ displayBoost })) {
        expect(block.colorSemantics).toMatchObject({ primaries: 'display-p3', alpha: 'straight' })
        pixels.set(
          Uint8Array.from(block.data, (value) => Math.round(value * 255)),
          block.y * block.stride,
        )
      }
      expect(pixels.filter((_, i) => i % 4 === 3)).toEqual(base.data.filter((_, i) => i % 4 === 3))
      const actual = samples.flatMap((i) => [...pixels.subarray(4 * i, 4 * i + 4)])
      for (const [i, value] of expected.entries()) {
        expect(Math.abs((actual[i] ?? -10) - value)).toBeLessThanOrEqual(i % 4 === 3 ? 0 : 1)
      }
    }

    const transformed = opened.rotate(90).resize({ width: 12, height: 16, kernel: 'bilinear' })
    const reopened = await openGainMapImage(await transformed.avif())
    expect(await reopened.previewTransformedComponents()).toEqual(
      await transformed.previewTransformedComponents(),
    )
    reopened.close()
    opened.close()

    await expect(
      assembleGainMapAvif({
        ...rasters,
        metadata: { ...metadata, alternateColor: original.alternateColor },
      }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    await expect(
      assembleGainMapAvif({
        ...rasters,
        metadata: { ...metadata, baseColor: { ...metadata.baseColor, alpha: 'premultiplied' } },
      }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' })
    await expect(
      assembleGainMapAvif({ ...rasters, gainMap: { ...gainMap, channels: 1 } }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(
      assembleGainMapAvif(rasters, { maxOutputBytes: avif.length - 1 }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    await expect(
      assembleGainMapAvif(rasters, {
        maxMaterializedBytes: base.data.length + gainMap.data.length,
      }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    const sink = new Uint8ArraySink()
    await writeGainMapAvif(sink, rasters, {
      maxMaterializedBytes: base.data.length + gainMap.data.length + avif.length,
    })
    expect(sink.toUint8Array()).toEqual(avif)
  })

  test('closes a successful AVIF sink and aborts it after a partial write failure', async () => {
    const color = Object.freeze({
      family: 'rgb' as const,
      primaries: 'srgb' as const,
      transfer: Object.freeze({ kind: 'srgb' as const }),
      matrix: 'identity' as const,
      range: 'full' as const,
      alpha: 'none' as const,
      provenance: 'decoder-converted' as const,
    })
    const rasters = Object.freeze({
      base: Object.freeze({ width: 8, height: 4, channels: 3 as const, data: new Uint8Array(96) }),
      gainMap: Object.freeze({
        width: 4,
        height: 2,
        channels: 1 as const,
        data: new Uint8Array(8),
      }),
      metadata: normalizeGainMapMetadata({
        baseRendition: 'sdr',
        channelCount: 1,
        baseDimensions: { width: 8, height: 4 },
        gainMapDimensions: { width: 4, height: 2 },
        minimum: 0,
        maximum: 2,
        gamma: 1,
        offsetSdr: 0,
        offsetHdr: 0,
        capacityMinimum: 0,
        capacityMaximum: 2,
        useBaseColorSpace: true,
        baseColor: color,
        alternateColor: { ...color, transfer: { kind: 'linear' } },
        gainMapColor: {
          ...color,
          family: 'gray',
          primaries: 'unspecified',
          transfer: { kind: 'linear' },
        },
        container: 'avif',
        representations: ['iso-21496-1'],
        selectedRepresentation: 'iso-21496-1',
        metadataRanges: [],
        orientation: 1,
        warnings: [],
      }),
    })
    let closed = false
    const successful: ImageSink = {
      async write(): Promise<void> {},
      async close(): Promise<void> {
        closed = true
      },
      async abort(): Promise<void> {
        throw new Error('Successful sink should not abort')
      },
    }
    await writeGainMapAvif(successful, rasters)
    expect(closed).toBe(true)

    const failure = new Error('partial sink failure')
    let writes = 0
    let aborted: unknown
    const failing: ImageSink = {
      async write(): Promise<void> {
        writes += 1
        if (writes === 2) throw failure
      },
      async close(): Promise<void> {
        throw new Error('Failing sink should not close')
      },
      async abort(reason: unknown): Promise<void> {
        aborted = reason
      },
    }
    await expect(writeGainMapAvif(failing, rasters)).rejects.toBe(failure)
    expect(aborted).toBe(failure)
  })
})

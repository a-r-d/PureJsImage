import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  createFourDStemAnalysisBundle,
  fourDStemOperationParameters,
  inferFourDStemAxisRoles,
  virtualDetectorMapOperationId,
} from '../src/analysis/four-d-stem.ts'
import {
  createAnalysisController,
  scientificDatasetCharacteristics,
  scientificDatasetValueTypeId,
} from '../src/analysis/index.ts'
import { createTileRuntime } from '../src/analysis/runtime.ts'
import type { ScientificDataset } from '../src/scientific/dataset.ts'
import { type ScientificOpenContext, ScientificReaderRegistry } from '../src/scientific/reader.ts'
import { empadReader } from '../src/scientific/readers/empad.ts'
import { type ImageSource, MemorySource } from '../src/source.ts'

const folder = 'tests/fixtures/scientific-containers/'
const xml = readFileSync(`${folder}scan.empad.xml`, 'utf8')
const raw = readFileSync(`${folder}scan_x3_y2.raw`)
const registry = new ScientificReaderRegistry([empadReader])
const input = (
  header = xml,
  source: ImageSource = new MemorySource(raw),
  filename = 'scan_x3_y2.raw',
): ScientificOpenContext => ({
  primary: {
    id: 'xml',
    name: 'run/scan.empad.xml',
    source: new MemorySource(new TextEncoder().encode(header)),
  },
  companions: {
    async resolve(request) {
      if (request.kind === 'relative-name' && request.name === `run/${filename}`)
        return { id: 'raw', name: request.name, source }
      return undefined
    },
  },
})

const windowValues = async (
  dataset: ScientificDataset,
  fixed: Record<string, number>,
  x = 0,
  y = 0,
  width = 2,
  height = 1,
) => {
  const values: number[] = []
  for await (const block of dataset.readPlane({
    displayAxes: ['kx', 'ky'],
    fixedIndices: Object.entries(fixed).map(([axisId, index]) => ({ axisId, index })),
    x,
    y,
    width,
    height,
  })) {
    const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
    for (let i = 0; i < view.byteLength; i += 4) values.push(view.getFloat32(i))
    block.release?.()
  }
  return values
}

const isDataset = (value: unknown): value is ScientificDataset =>
  typeof value === 'object' &&
  value !== null &&
  'descriptor' in value &&
  'readPlane' in value &&
  typeof value.readPlane === 'function'

describe('EMPAD XML and RAW diffraction', () => {
  it('uses X-fastest navigation, excludes both trailer rows and reads just a detector crop', async () => {
    const reads: number[][] = []
    const doc = await registry.open(
      input(xml, {
        size: raw.length,
        async read(start, length) {
          reads.push([start, length])
          return raw.subarray(start, start + length)
        },
      }),
    )
    expect(doc.datasets[0]?.identity.resources.map((r) => r.id)).toEqual(['raw', 'xml'])
    const data = await doc.openDataset('diffraction')
    expect(data.descriptor.sampleType).toBe('float32')
    expect(data.descriptor.axes.map((a) => [a.id, a.length])).toEqual([
      ['kx', 128],
      ['ky', 128],
      ['scanX', 3],
      ['scanY', 2],
    ])
    expect(reads).toEqual([])
    const fixed = { scanX: 1, scanY: 1 }
    expect(await windowValues(data, fixed, 126, 126, 2, 2)).toEqual([
      416254.25, 416255.25, 416382.25, 416383.25,
    ])
    const end = 4 * (4 * 128 * 130 + 128 * 128)
    expect(reads).toEqual([
      [end - 520, 8],
      [end - 8, 8],
    ])
    await expect(windowValues(data, fixed, 0, 128)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect(await windowValues(data, { scanX: 2, scanY: 0 })).toEqual([200000.25, 200001.25])
    expect(await windowValues(data, { scanX: 0, scanY: 1 })).toEqual([300000.25, 300001.25])
  })

  it('runs the 4D-STEM virtual detector over an asymmetric region at the bottom edge', async () => {
    const data = await (await registry.open(input())).openDataset('diffraction')
    const axes = inferFourDStemAxisRoles(data.descriptor)
    if (axes.status !== 'recognized') throw new Error(axes.reason)
    const runtime = createTileRuntime({ limits: { maxCacheBytes: 4194304, maxTileBytes: 1048576 } })
    const controller = createAnalysisController({
      ...createFourDStemAnalysisBundle({ runtime, sessionId: 'empad-test' }),
      library: { version: '1.0.0', buildFingerprint: 'empad-test' },
    })
    const plan = await controller.planGraph(
      {
        schemaVersion: 1,
        inputs: [{ name: 'scan', valueType: { id: scientificDatasetValueTypeId, version: 1 } }],
        nodes: [
          {
            id: 'sum',
            operation: { id: virtualDetectorMapOperationId, version: 1 },
            inputs: [{ port: 'dataset', source: { kind: 'input', input: 'scan' } }],
            parameters: fourDStemOperationParameters({
              roles: axes.roles,
              reduction: 'sum',
              roi: { kind: 'rectangle', x: 123, y: 126, width: 3, height: 2 },
            }),
          },
        ],
        outputs: [{ name: 'map', source: { kind: 'node', nodeId: 'sum', output: 'dataset' } }],
      },
      {
        bindings: {
          scan: {
            value: data,
            identity: { kind: 'application-defined', namespace: 'empad-test', value: 'scan-v1' },
            characteristics: scientificDatasetCharacteristics(data),
          },
        },
        policy: {
          mode: 'pinned',
          providerId: 'purejsimage.analysis.four-d-stem.reference',
          providerVersion: 1,
        },
      },
    )
    const result = await controller.executeGraph(plan).result
    try {
      const map = result.outputs.get('map')
      if (!isDataset(map)) throw new Error('Missing virtual detector map')
      const values = new Float64Array(6)
      for await (const block of map.readPlane({
        displayAxes: ['scanX', 'scanY'],
        fixedIndices: [],
      })) {
        const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
        for (let y = 0; y < block.height; y++)
          for (let x = 0; x < block.width; x++)
            values[(block.y + y) * 3 + block.x + x] = view.getFloat64(y * block.stride + 8 * x)
        block.release?.()
      }
      // Independently summed the six float32 values in each stored detector record.
      expect([...values]).toEqual([97897.5, 697897.5, 1297897.5, 1897897.5, 2497897.5, 3097897.5])
    } finally {
      await result.release()
      runtime.clear()
    }
  })

  it('reads acquire dimensions in newer files that omit type and pix_x/pix_y', async () => {
    const newer = `<root><raw_file filename="scan_x3_y2.raw"/>
      <scan_parameters mode="search"><scan_resolution_x>1</scan_resolution_x></scan_parameters>
      <scan_parameters mode="acquire"><scan_resolution_x>3</scan_resolution_x><scan_resolution_y>2</scan_resolution_y></scan_parameters></root>`
    const doc = await registry.open(input(newer))
    expect(
      await windowValues(await doc.openDataset('diffraction'), { scanX: 2, scanY: 1 }),
    ).toEqual([500000.25, 500001.25])
  })

  it('keeps series frame indices separate from spatial scan axes', async () => {
    const series =
      '<root><type>series</type><count>6</count><raw_file filename="series_x6.raw"/><scan_parameters><series_count>6</series_count></scan_parameters></root>'
    const doc = await registry.open(input(series, new MemorySource(raw), 'series_x6.raw'))
    expect(await windowValues(await doc.openDataset('diffraction'), { frame: 5 })).toEqual([
      500000.25, 500001.25,
    ])
    await expect(
      empadReader.open(input(series.replace('>6</series_count>', '>7</series_count>'))),
    ).rejects.toThrow(/series count/)
  })

  it('does not claim unrelated XML and requires the named RAW companion', async () => {
    expect(await empadReader.probe(input('<SpimData version="0.2"/>'))).toEqual({ confidence: 0 })
    const unrelated =
      '<root><software_version>1</software_version><count>2</count><raw_file filename="image.raw"/></root>'
    expect(await empadReader.probe(input(unrelated))).toEqual({ confidence: 0 })
    await expect(empadReader.open(input(xml, new MemorySource(raw), 'other.raw'))).rejects.toThrow(
      /Missing EMPAD RAW/,
    )
    await expect(
      empadReader.open(input(xml, new MemorySource(raw.subarray(0, -8)))),
    ).rejects.toThrow(/RAW size/)
    await expect(
      empadReader.open(input(xml, new MemorySource(Buffer.concat([raw, Buffer.alloc(4)])))),
    ).rejects.toThrow(/RAW size/)
  })

  it.each([
    xml.replace('scan_x3_y2.raw', '../bad.raw'),
    xml.replace('scan_x3_y2.raw', 'https://example.org/run.raw'),
    xml.replace('scan_x3_y2.raw', 'scan_x2_y3.raw'),
    xml.replace('scan_x3_y2.raw', 'series_x6.raw'),
    xml.replace('<pix_y>2</pix_y>', '<pix_x>2</pix_x>'),
    xml.replace('<pix_y>2</pix_y>', '<pix_y>0</pix_y>'),
    xml.replace('</root>', '<raw_file filename="other.raw"/></root>'),
  ])(
    'rejects ambiguous or malformed acquisitions before resolving companions %#',
    async (header) => {
      await expect(
        empadReader.open({
          primary: input(header).primary,
          companions: {
            async resolve() {
              throw new Error('Unexpected companion lookup')
            },
          },
        }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    },
  )
  it('bounds metadata and checks the expected acquisition size before resolving the RAW file', async () => {
    await expect(empadReader.open(input(' '.repeat(1048577)))).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    })
    await expect(
      empadReader.open(
        input(xml.replace('scan_x3_y2.raw', 'file.raw').replace('<pix_y>2', '<pix_y>100000000000')),
      ),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })
})

import { throwIfAborted } from '../../abort.ts'
import { invalidInput } from '../../errors.ts'
import { readExactly } from '../../source.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificDataset,
} from '../dataset.ts'
import {
  memberCapacity,
  nexradHeader,
  readNexradMember,
  readNexradSweep,
} from '../formats/nexrad-level2.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { singleDatasetDocument } from './shared.ts'

export const nexradLevel2ReaderDescriptor = Object.freeze({
  id: 'purejsimage/nexrad-level2',
  version: '1.0.0',
  format: 'NEXRAD Level II',
  extensions: Object.freeze(['ar2v']),
  mediaTypes: Object.freeze(['application/x-nexrad-level2']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'single', axes: 'ranked' }),
})

const format = Object.freeze({ sampleType: 'uint8', channels: 1, planar: false })

export const nexradLevel2Reader: ScientificReader = Object.freeze({
  descriptor: nexradLevel2ReaderDescriptor,
  matchesHeader: nexradHeader,
  async probe(context: Readonly<ScientificOpenContext>) {
    const bytes = await context.primary.source.read(0, 24, context)
    return { confidence: nexradHeader(bytes) ? 1 : 0 }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    const { source, id: resourceId } = context.primary
    const { site, location, geometry, rays, width, compressed } = await readNexradSweep(
      source,
      context,
    )
    const { bins, firstGate, spacing, scale, bias } = geometry
    const azimuths = rays.map((ray) => ray.azimuth)
    const elevations = rays.map((ray) => ray.elevation)
    const average = elevations.reduce((a, b) => a + b, 0) / rays.length
    const metadata = {
      site,
      ...location,
      compressed,
      sweep: 1,
      quantity: 'REF',
      unit: 'dBZ',
      elangle: average,
      elevations,
      rayNumbers: rays.map((ray) => ray.number),
      timeMillis: rays.map((ray) => ray.time),
      nrays: rays.length,
      nbins: bins,
      rscale: spacing,
      startRangeMetres: firstGate - spacing / 2,
      // Native ray azimuths are centres. Derive nominal edges without
      // filling gaps left by missing rays.
      rayWidthDegrees: width,
      startazA: azimuths.map((a) => (a - width / 2 + 360) % 360),
      stopazA: azimuths.map((a) => (a + width / 2) % 360),
      gain: 1 / scale,
      offset: -bias / scale,
      nodata: 0,
      rangeFolded: 1,
    }
    const descriptor = normalizeScientificDatasetDescriptor({
      schemaVersion: 1,
      axes: [
        {
          id: 'azimuth',
          kind: 'angle',
          length: rays.length,
          unit: 'degree',
          coordinates: { type: 'lookup', values: azimuths },
          calibration: { kind: 'embedded', resourceId, locator: 'Message 31 radial azimuth angle' },
        },
        {
          id: 'range',
          kind: 'space',
          length: bins,
          unit: 'm',
          coordinates: { type: 'linear', origin: firstGate, step: spacing },
          calibration: {
            kind: 'embedded',
            resourceId,
            locator: 'Message 31 DREF first gate and spacing',
          },
        },
      ],
      sampleType: 'uint8',
      components: [{ id: 'code', name: 'Reflectivity code', kind: 'scalar' }],
      noDataValue: 0,
      metadata: { nexrad: metadata },
      capabilities: {
        regionReads: true,
        resolutionLevels: false,
        planeReads: { kind: 'ordered-axis-pairs', pairs: [['range', 'azimuth']] },
      },
    })
    const dataset: ScientificDataset = {
      descriptor,
      async *readPlane(request) {
        const { x, y, width, height, signal } = normalizeScientificPlaneReadRequest(
          descriptor,
          request,
        )
        throwIfAborted(signal)
        const options = signal ? { signal } : {}
        const scratch = compressed ? new Uint8Array(memberCapacity) : undefined
        for (let start = y; start < y + height; ) {
          // Decode a compressed record once for all its requested rays.
          // Uncompressed archives allow exact gate-range reads.
          const member = rays[start]?.member
          let end = start + 1
          while (end < y + height && rays[end]?.member === member) end++
          const decoded =
            member && scratch ? await readNexradMember(source, member, scratch, options) : undefined
          const data = new Uint8Array(width * (end - start))
          for (let i = start; i < end; i++) {
            throwIfAborted(signal)
            const ray = rays[i]
            if (!ray) throw invalidInput('Missing NEXRAD ray')
            const offset = ray.offset + x
            const gates = decoded
              ? decoded.subarray(offset, offset + width)
              : await readExactly(source, offset, width, options)
            if (gates.length !== width) throw invalidInput('Truncated NEXRAD reflectivity row')
            data.set(gates, (i - start) * width)
          }
          yield { x, y: start, width, height: end - start, stride: width, format, data }
          start = end
        }
      },
    }
    return singleDatasetDocument({
      context,
      reader: nexradLevel2ReaderDescriptor,
      metadata: { site, compressed },
      dataset,
      datasetId: 'sweep/1/REF',
      datasetName: `${site} reflectivity · elevation 1`,
    })
  },
})

import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { normalizeScientificDatasetDescriptor } from '../dataset.ts'
import { probeHdf5Signature } from '../formats/hdf5.ts'
import { Hdf5ScientificDataset, hdf5SampleType } from '../formats/hdf5-raster.ts'
import { openHdf5Document } from '../formats/hdf5-reader.ts'
import { odimGroups, odimPacking, odimSite, odimSweep } from '../formats/odim-h5.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { resourceHasHint } from './shared.ts'

export const odimH5ReaderDescriptor = Object.freeze({
  id: 'purejsimage/odim-h5',
  version: '1.0.0',
  format: 'ODIM_H5 radar',
  extensions: Object.freeze(['h5', 'hdf5']),
  mediaTypes: Object.freeze(['application/x-hdf5']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'multiple', axes: 'ranked' }),
})

export const odimH5Reader: ScientificReader = Object.freeze({
  descriptor: odimH5ReaderDescriptor,
  async probe(context: Readonly<ScientificOpenContext>) {
    const { extensions, mediaTypes } = odimH5ReaderDescriptor
    const { primary } = context
    if (
      !resourceHasHint(primary, extensions, mediaTypes) ||
      (await probeHdf5Signature(primary.source, context)) === undefined
    )
      return { confidence: 0 }
    const header = new TextDecoder().decode(await primary.source.read(0, 2048, context))
    return {
      confidence: header.includes('Conventions') && /ODIM_H5\/V2_[234]/.test(header) ? 0.96 : 0,
    }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    return openHdf5Document(context, odimH5ReaderDescriptor, async (file, options) => {
      const site = await odimSite(file, options)
      const sweeps = await odimGroups(file, '/', 'dataset', options)
      if (site.object === 'SCAN' && sweeps.length !== 1)
        throw invalidInput('ODIM_H5 SCAN requires exactly one sweep')
      const entries = []
      let totalRays = 0
      for (const sweep of sweeps) {
        const path = `/${sweep}`
        const { axes, metadata } = await odimSweep(
          file,
          path,
          context.primary.id,
          site.conventions,
          options,
        )
        const moments = await odimGroups(file, path, 'data', options)
        totalRays += moments.length * metadata.nrays
        if (totalRays > 1_048_576 || entries.length + moments.length > 4096)
          throw limitExceeded('ODIM_H5 exceeds the sweep metadata limit')
        for (const moment of moments) {
          const group = `${path}/${moment}`
          const id = `${group}/data`
          const obj = await file.get(id, options)
          if (obj?.kind !== 'dataset') throw invalidInput(`Missing ODIM_H5 array ${id}`)
          const { datatype, dataspace } = obj.metadata
          const [rays, bins] = dataspace.dimensions
          if (dataspace.rank !== 2 || rays !== metadata.nrays || bins !== metadata.nbins)
            throw invalidInput(`ODIM_H5 ${id} dimensions disagree with nrays and nbins`)
          const sampleType = hdf5SampleType(datatype)
          if (sampleType !== 'uint8' && sampleType !== 'uint16')
            throw unsupportedOperation('ODIM_H5 expects uint8 or uint16 codes')
          const packing = await odimPacking(
            file,
            group,
            sampleType === 'uint8' ? 255 : 65535,
            options,
          )
          const descriptor = normalizeScientificDatasetDescriptor({
            schemaVersion: 1,
            axes,
            sampleType,
            components: [{ id: 'code', kind: 'scalar', name: packing.quantity }],
            noDataValue: packing.nodata,
            metadata: { odim: { ...site, ...metadata, ...packing, sweep } },
            capabilities: {
              regionReads: true,
              resolutionLevels: false,
              planeReads: { kind: 'any-axis-pair' },
              seriesReads: { kind: 'any-axis' },
            },
          })
          const dataset = new Hdf5ScientificDataset(file, [id], datatype, descriptor, 268_435_456)
          entries.push({ id, name: `${packing.quantity} · ${metadata.elangle}°`, dataset })
        }
      }
      return entries
    })
  },
})

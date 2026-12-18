import { sentinel1Reader } from '../../src/scientific/readers/sentinel1.ts'
import type { ScientificOpenContext } from '../../src/scientific/reader.ts'
import { MemorySource } from '../../src/source.ts'
import { complexTiff } from './complex-geotiff.ts'

// Derive a stripmap product from synthetic.SAFE. Each file represents one
// polarization. Remove the map tags from the complex test TIFF.
export function stripmap(manifest: string, annotation: string, little: boolean) {
  const files = new Map<string, Uint8Array>()
  const encode = (s: string) => new TextEncoder().encode(s)
  files.set(
    'manifest.safe',
    encode(
      manifest
        .replace('/grd/standard/iwdp', '/slc/standard/smdp')
        .replaceAll('-iw-grd-', '-s2-slc-')
        .replaceAll('GRD', 'SLC')
        .replace(' IW ', ' SM ')
        .replace('dmdID="descVV"', 'dmdID="descVV calib"')
        .replace('noiseVH descVH', 'noiseVH descVH calib')
        .replace(
          '<metadataSection>',
          '<metadataSection><metadataObject ID="calib"><dataObjectPointer dataObjectID="cal"/></metadataObject>',
        )
        .replace(
          '<dataObjectSection>',
          '<dataObjectSection><dataObject ID="cal" repID="s1Level1CalibrationSchema"><byteStream><fileLocation href="./annotation/cal.xml"/></byteStream></dataObject>',
        ),
    ),
  )
  // The GDAL SAFE driver requires a calibration object even for raw reads.
  files.set('annotation/cal.xml', encode('<calibration/>'))
  for (const pol of ['vv', 'vh']) {
    const stem = `s1a-s2-slc-${pol}`
    files.set(
      `annotation/${stem}.xml`,
      encode(
        annotation
          .replace('>VV<', `>${pol.toUpperCase()}<`)
          .replace('GRD', 'SLC')
          .replace('>IW<', '>SM<')
          .replace('>IW<', '>S2<')
          .replace('Ground Range', 'Slant Range')
          .replace('Detected', 'Complex')
          .replace('Unsigned', 'Signed')
          .replace('>4<', '>5<'),
      ),
    )
    const bytes = complexTiff('int16', little, 1)
    const view = new DataView(bytes.buffer)
    view.setUint16(8, 11, little)
    view.setUint32(142, 0, little)
    if (pol === 'vh') view.setInt16(376 + 4 * 6, -222, little)
    files.set(`measurement/${stem}.tiff`, bytes)
  }
  return files
}

export function slcContext(files: Map<string, Uint8Array>): ScientificOpenContext {
  const resource = (name: string) => {
    const bytes = files.get(name)
    if (!bytes) throw Error('Missing file')
    return { id: name, name, source: new MemorySource(bytes) }
  }
  return {
    primary: resource('manifest.safe'),
    companions: {
      async resolve(r) {
        if (r.kind !== 'relative-name') throw Error('Expected a relative path')
        return resource(r.name)
      },
    },
  }
}

export async function checkSlc(files: Map<string, Uint8Array>) {
  const context = slcContext(files)
  if (!(await sentinel1Reader.probe(context)).confidence) throw Error('Expected stripmap probe')
  const doc = await sentinel1Reader.open(context)
  if (doc.metadata.productType !== 'SLC' || doc.metadata.calibrationApplied !== false)
    throw Error('Invalid SLC product')
  const values: number[] = []
  for (const id of ['VV', 'VH']) {
    const ds = await doc.openDataset(id)
    const d = ds.descriptor
    if (
      d.spatialReference ||
      d.sampleType !== 'int16' ||
      d.components.map((c) => c.id).join() !== 'real,imaginary' ||
      d.axes[0]?.name !== 'Slant range' ||
      d.axes[0].coordinates.type !== 'linear' ||
      d.axes[0].coordinates.step !== 10 ||
      d.axes[1]?.coordinates.type !== 'linear' ||
      d.axes[1].coordinates.step !== 12.5
    )
      throw Error('Invalid SLC components or sample spacing')
    for await (const block of ds.readPlane({
      displayAxes: ['x', 'y'],
      fixedIndices: [],
      x: 1,
      y: 1,
      width: 3,
      height: 2,
    })) {
      try {
        const data = new DataView(block.data.buffer, block.data.byteOffset, block.data.length)
        for (let y = 0; y < block.height; y++)
          for (let i = 0; i < block.width * 2; i++)
            values.push(data.getInt16(y * block.stride + 2 * i))
      } finally {
        block.release?.()
      }
    }
  }
  return values
}
export const expectedSlc = [
  10, 0, 14, 47, 6, -512, -202, 12, 501, -13, 4444, 36, -222, 0, 14, 47, 6, -512, -202, 12, 501,
  -13, 4444, 36,
]

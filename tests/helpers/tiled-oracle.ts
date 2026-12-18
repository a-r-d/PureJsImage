import { geoReaders } from '../../src/geo/readers/all.ts'
import { renderBsbRgba } from '../../src/geo/readers/bsb.ts'
import { BlobSource } from '../../src/source.ts'
import type { nitfReferences } from './nitf-references.ts'
import { northwoodWindow } from './northwood.ts'
import type { tiledReferences } from './tiled-references.ts'

export async function digest(data: Uint8Array<ArrayBuffer>) {
  const hash = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, '0')).join('')
}

// The public file is supplied by the caller from its verified cache.
export async function verifyRaster(file: Blob, ref: (typeof tiledReferences)[number]) {
  const { name, width, height, expected, type, transform, noData } = ref
  const fail = (reason: string) => {
    throw Error(`${name} ${reason}`)
  }
  if ((await digest(new Uint8Array(await file.arrayBuffer()))) !== ref.input) fail('input hash')
  const selected = geoReaders.find((r) => r.descriptor.id === `purejsimage/geo/${ref.reader}`)
  const context = { primary: { id: ref.input, name, source: new BlobSource(file) } }
  if (!selected || !(await selected.probe(context)).confidence)
    throw Error(`Missing reader for ${name}`)
  const doc = await selected.open(context)
  try {
    const mapped = transform ? await doc.openDataset('grid') : undefined
    if (mapped && transform) {
      const { grid, bands, sampleType } = mapped.descriptor
      if (
        grid.width !== width ||
        grid.height !== height ||
        type !== sampleType ||
        bands.length !== expected.length ||
        grid.pixelRegistration !== (ref.reader === 'bag' ? 'pixel-is-point' : 'pixel-is-area')
      )
        fail('grid metadata')
      const marker = grid.noData
      if (
        ref.reader === 'pcidsk' ||
        ref.reader === 'lan' ||
        ref.reader === 'pcraster' ||
        ref.reader === 'nwt-grc'
      ) {
        if (ref.reader === 'nwt-grc') {
          const entries = bands[0]?.categories
          if (
            !bands[0]?.categorical ||
            entries?.length !== ref.categories.length ||
            mapped.descriptor.spatialReference.state !== 'unknown' ||
            doc.metadata.projection !== 'CoordSys Earth Projection 1, 0' ||
            marker.kind !== 'scalar' ||
            marker.value !== 0 ||
            ref.categories.some(
              ({ value, label, color }, i) =>
                entries[i]?.value !== value ||
                entries[i]?.label !== label ||
                entries[i]?.color !== color,
            )
          )
            fail('Northwood classes, palette or validity')
        }
        if (
          ref.reader === 'pcraster' &&
          (!bands[0]?.categorical ||
            bands[0].categories?.length !== 9 ||
            bands[0].categories[4]?.label !== 'Pit' ||
            mapped.descriptor.spatialReference.state !== 'unknown' ||
            doc.metadata.valueScale !== 'VS_LDD' ||
            marker.kind !== 'scalar' ||
            marker.value !== 255)
        )
          fail('PCRaster direction or missing code')
        if (ref.reader === 'lan') {
          const crs = mapped.descriptor.spatialReference
          const [a, , c, , , f] = grid.pixelToWorld
          if (
            crs.state !== 'unknown' ||
            crs.code !== undefined ||
            doc.metadata.bitsPerSample !== ref.bits ||
            doc.metadata.headerByteOrder !== 'little-endian' ||
            c + a / 2 !== 1.5 ||
            f + grid.pixelToWorld[4] / 2 !== 48.5
          )
            fail('LAN sample depth, registration or coordinate system')
        }
        if (
          (ref.noData === null && marker.kind !== 'none') ||
          transform.some((value, i) => grid.pixelToWorld[i] !== value) ||
          bands[0]?.colorInterpretation !== (ref.reader === 'nwt-grc' ? 'palette' : 'undefined') ||
          bands[0]?.noData !== (ref.noData ?? undefined) ||
          bands[0]?.sourceComponentIndex !== 0
        )
          fail('native byte band or mask')
        const select = (index: number) =>
          mapped.createView({
            levelId: mapped.descriptor.primaryLevelId,
            spatialDimensions: ['x', 'y'],
            nonSpatial: [],
            sourceBands: [index],
          })
        let rejected = false
        try {
          select(1)
        } catch (error) {
          if (!(error instanceof Error && 'code' in error && error.code === 'INVALID_INPUT'))
            throw error
          rejected = true
        }
        if (!rejected) fail('unexpected second band')
        const view = select(0)
        for (const { values, ...region } of ref.windows) {
          const actual = new Int16Array(region.width * region.height).fill(-1)
          for await (const t of view.readPixelRegion({ region })) {
            try {
              if (
                t.x < region.x ||
                t.y < region.y ||
                t.x + t.width > region.x + region.width ||
                t.y + t.height > region.y + region.height
              )
                fail('outside window')
              for (let y = 0; y < t.height; y++)
                for (let x = 0; x < t.width; x++) {
                  const i = (t.y + y - region.y) * region.width + t.x + x - region.x
                  if (actual[i] !== -1) fail('overlapping window')
                  actual[i] = Number(t.data[y * t.rowStrideElements + x])
                }
            } finally {
              t.release()
            }
          }
          if (actual.some((v, i) => v !== values[i])) fail('edge window')
        }
      }
      if (ref.reader === 'nwt-grd') {
        const raw = await doc.openDataset('codes')
        const display = await doc.openDataset('display')
        const band = raw.descriptor.bands[0]
        if (
          band?.scale !== ref.scale ||
          band.offset !== ref.offset ||
          band.noData !== 0 ||
          bands[0]?.noData !== ref.noData ||
          bands[0].scale !== undefined ||
          raw.descriptor.sampleType !== 'uint16' ||
          display.descriptor.sampleType !== 'uint8' ||
          display.descriptor.grid.noData.kind !== 'none' ||
          display.descriptor.bands.map((b) => b.colorInterpretation).join() !== 'red,green,blue'
        )
          fail('GRD dataset semantics')
        for (const { descriptor: d } of [raw, display, mapped]) {
          if (
            d.spatialReference.code !== ref.crs ||
            d.spatialReference.authority !== 'EPSG' ||
            d.grid.pixelRegistration !== 'pixel-is-area' ||
            ref.transform.some((v, i) => v !== d.grid.pixelToWorld[i])
          )
            fail('GRD registration')
        }
        const full = { x: 0, y: 0, width, height }
        const codes = await northwoodWindow(raw, [0], full)
        const bytes = new Uint8Array(codes.length * 3)
        const v = new DataView(bytes.buffer)
        for (const [i, code] of codes.entries()) {
          v.setUint16(i * 2, code)
          bytes[2 * codes.length + i] = code === 0 ? 0 : 255
        }
        if ((await digest(bytes)) !== ref.raw) fail('GRD codes or mask')
        const rgb = Uint8Array.from(await northwoodWindow(display, [0, 1, 2], full))
        if ((await digest(rgb)) !== ref.rgb) fail('GRD rendered RGB')
        for (const { values, codes, display: br, ...region } of ref.windows) {
          if (
            (await northwoodWindow(mapped, [0], region)).some((v, i) => v !== values[i]) ||
            (await northwoodWindow(raw, [0], region)).some((v, i) => v !== codes[i]) ||
            (await northwoodWindow(display, [2, 0], region)).some((v, i) => v !== br[i])
          )
            fail('GRD edge window')
        }
      }
      if (ref.reader === 'lcp') {
        const scales = [1, 1, 1, 1, 1, 0.1, 0.1, 0.01]
        const units = ['m', 'degree', 'degree', undefined, '%', 'm', 'm', 'kg/m³']
        if (
          marker.kind !== 'none' ||
          mapped.descriptor.spatialReference.state !== 'unknown' ||
          bands.some(
            (b, i) =>
              b.sourceComponentIndex !== i ||
              b.name !== ref.names[i] ||
              b.dataType !== 'int16' ||
              b.noData !== undefined ||
              b.categorical !== (i === 3) ||
              b.unit !== units[i] ||
              (b.scale ?? 1) !== scales[i],
          )
        )
          fail('LCP themes, units or mask')
        for (const { values, bands: sourceBands, ...region } of ref.windows) {
          const view = mapped.createView({
            levelId: mapped.descriptor.primaryLevelId,
            spatialDimensions: ['x', 'y'],
            nonSpatial: [],
            sourceBands,
          })
          let count = 0
          for await (const t of view.readPixelRegion({ region })) {
            try {
              if (
                !(t.data instanceof Int16Array) ||
                t.x !== region.x ||
                t.width !== region.width ||
                t.y !== region.y + count / (region.width * sourceBands.length) ||
                t.componentCount !== sourceBands.length
              )
                fail('LCP native window layout')
              for (let y = 0; y < t.height; y++)
                for (let x = 0; x < t.width * sourceBands.length; x++) {
                  if (t.data[y * t.rowStrideElements + x] !== values[count++])
                    fail('LCP window values')
                }
            } finally {
              t.release()
            }
          }
          if (count !== values.length) fail('incomplete LCP window')
        }
      }
      if (ref.reader === 'bag') {
        if (
          marker.kind !== 'components' ||
          marker.values.length !== bands.length ||
          bands.some(
            (band, i) =>
              band.name !== ref.bands[i] ||
              band.noData !== ref.noData[i] ||
              marker.values[i] !== ref.noData[i],
          )
        )
          fail('surface name or per-band no-data')
      } else if ((marker.kind === 'scalar' ? marker.value : null) !== noData) fail('no-data')
      for (const [i, v] of transform.entries())
        if (!(Math.abs((grid.pixelToWorld[i] ?? NaN) - v) < 1e-8)) fail('affine')
    } else if (doc.datasets.length || doc.pixelSpace?.datasets.length !== expected.length)
      fail('expected pixel arrays only')
    if (ref.reader === 'bsb') {
      const { controlPoints, maxResidualMetres } = doc.metadata
      if (ref.transform) {
        if (
          mapped?.descriptor.bands[0]?.colorInterpretation !== 'palette' ||
          !mapped.descriptor.diagnostics.some((d) => d.code === 'bsb-affine-fit') ||
          !Array.isArray(controlPoints) ||
          controlPoints.length !== ref.controlPoints.length ||
          typeof maxResidualMetres !== 'number' ||
          !(Math.abs(maxResidualMetres - ref.maxResidualMetres) < 1e-6)
        )
          throw Error('BSB registration')
        for (const [i, expectedPoint] of ref.controlPoints.entries()) {
          const point: unknown = controlPoints[i]
          if (typeof point !== 'object' || point === null) throw Error('Missing BSB control point')
          for (const [key, value] of Object.entries(expectedPoint)) {
            const actual: unknown = Reflect.get(point, key)
            const tolerance = key === 'easting' || key === 'northing' ? 1e-6 : 0
            if (typeof actual !== 'number' || !(Math.abs(actual - value) <= tolerance))
              fail('BSB control point')
          }
        }
      } else if (controlPoints !== undefined || maxResidualMetres !== undefined)
        fail('Unexpected BSB registration')
      const ds = mapped?.scientificDataset ?? (await doc.pixelSpace?.openDataset('palette'))
      if (!ds) throw Error('Missing BSB indices')
      for (const { values, ...region } of ref.windows) {
        const actual = new Int16Array(values.length).fill(-1)
        for await (const t of ds.readPlane({
          displayAxes: ['x', 'y'],
          fixedIndices: [],
          ...region,
        })) {
          try {
            if (
              t.x !== region.x ||
              t.width !== region.width ||
              t.height !== 1 ||
              t.y < region.y ||
              t.y >= region.y + region.height
            )
              fail('BSB window bounds')
            const start = (t.y - region.y) * t.width
            if (actual[start] !== -1) fail('BSB repeated row')
            actual.set(t.data.subarray(0, t.width), start)
          } finally {
            t.release?.()
          }
        }
        if (actual.some((v, i) => v !== values[i])) fail('BSB edge window')
      }
    }
    const bytes = type === 'uint8' ? 1 : type === 'int16' ? 2 : type === 'float64' ? 8 : 4
    for (const [band, hash] of expected.entries()) {
      const sentinel = ref.reader === 'bag' ? ref.noData[band] : ref.noData
      const count = width * height
      const output = new Uint8Array(count * (bytes + 1))
      const values = new DataView(output.buffer)
      const mask = output.subarray(count * bytes)
      let seen = 0
      function record(x: number, y: number, n: number) {
        const p = y * width + x
        if (x < 0 || x >= width || y < 0 || y >= height || mask[p])
          fail('missing or duplicate pixel')
        if (type === 'uint8') values.setUint8(p, n)
        else if (type === 'int16') values.setInt16(2 * p, n)
        else if (type === 'float64') values.setFloat64(8 * p, n)
        else if (type === 'float32') values.setFloat32(4 * p, n)
        else values.setInt32(4 * p, n)
        mask[p] = n === sentinel ? 1 : 255
        seen++
      }
      if (mapped) {
        const view = mapped.createView({
          levelId: mapped.descriptor.primaryLevelId,
          spatialDimensions: ['x', 'y'],
          nonSpatial: [],
          sourceBands: [band],
        })
        for await (const t of view.readPixelRegion({ region: { x: 0, y: 0, width, height } })) {
          try {
            for (let y = 0; y < t.height; y++)
              for (let x = 0; x < t.width; x++)
                record(t.x + x, t.y + y, Number(t.data[y * t.rowStrideElements + x]))
          } finally {
            t.release()
          }
        }
      } else {
        const arrays = doc.pixelSpace
        const id = arrays?.datasets[band]?.id
        if (!id || !arrays || type !== 'uint8') throw Error('Expected native byte band')
        const ds = await arrays.openDataset(id)
        const d = ds.descriptor
        if (
          d.sampleType !== type ||
          d.axes[0]?.length !== width ||
          d.axes[1]?.length !== height ||
          (d.noDataValue ?? null) !== noData
        )
          fail('array metadata')
        for await (const t of ds.readPlane({
          displayAxes: ['x', 'y'],
          fixedIndices: [],
          x: 0,
          y: 0,
          width,
          height,
        })) {
          try {
            for (let y = 0; y < t.height; y++)
              for (let x = 0; x < t.width; x++)
                record(t.x + x, t.y + y, t.data[y * t.stride + x] ?? NaN)
          } finally {
            t.release?.()
          }
        }
      }
      if (seen !== count) fail('incomplete band')
      if (ref.reader === 'pcraster') {
        // In this input every valid cell drains to the only pit at (22,29).
        const pit = 29 * width + 22
        if (output[pit] !== 5) fail('missing pit')
        let valid = 0
        for (let i = 0; i < count; i++) {
          if (output[i] === 255) continue
          valid++
          let j = i
          for (let step = 0; j !== pit; step++) {
            const code = output[j] ?? 0
            if (step >= count || code < 1 || code > 9 || code === 5)
              throw Error('Invalid PCRaster flow path')
            const x = (j % width) + ((code - 1) % 3) - 1
            const y = Math.floor(j / width) + 1 - Math.floor((code - 1) / 3)
            if (x < 0 || x >= width || y < 0 || y >= height)
              throw Error('PCRaster direction outside grid')
            j = y * width + x
          }
        }
        if (valid !== 4156) fail('PCRaster mask count')
      }
      if (ref.reader === 'bsb') {
        const colors = doc.metadata.paletteRgba
        if (!Array.isArray(colors) || (await digest(Uint8Array.from(colors))) !== ref.palette)
          fail('BSB palette')
        if ((await digest(renderBsbRgba(doc, output.subarray(0, count)))) !== ref.rgba)
          fail('BSB rendering')
      }
      for (let i = 0; i < mask.length; i++) if (mask[i] === 1) mask[i] = 0
      if ((await digest(output)) !== hash) fail(`sample or mask mismatch in band ${band}`)
    }
  } finally {
    await doc.close?.()
  }
  return width * height * expected.length
}

// Rasterio reports the I/Q pair as one complex64 band. Hash the interleaved
// big-endian float components, or interleaved bytes in file band order.
export async function verifyNitf(file: Blob, ref: (typeof nitfReferences)[number]) {
  const reader = geoReaders.find((r) => r.descriptor.id === 'purejsimage/geo/nitf')
  if (!reader || (await digest(new Uint8Array(await file.arrayBuffer()))) !== ref.input)
    throw Error('Missing NITF reader or incorrect input')
  const context = { primary: { id: ref.input, name: ref.name, source: new BlobSource(file) } }
  if (!(await reader.probe(context)).confidence) throw Error('Missing NITF probe')
  const doc = await reader.open(context)
  try {
    let samples = 0
    if (
      ref.transform
        ? doc.datasets.length !== 1 || doc.pixelSpace
        : doc.datasets.length || doc.pixelSpace?.datasets.length !== ref.images.length
    )
      throw Error('NITF registration or image count')
    for (const [i, image] of ref.images.entries()) {
      const { width, height, dtype, count } = image
      const grid = ref.transform ? await doc.openDataset('grid') : undefined
      if (grid && ref.transform) {
        const geometry = grid.descriptor.grid
        if (
          geometry.noData.kind !== 'none' ||
          geometry.pixelRegistration !== 'pixel-is-area' ||
          ref.transform.some(
            (v, j) => !(Math.abs(v - (geometry.pixelToWorld[j] ?? NaN)) < 1e-10),
          ) ||
          grid.descriptor.bands.map((b) => b.colorInterpretation).join() !== 'red,green,blue'
        )
          throw Error('NITF affine or bands')
      }
      const ds = grid?.scientificDataset ?? (await doc.pixelSpace?.openDataset(`image-${i + 1}`))
      if (!ds) throw Error('Missing NITF image')
      const d = ds.descriptor
      const complex = dtype === 'complex64'
      if (
        d.sampleType !== (complex ? 'float32' : 'uint8') ||
        d.noDataValue !== undefined ||
        d.components.length !== (complex ? 2 : count) ||
        d.axes[0]?.length !== width ||
        d.axes[1]?.length !== height ||
        (complex && d.components.map((c) => c.id).join() !== 'I,Q')
      )
        throw Error('NITF array metadata')
      const stride = complex ? 8 : count
      const bytes = new Uint8Array(width * height * stride)
      const seen = new Uint8Array(width * height)
      for await (const t of ds.readPlane({ displayAxes: ['x', 'y'], fixedIndices: [] })) {
        try {
          for (let y = 0; y < t.height; y++) {
            const p = (t.y + y) * width + t.x
            if (
              t.x < 0 ||
              t.y < 0 ||
              t.x + t.width > width ||
              t.y + t.height > height ||
              seen.subarray(p, p + t.width).includes(1)
            )
              throw Error('Invalid NITF block')
            seen.fill(1, p, p + t.width)
            bytes.set(t.data.subarray(y * t.stride, y * t.stride + t.width * stride), p * stride)
          }
        } finally {
          t.release?.()
        }
      }
      if (seen.includes(0) || (await digest(bytes)) !== image.expected)
        throw Error(`${ref.name} NITF image ${i + 1}`)
      samples += width * height * d.components.length
    }
    return samples
  } finally {
    await doc.close?.()
  }
}

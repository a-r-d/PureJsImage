import { invalidInput } from '../errors.ts'
import type { EvidenceContext } from '../evidence.ts'
import type { NormalizedScientificPlaneReadRequest, ScientificDataset } from './dataset.ts'
import type { MultidimensionalRasterDataset, RasterPlaneRequest } from './legacy-dataset.ts'
import {
  type NumericArray,
  type NumericSampleType,
  type NumericTile,
  nativeView,
  rasterBlockToNumericTile,
  resolveNumericTileSource,
  validateNumericTile,
} from './numeric-tile.ts'
import { type ScalarNoData, usableScalar } from './scalar-no-data.ts'
import { TileBand } from './tile-band.ts'

type Region = Pick<NormalizedScientificPlaneReadRequest, 'x' | 'y' | 'width' | 'height'>

/** Borrowed until the next strip. Full-width input keeps its original storage and stride. */
export interface ScalarStrip extends Region {
  readonly data: Exclude<NumericArray, BigInt64Array | BigUint64Array>
  readonly rowStrideElements: number
}

/** Keep the arithmetic shared by both plane reducers in one synchronous loop. */
export function accumulateScalarStrip(
  strip: ScalarStrip,
  missing: ScalarNoData,
  sums: Float64Array,
  offset: number,
) {
  const { width, height, rowStrideElements, data } = strip
  for (let row = 0; row < height; row++) {
    let index = row * rowStrideElements
    for (let x = 0; x < width; x++, offset++) {
      const value = data[index++] ?? Number.NaN
      sums[offset] = usableScalar(value, missing) ? (sums[offset] ?? 0) + value : Number.NaN
    }
  }
}

const numericValues = (data: NumericArray) => {
  if (data instanceof BigInt64Array || data instanceof BigUint64Array) {
    throw invalidInput('Scientific 64-bit integer values must be exactly convertible to float64')
  }
  return data
}

// Partial tiles arrive left to right, possibly split vertically across multiple reads.
// Only release complete rows to statistics, display and derived datasets.
async function* scalarStrips(
  tiles: AsyncIterable<NumericTile>,
  region: Region,
): AsyncGenerator<ScalarStrip> {
  const { x, width } = region
  let y = region.y
  let band: TileBand | undefined
  let scratch: Uint8Array | undefined
  let sampleType: NumericSampleType | undefined
  let stripHeight = 0
  for await (const tile of tiles) {
    try {
      validateNumericTile(tile)
      sampleType ??= tile.sampleType
      if (
        tile.componentCount !== 1 ||
        sampleType !== tile.sampleType ||
        tile.x < x ||
        tile.y < y ||
        tile.x + tile.width > x + width ||
        tile.y + tile.height > region.y + region.height
      )
        throw invalidInput('Incompatible scalar plane block')
      const data = numericValues(tile.data)
      if (!band && tile.width === width) {
        if (tile.y !== y) throw invalidInput('Scientific rows are out of order')
        yield { x, y, width, height: tile.height, data, rowStrideElements: tile.rowStrideElements }
        y += tile.height
        continue
      }
      if (!band) {
        band = new TileBand(scratch)
        stripHeight = tile.height
        scratch = undefined
      }
      const size = data.BYTES_PER_ELEMENT
      const block = {
        width: tile.width,
        height: tile.height,
        stride: tile.rowStrideElements * size,
        data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
      }
      if (band.append(block, tile.x - x, tile.y - y, width * size, size, 8 * 1024 * 1024)) {
        scratch = band.data
        const values = numericValues(nativeView(scratch, sampleType))
        // Preserve the reader's strip height so spectral math does not retain
        // a full band for every channel when tiles are tall.
        for (let row = 0; row < band.height; row += stripHeight) {
          const height = Math.min(stripHeight, band.height - row)
          yield {
            x,
            y: y + row,
            width,
            height,
            rowStrideElements: width,
            data: values.subarray(row * width, (row + height) * width),
          }
        }
        y += band.height
        band = undefined
      }
    } finally {
      tile.release()
    }
  }
  if (band || y !== region.y + region.height)
    throw invalidInput('Scientific dataset emitted an incomplete plane')
}

export function readScalarStrips(
  dataset: ScientificDataset,
  request: NormalizedScientificPlaneReadRequest,
  evidence?: EvidenceContext,
): AsyncIterable<ScalarStrip> {
  const { sampleType } = dataset.descriptor
  const conversion =
    sampleType === 'uint64' || sampleType === 'int64'
      ? { targetSampleType: 'float64' as const }
      : {}
  const source = resolveNumericTileSource(dataset, {
    ...conversion,
    ...(evidence === undefined ? {} : { evidence }),
  })
  return scalarStrips(source.readNumericTiles({ ...request, ...conversion }), request)
}

export function readLegacyScalarStrips(
  dataset: MultidimensionalRasterDataset,
  request: Readonly<RasterPlaneRequest>,
): AsyncIterable<ScalarStrip> {
  async function* tiles() {
    for await (const block of dataset.readPlane(request)) {
      const type = block.format.sampleType
      yield rasterBlockToNumericTile(block, {
        ...(type === 'uint64' || type === 'int64' ? { targetSampleType: 'float64' } : {}),
        ...(request.signal === undefined ? {} : { signal: request.signal }),
      })
    }
  }
  return scalarStrips(tiles(), {
    x: request.x ?? 0,
    y: request.y ?? 0,
    width: request.width ?? dataset.sizeX,
    height: request.height ?? dataset.sizeY,
  })
}

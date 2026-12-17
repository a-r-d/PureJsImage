import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { checkExtent, uint64, viewOf } from './microscopy-shared.ts'

const ascii = new TextDecoder()
export const cziLabel = (bytes: Uint8Array) => {
  let length = bytes.length
  while (length && bytes[length - 1] === 0) length--
  return ascii.decode(bytes.subarray(0, length))
}

export interface CziTile {
  readonly entry: Uint8Array
  readonly position: number
  readonly compression: number
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly mosaic: number | undefined
}

interface DirectoryTile extends CziTile {
  readonly z: number
  readonly c: number
  readonly t: number
  readonly scale: number
  readonly pixelType: number
}

export const cziScenes = (bytes: Uint8Array, count: number) => {
  const view = viewOf(bytes)
  let offset = 0
  const scenes = new Map<number, DirectoryTile[]>()
  for (let i = 0; i < count; i++) {
    checkExtent(offset, 32, bytes.length)
    const start = offset
    const compression = view.getUint32(offset + 18, true)
    if (view.getUint16(offset) !== 0x4456 || view.getUint32(offset + 14, true) !== 0)
      throw unsupportedOperation('CZI requires single-file DV subblocks')
    if (compression !== 0 && compression !== 5 && compression !== 6)
      throw unsupportedOperation('CZI requires uncompressed or Zstandard subblocks')
    const pixelType = view.getUint32(offset + 2, true)
    const position = uint64(view, offset + 6)
    const rank = view.getUint32(offset + 28, true)
    if (rank < 2 || rank > 16) throw invalidInput('Invalid CZI rank')
    offset += 32
    checkExtent(offset, 20 * rank, bytes.length)
    const coordinates = new Map<string, number>()
    let width = 0,
      height = 0,
      scale = 0
    for (let n = 0; n < rank; n++, offset += 20) {
      const axis = cziLabel(bytes.subarray(offset, offset + 4))
      const origin = view.getInt32(offset + 4, true)
      const size = view.getInt32(offset + 8, true)
      const stored = view.getInt32(offset + 16, true)
      if (coordinates.has(axis) || size < 1 || stored < 1)
        throw invalidInput('Invalid CZI dimension')
      coordinates.set(axis, origin)
      if (axis === 'X' || axis === 'Y') {
        const factor = size / stored
        if (!Number.isInteger(factor) || (scale && factor !== scale))
          throw unsupportedOperation('CZI requires equal integer XY downsampling')
        scale = factor
        if (axis === 'X') width = stored
        else height = stored
      } else if (
        size !== 1 ||
        stored !== 1 ||
        origin < 0 ||
        (origin !== 0 && !['Z', 'C', 'T', 'M', 'S'].includes(axis))
      ) {
        throw unsupportedOperation('Unsupported CZI non-spatial dimension')
      }
    }
    const x = coordinates.get('X')
    const y = coordinates.get('Y')
    if (x === undefined || y === undefined) throw invalidInput('Missing CZI XY dimensions')
    const scene = coordinates.get('S') ?? 0
    const tiles = scenes.get(scene) ?? []
    tiles.push({
      entry: bytes.subarray(start, offset),
      position,
      pixelType,
      compression,
      x,
      y,
      width,
      height,
      scale,
      mosaic: coordinates.get('M'),
      z: coordinates.get('Z') ?? 0,
      c: coordinates.get('C') ?? 0,
      t: coordinates.get('T') ?? 0,
    })
    scenes.set(scene, tiles)
  }
  return scenes
}

// Sweep the horizontal boundaries once. A gap at any height cannot be filled
// with zero without inventing measurements. Overlaps need explicit tile order.
const validateCoverage = (tiles: CziTile[], width: number, height: number) => {
  if (tiles.length === 1) {
    const tile = tiles[0]
    if (tile?.x !== 0 || tile.y !== 0 || tile.width !== width || tile.height !== height)
      throw unsupportedOperation('Incomplete CZI plane')
    return
  }
  const indices = new Set(tiles.map((tile) => tile.mosaic))
  const ordered = !indices.has(undefined) && indices.size === tiles.length
  const starts = new Map<number, CziTile[]>()
  const edges = new Set([0, height])
  for (const tile of tiles) {
    const row = starts.get(tile.y) ?? []
    row.push(tile)
    starts.set(tile.y, row)
    edges.add(tile.y)
    edges.add(tile.y + tile.height)
  }
  let work = 0
  let active: CziTile[] = []
  for (const y of [...edges].sort((a, b) => a - b)) {
    if (y === height) break
    active = active.filter((t) => t.y + t.height > y).concat(starts.get(y) ?? [])
    work += active.length
    if (work > 1_048_576) throw limitExceeded('CZI tile coverage exceeds the work limit')
    active.sort((a, b) => a.x - b.x)
    let right = 0
    for (const tile of active) {
      if (tile.x > right) throw unsupportedOperation('CZI mosaic has gaps')
      if (tile.x < right && !ordered)
        throw unsupportedOperation('Overlapping CZI tiles need distinct M indices')
      right = Math.max(right, tile.x + tile.width)
    }
    if (right !== width) throw unsupportedOperation('Incomplete CZI mosaic')
  }
  tiles.sort((a, b) => (a.mosaic ?? 0) - (b.mosaic ?? 0))
}

export const cziLayout = (tiles: readonly DirectoryTile[]) => {
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity,
    channels = 1,
    depth = 1,
    times = 1
  const pixelType = tiles[0]?.pixelType
  const sampleType =
    pixelType === 0 ? 'uint8' : pixelType === 1 ? 'uint16' : pixelType === 2 ? 'float32' : undefined
  if (!sampleType) throw unsupportedOperation('CZI requires Gray8, Gray16 or Gray32Float')
  const scales = new Map<number, DirectoryTile[]>()
  for (const tile of tiles) {
    if (tile.pixelType !== pixelType)
      throw unsupportedOperation('Mixed CZI pixel types within one scene')
    if (tile.scale === 1) {
      left = Math.min(left, tile.x)
      top = Math.min(top, tile.y)
      right = Math.max(right, tile.x + tile.width)
      bottom = Math.max(bottom, tile.y + tile.height)
    }
    channels = Math.max(channels, tile.c + 1)
    depth = Math.max(depth, tile.z + 1)
    times = Math.max(times, tile.t + 1)
    const level = scales.get(tile.scale) ?? []
    level.push(tile)
    scales.set(tile.scale, level)
  }
  if (!scales.has(1)) throw unsupportedOperation('Missing CZI full resolution')
  const levels = []
  for (const [scale, entries] of [...scales].sort(([a], [b]) => a - b)) {
    const width = Math.ceil((right - left) / scale)
    const height = Math.ceil((bottom - top) / scale)
    const planes = new Map<number, CziTile[]>()
    for (const tile of entries) {
      const x = (tile.x - left) / scale
      const y = (tile.y - top) / scale
      if (
        !Number.isInteger(x) ||
        !Number.isInteger(y) ||
        x < 0 ||
        y < 0 ||
        x + tile.width > width ||
        y + tile.height > height
      )
        throw unsupportedOperation('Misaligned CZI pyramid')
      const key = tile.c + channels * (tile.z + depth * tile.t)
      const plane = planes.get(key) ?? []
      plane.push({ ...tile, x, y })
      planes.set(key, plane)
    }
    if (planes.size !== channels * depth * times)
      throw unsupportedOperation('CZI requires a complete ZCT grid per level')
    for (const plane of planes.values()) validateCoverage(plane, width, height)
    levels.push({ width, height, scale, planes })
  }
  const rawPlanes =
    tiles.length === channels * depth * times && tiles.every((tile) => tile.compression === 0)
  return { sampleType, levels, channels, depth, times, left, top, rawPlanes } as const
}

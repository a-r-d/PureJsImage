import { crc32, deflateSync } from 'node:zlib'

const chunk = (type: string, bytes: Uint8Array): Buffer => {
  const result = Buffer.alloc(bytes.length + 12)
  result.writeUInt32BE(bytes.length)
  result.write(type, 4)
  result.set(bytes, 8)
  result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4)
  return result
}

// 3 × 2 checkerboard of index zero and the largest possible index. The palette
// contains just the first color. Adam7 visits the first row in x order 0, 2, 1.
export const indexedPng = (
  depth: 1 | 2 | 4 | 8,
  interlaced: boolean,
  transparency: boolean,
  variant: 'missing' | 'malformed' | 'long-alpha' | 'extra-row' | 'animation' | 'normal' = 'normal',
): Buffer => {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(3)
  header.writeUInt32BE(2, 4)
  header[8] = depth
  header[9] = 3
  header[12] = Number(interlaced)
  const chunks = [Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header)]
  if (variant !== 'missing') {
    const palette = variant === 'malformed' ? [44, 88] : [44, 88, 187]
    chunks.push(chunk('PLTE', Uint8Array.from(palette)))
  }
  if (transparency) {
    const alpha = variant === 'long-alpha' ? [127, 0] : [127]
    chunks.push(chunk('tRNS', Uint8Array.from(alpha)))
  }
  if (variant === 'animation') {
    const control = Buffer.alloc(8)
    control.writeUInt32BE(1)
    const frame = Buffer.alloc(26)
    frame.writeUInt32BE(3, 4)
    frame.writeUInt32BE(2, 8)
    chunks.push(chunk('acTL', control), chunk('fcTL', frame))
  }
  const high = (1 << depth) - 1
  const row = (...indices: number[]) => {
    const bytes = Buffer.alloc(1 + Math.ceil((indices.length * depth) / 8))
    for (const [x, index] of indices.entries()) {
      const position = 1 + ((x * depth) >> 3)
      bytes[position] = (bytes[position] ?? 0) | (index << (8 - depth - ((x * depth) % 8)))
    }
    return bytes
  }
  const rows = interlaced ? [row(0), row(0), row(high)] : [row(0, high, 0)]
  rows.push(row(high, 0, high))
  if (variant === 'extra-row') rows.push(row(0, 0, 0))
  chunks.push(chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0)))
  return Buffer.concat(chunks)
}

export const expectedIndexedRgba = (transparency: boolean): number[] => {
  const color = [44, 88, 187, transparency ? 127 : 255]
  const black = [0, 0, 0, 255]
  return [color, black, color, black, color, black].flat()
}

// Several rows with different contents expose writes across block boundaries.
export const paletteRows = (
  width: number,
  height: number,
  count: number,
  alpha: boolean,
  bad?: readonly number[],
): Buffer => {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 3
  const colors = Uint8Array.from({ length: count * 3 }, (_, i) => (i * 37 + 91) & 255)
  const rows = Buffer.alloc((width + 1) * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) rows[y * (width + 1) + 1 + x] = (x * 71 + y * 109) % count
  }
  if (bad) rows.set(bad, 1)
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('PLTE', colors),
    ...(alpha ? [chunk('tRNS', Uint8Array.of(0, 127))] : []),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

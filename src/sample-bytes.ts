export const littleEndian = new Uint8Array(Uint16Array.of(1).buffer)[0] === 1

// The pipeline uses big-endian bytes. Swap bytes, not values, to preserve float bits.
export const swapSampleBytes = (bytes: Uint8Array, size: number): void => {
  if (!littleEndian || size === 1) return
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (size === 2) {
    for (let i = 0; i < bytes.length; i += 2) view.setUint16(i, view.getUint16(i, true))
  } else {
    for (let i = 0; i < bytes.length; i += 4) view.setUint32(i, view.getUint32(i, true))
  }
}

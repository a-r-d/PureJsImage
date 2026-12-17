// h5py 3.16 read_direct_chunk for uint32 [0, 1, 2, 3, 4], chunks=(5,),
// scaleoffset=0, shuffle=True. The last three bytes are unshuffled.
export const shuffledScaleOffsetChunk = () => {
  const params = [2, 0, 5, 0, 4, 0, 0, 1, ...new Uint32Array(12)]
  return {
    encoded: Uint8Array.of(3, 8, 0, 0, 0, 0, 1, ...new Uint8Array(14), 224, 166),
    pipeline: {
      version: 2,
      filters: [
        { id: 6, optional: false, name: undefined, clientData: params },
        { id: 2, optional: false, name: undefined, clientData: [4] },
      ],
    },
    datatype: {
      kind: 'integer',
      version: 1,
      byteLength: 4,
      byteOrder: 'little-endian',
      signed: false,
      bitOffset: 0,
      bitPrecision: 32,
      lowPadding: 0,
      highPadding: 0,
    },
  } as const
}

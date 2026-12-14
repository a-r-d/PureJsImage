import { createXisfReader } from '../../src/scientific/readers/xisf.ts'
import { MemorySource } from '../../src/source.ts'

export const openInlineDataset = async (
  encoding: string,
  data: string,
  maxBlockBytes: number,
  width: number,
) => {
  const header = new TextEncoder().encode(
    `<xisf version="1.0"><Image geometry="${width}:1:1" sampleFormat="UInt8" location="inline:${encoding}">${data}</Image></xisf>`,
  )
  const bytes = new Uint8Array(16 + header.length)
  bytes.set(new TextEncoder().encode('XISF0100'))
  new DataView(bytes.buffer).setUint32(8, header.length, true)
  bytes.set(header, 16)
  const reader = createXisfReader({ limits: { maxBlockBytes } })
  const doc = await reader.open({ primary: { id: 'image', source: new MemorySource(bytes) } })
  return doc.openDataset('image-0')
}

export const openImage = async (encoding: string, data: string, maxBlockBytes: number) => {
  const dataset = await openInlineDataset(encoding, data, maxBlockBytes, 2)
  const samples: number[] = []
  for await (const block of dataset.readPlane({ displayAxes: ['x', 'y'], fixedIndices: [] })) {
    samples.push(...block.data)
    block.release?.()
  }
  return samples
}

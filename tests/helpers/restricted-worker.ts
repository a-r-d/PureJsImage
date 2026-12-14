// Exercise feature selection at import time in a fresh realm for each combination.
const mask = Number(new URL(location.href).searchParams.get('mask'))
const remove = (target: object, name: string) => {
  if (!Reflect.deleteProperty(target, name) || name in target)
    throw new Error(`Could not disable ${name}`)
}
remove(globalThis, 'WebAssembly')
// Worker globals may inherit fetch from the worker scope prototype.
Object.defineProperty(globalThis, 'fetch', { value: undefined })
Object.defineProperty(navigator, 'storage', { value: undefined })
if (mask & 1) remove(DataView.prototype, 'getFloat16')
if (mask & 2) remove(Uint8Array, 'fromHex')
if (mask & 4) remove(Uint8Array, 'fromBase64')

let blocked = false
try {
  new Function('return 1')
} catch (error) {
  blocked = error instanceof EvalError
}

const { rasterBlockToNumericTile } = await import('purejsimage/scientific')
const { createScientificFileContext } = await import('purejsimage/scientific/browser')
const { xisfReader } = await import('purejsimage/scientific/readers/xisf')
const tile = rasterBlockToNumericTile({
  x: 0,
  y: 0,
  width: 2,
  height: 1,
  stride: 4,
  format: { sampleType: 'float16', channels: 1, planar: false },
  data: Uint8Array.of(0x3c, 0, 0xc0, 0),
})
if (!(tile.data instanceof Float32Array)) throw new Error('Unexpected half storage')
const samples = Array.from(tile.data)
tile.release()

const xml = `<xisf version="1.0">
  <Image geometry="2:1:1" sampleFormat="UInt8" location="inline:base64">AQI=</Image>
  <Image geometry="2:1:1" sampleFormat="UInt8" location="inline:hex">0304</Image>
</xisf>`
const header = new Uint8Array(16)
header.set(new TextEncoder().encode('XISF0100'))
new DataView(header.buffer).setUint32(8, xml.length, true)
const file = new File([header, xml], 'inline.xisf')
const doc = await xisfReader.open(createScientificFileContext(file))
for (const id of ['image-0', 'image-1']) {
  const dataset = await doc.openDataset(id)
  for await (const block of dataset.readPlane({ displayAxes: ['x', 'y'], fixedIndices: [] })) {
    samples.push(...block.data)
    block.release?.()
  }
}
postMessage({ blocked, samples, isolated: crossOriginIsolated })

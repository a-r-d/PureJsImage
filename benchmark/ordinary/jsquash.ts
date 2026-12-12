import decode, { init as initDecode } from '@jsquash/jpeg/decode.js'
import encode, { init as initEncode } from '@jsquash/jpeg/encode.js'
import resize, { initResize } from '@jsquash/resize'

const load = (url: string) => WebAssembly.compileStreaming(fetch(url))
const ready = Promise.all([
  load('/mozjpeg_dec.wasm').then(initDecode),
  load('/mozjpeg_enc.wasm').then(initEncode),
  load('/squoosh_resize_bg.wasm').then(initResize),
])
export async function thumbnail(input: ArrayBuffer) {
  await ready
  const image = await decode(input)
  const small = await resize(image, {
    width: 800,
    height: 600,
    method: 'lanczos3',
    linearRGB: false,
  })
  return new Uint8Array(await encode(small, { quality: 80 }))
}

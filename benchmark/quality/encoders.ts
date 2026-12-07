import { readFile } from 'node:fs/promises'
import encodeAvif, { init as initAvif } from '@jsquash/avif/encode.js'
import encodeJpeg, { init as initJpeg } from '@jsquash/jpeg/encode.js'
import encodeJxl, { init as initJxl } from '@jsquash/jxl/encode.js'
import encodeWebp, { init as initWebp } from '@jsquash/webp/encode.js'
import { Image as JsImage, encode as encodeJsImage } from 'image-js'
import { Image as ImageScript } from 'imagescript'
import { Jimp, JimpMime } from 'jimp'
import jpeg from 'jpeg-js'
import sharp from 'sharp'
import Vips from 'wasm-vips'
import { wasmJpegAccelerator } from '../../src/accelerator-entries/wasm-jpeg-node.ts'
import { wasmWebpAccelerator } from '../../src/accelerator-entries/wasm-webp-node.ts'
import { avifCodec } from '../../src/codec-entries/avif.ts'
import { jpegCodec } from '../../src/codec-entries/jpeg.ts'
import { jpegxlCodec } from '../../src/codec-entries/jpegxl.ts'
import { netpbmCodec } from '../../src/codec-entries/netpbm.ts'
import { webpCodec } from '../../src/codec-entries/webp.ts'
import { type AvifEncodeOptions, createImageLibrary } from '../../src/index.ts'
import type { Format, Series } from './model.ts'

export interface Raster {
  rgb: Buffer
  rgba: Buffer
  width: number
  height: number
}

interface Encoder {
  name: string
  parameter: Series['parameter']
  settings: readonly number[]
  encode(setting: number | null): Promise<Uint8Array> | Uint8Array
}

const quality = [1, 20, 40, 50, 60, 75, 80, 90, 95, 99, 100]
const zeroBasedQuality = [0, ...quality.slice(1)]
const codecs = [netpbmCodec, jpegCodec, webpCodec, avifCodec, jpegxlCodec]
const reference = createImageLibrary(codecs)
const accelerated = createImageLibrary({
  codecs,
  accelerators: [wasmJpegAccelerator, wasmWebpAccelerator],
})

async function loadSquash(format: Format) {
  const filename = { jpeg: 'mozjpeg', webp: 'webp', avif: 'avif', jxl: 'jxl' }[format]
  const wasm = await readFile(
    new URL(`codec/enc/${filename}_enc.wasm`, import.meta.resolve(`@jsquash/${format}`)),
  )
  // The JXL package accepts the raw binary in its module options.
  if (format === 'jxl') await initJxl({ wasmBinary: wasm })
  else {
    const module = await WebAssembly.compile(wasm)
    if (format === 'jpeg') await initJpeg(module)
    if (format === 'webp') await initWebp(module)
    if (format === 'avif') await initAvif(module)
  }
}

export async function loadEncoders(selected: readonly Format[]) {
  for (const format of selected) await loadSquash(format)
  const vips = await Vips({ dynamicLibraries: ['vips-jxl.wasm', 'vips-heif.wasm'] })
  vips.concurrency(1)
  vips.Cache.max(0)
  if (!('fromBase64' in Uint8Array)) {
    Object.defineProperty(Uint8Array, 'fromBase64', {
      configurable: true,
      value: (s: string) => Uint8Array.from(Buffer.from(s, 'base64')),
    })
  }
  const tsAvif = selected.includes('avif') ? await import('@stacksjs/ts-avif') : undefined
  return {
    vipsVersion: [0, 1, 2].map((i) => vips.version(i)).join('.'),
    close: () => vips.shutdown(),
    decodeJxl(file: Uint8Array) {
      const image = vips.Image.jxlloadBuffer(file, { fail_on: 'warning' })
      try {
        return image.pngsaveBuffer().slice()
      } finally {
        image.delete()
      }
    },
    async forRaster(format: Format, { rgb, rgba, width, height }: Raster) {
      const encoders: Encoder[] = []
      const add = (
        name: string,
        encode: Encoder['encode'],
        settings = quality,
        parameter: Series['parameter'] = 'quality',
      ) => {
        encoders.push({ name, encode, settings, parameter })
      }
      // Wrap normalized samples verbatim. Opaque RGBA (PAM) exercises the WebP
      // accelerator's RGB-to-YUV kernel. The RGB (PPM) inputs have no alpha plane.
      const inputBytes =
        format === 'webp'
          ? Buffer.concat([
              Buffer.from(
                `P7\nWIDTH ${width}\nHEIGHT ${height}\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n`,
              ),
              rgba,
            ])
          : Buffer.concat([Buffer.from(`P6\n${width} ${height}\n255\n`), rgb])
      for (const [name, library] of [
        ['PureJsImage TS', reference],
        ['PureJsImage WASM', accelerated],
      ] as const) {
        if (library === accelerated && format !== 'jpeg' && format !== 'webp') continue
        const input = await library.open(inputBytes)
        if (format === 'jxl') {
          add(
            name,
            (d) =>
              (d === null
                ? input.jpegxl()
                : input.jpegxl({ mode: 'lossy', distance: d })
              ).toBuffer(),
            [25, 15, 8, 4, 2, 1, 0.5, 0.25],
            'distance',
          )
        } else if (format === 'avif') {
          // Fixed-quantization releases ignore quality. Probe both ends so a
          // future quality-aware implementation gets the sweep on the next run.
          const encode = (q: number | null) => {
            const options: AvifEncodeOptions & { quality?: number } =
              q === null ? {} : { quality: q }
            return input.avif(options).toBuffer()
          }
          const adjustable = Buffer.compare(await encode(1), await encode(100)) !== 0
          add(name, encode, adjustable ? quality : [])
        } else {
          add(name, (q) => input[format](q === null ? {} : { quality: q }).toBuffer())
        }
        if (format === 'jpeg' && library === reference) {
          add('PureJsImage TS optimized', (q) =>
            input.jpeg(q === null ? { optimize: true } : { quality: q, optimize: true }).toBuffer(),
          )
        }
      }
      const raw = { width, height, channels: 3 as const }
      if (format !== 'jxl' || sharp.format.jxl.output.buffer) {
        add('Sharp', (q) =>
          sharp(rgb, { raw })
            [format](q === null ? {} : { quality: q })
            .toBuffer(),
        )
      }
      const pixels = {
        data: Uint8ClampedArray.from(rgba),
        width,
        height,
        colorSpace: 'srgb' as const,
      }
      add(
        'jSquash',
        async (q) => {
          const opts = q === null ? {} : { quality: q }
          if (format === 'jpeg') return new Uint8Array(await encodeJpeg(pixels, opts))
          if (format === 'webp') return new Uint8Array(await encodeWebp(pixels, opts))
          if (format === 'avif') return new Uint8Array(await encodeAvif(pixels, opts))
          return new Uint8Array(await encodeJxl(pixels, opts))
        },
        zeroBasedQuality,
      )
      const image = new ImageScript(width, height)
      image.bitmap = rgba
      add('ImageScript', (q) => {
        const opts = { threads: 1, ...(q === null ? {} : { quality: q }) }
        if (format === 'jpeg') return image.encodeJPEG(opts)
        if (format === 'webp') return image.encodeWebP(opts)
        if (format === 'avif') return image.encodeAVIF(opts)
        return image.encodeJXL(opts)
      })
      add(
        'wasm-vips',
        (q) => {
          const memory = vips.Image.newFromMemory(rgb, width, height, 3, vips.BandFormat.uchar)
          const tagged = memory.copy({ interpretation: 'srgb' })
          try {
            const opts = q === null ? {} : { Q: q }
            if (format === 'jpeg') return tagged.jpegsaveBuffer(opts).slice()
            if (format === 'webp') return tagged.webpsaveBuffer(opts).slice()
            if (format === 'avif')
              return tagged.heifsaveBuffer({ ...opts, compression: 'av1' }).slice()
            return tagged.jxlsaveBuffer(opts).slice()
          } finally {
            tagged.delete()
            memory.delete()
          }
        },
        quality,
        'Q',
      )
      if (format === 'jpeg') {
        const jimp = new Jimp({ data: rgba, width, height })
        add('Jimp', (q) => jimp.getBuffer(JimpMime.jpeg, q === null ? {} : { quality: q }))
        const js = new JsImage(width, height, { colorModel: 'RGBA', data: rgba })
        add('image-js', (q) =>
          encodeJsImage(js, { format: 'jpeg', encoderOptions: q === null ? {} : { quality: q } }),
        )
        add('jpeg-js', (q) => jpeg.encode({ data: rgba, width, height }, q ?? undefined).data)
      }
      if (format === 'avif' && tsAvif) {
        add(
          'ts-avif',
          (q) => tsAvif.encode({ data: rgba, width, height }, q === null ? {} : { quality: q }),
          zeroBasedQuality,
        )
      }
      return encoders
    },
  }
}

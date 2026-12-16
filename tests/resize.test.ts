import { createHash } from 'node:crypto'
import { PNG } from 'pngjs'
import { describe, expect, it } from 'vitest'

import type { ResizeOptions } from '../src/index.ts'
import type { PixelBlock } from '../src/pixel.ts'
import { createResizeTransform } from '../src/resize.ts'
import { Image } from './image-library.ts'

type Pixel = readonly [red: number, green: number, blue: number, alpha: number]

const png = (width: number, height: number, pixel: (x: number, y: number) => Pixel): Buffer => {
  const image = new PNG({ width, height })
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4
      const [red, green, blue, alpha] = pixel(x, y)
      image.data[offset] = red
      image.data[offset + 1] = green
      image.data[offset + 2] = blue
      image.data[offset + 3] = alpha
    }
  }
  return PNG.sync.write(image, { colorType: 6, inputColorType: 6, bitDepth: 8 })
}

const pixelAt = (image: PNG, x: number, y: number): Pixel => {
  const offset = (y * image.width + x) * 4
  return [
    image.data[offset] ?? -1,
    image.data[offset + 1] ?? -1,
    image.data[offset + 2] ?? -1,
    image.data[offset + 3] ?? -1,
  ]
}

const execute = async (input: Uint8Array, options: ResizeOptions): Promise<PNG> =>
  PNG.sync.read(await (await Image.open(input)).resize(options).png().toBuffer())

describe('streaming resize', () => {
  it('resizes with nearest-neighbor sampling', async () => {
    const colors = [
      [255, 0, 0, 255],
      [0, 255, 0, 255],
      [0, 0, 255, 255],
      [255, 255, 255, 255],
    ] as const
    const output = await execute(
      png(2, 2, (x, y) => colors[y * 2 + x] ?? colors[0]),
      {
        width: 4,
        height: 4,
        fit: 'fill',
        kernel: 'nearest',
      },
    )

    expect(pixelAt(output, 0, 0)).toEqual(colors[0])
    expect(pixelAt(output, 3, 0)).toEqual(colors[1])
    expect(pixelAt(output, 0, 3)).toEqual(colors[2])
    expect(pixelAt(output, 3, 3)).toEqual(colors[3])
  })

  it('uses Lanczos3 sampling by default', async () => {
    const input = png(1, 8, (_x, y) => [y * 20, 0, 0, 255])
    const [output, lanczos, bilinear] = await Promise.all([
      execute(input, { width: 1, height: 3, fit: 'fill' }),
      execute(input, { width: 1, height: 3, fit: 'fill', kernel: 'lanczos3' }),
      execute(input, { width: 1, height: 3, fit: 'fill', kernel: 'bilinear' }),
    ])

    expect(output.data).toEqual(lanczos.data)
    expect(output.data).not.toEqual(bilinear.data)
  })

  it.each([
    {
      width: 100,
      height: 75,
      outputWidth: 60,
      outputHeight: 45,
      digest: '07dbc7bcea98ed363c076855c11db55a951db0f706cb44b6b72847e2f91e5073',
    },
    {
      width: 100,
      height: 75,
      outputWidth: 61,
      outputHeight: 45,
      digest: 'af0bcda061b10f22ba41de388209bbdd57850737da7e97d760f0d85032989f11',
    },
    {
      width: 9001,
      height: 3,
      outputWidth: 5201,
      outputHeight: 2,
      digest: 'cb4eddb2e55123c2a5bec9bf4eab64b434e3af118a05dd655443abdeb19e8552',
    },
  ])(
    'preserves RGB Lanczos bytes on unaligned padded rows at width $outputWidth',
    async ({ width, height, outputWidth, outputHeight, digest }) => {
      const stride = width * 3 + 5
      const bytes = Uint8Array.from(
        { length: stride * height + 3 },
        (_, i) => (i * 137 + (i >>> 2) * 67 + 13) & 255,
      )
      async function* input(): AsyncGenerator<PixelBlock> {
        yield { x: 0, y: 0, width, height, format: 'rgb8', stride, data: bytes.subarray(3) }
      }
      const resize = createResizeTransform(width, height, 'rgb8', {
        width: outputWidth,
        height: outputHeight,
        fit: 'fill',
      })
      const hash = createHash('sha256')
      for await (const block of resize.apply(input())) hash.update(block.data)
      expect(hash.digest('hex')).toBe(digest)
    },
  )

  it.each([
    { background: '#123456', padding: [18, 52, 86], dark: [17, 17, 17], light: [199, 199, 199] },
    {
      background: '#12345670',
      padding: [18, 52, 86, 112],
      dark: [17, 17, 17, 255],
      light: [199, 199, 199, 255],
    },
  ] as const)(
    'expands gray samples over $background contain padding',
    async ({ background, padding, dark, light }) => {
      async function* input(): AsyncGenerator<PixelBlock> {
        yield {
          x: 0,
          y: 0,
          width: 2,
          height: 1,
          format: 'gray8',
          stride: 2,
          data: Uint8Array.of(17, 199),
        }
      }
      const transform = createResizeTransform(2, 1, 'gray8', {
        width: 2,
        height: 3,
        fit: 'contain',
        kernel: 'nearest',
        background,
      })
      const bytes: number[] = []
      for await (const block of transform.apply(input())) bytes.push(...block.data)
      expect(bytes).toEqual([...padding, ...padding, ...dark, ...light, ...padding, ...padding])
    },
  )

  it('preserves non-constant pixels when bilinear downsampling skips source rows', async () => {
    const output = await execute(
      png(1, 8, (_x, y) => [y * 20, 0, 0, 255]),
      { width: 1, height: 3, fit: 'fill', kernel: 'bilinear' },
    )

    expect(Array.from({ length: output.height }, (_value, y) => pixelAt(output, 0, y))).toEqual([
      [17, 0, 0, 255],
      [70, 0, 0, 255],
      [123, 0, 0, 255],
    ])
  })

  it('releases an upstream block when resize consumption stops early', async () => {
    let releases = 0
    const block: PixelBlock = {
      x: 0,
      y: 0,
      width: 2,
      height: 64,
      stride: 6,
      format: 'rgb8',
      data: new Uint8Array(2 * 64 * 3).fill(80),
      release: () => {
        releases += 1
      },
    }
    const source = async function* (): AsyncGenerator<PixelBlock> {
      yield block
    }
    const transform = createResizeTransform(2, 64, 'rgb8', {
      width: 2,
      height: 64,
      fit: 'fill',
    })
    const iterator = transform.apply(source())[Symbol.asyncIterator]()

    const first = await iterator.next()
    expect(first.done).toBe(false)
    expect(first.value?.height).toBe(32)
    await iterator.return?.()

    expect(releases).toBe(1)
  })

  it('preserves Lanczos rounding and contain padding on decoder-guaranteed opaque RGBA', async () => {
    const width = 41
    const height = 27
    const data = Uint8Array.from({ length: width * height * 4 }, (_, i) =>
      i % 4 === 3 ? 255 : (i * 97 + (i >>> 5) * 113) & 255,
    )
    async function* input(): AsyncGenerator<PixelBlock> {
      yield { x: 0, y: 0, width, height, stride: width * 4, format: 'rgba8', data }
    }
    const resized = async (opaque: boolean): Promise<Uint8Array[]> => {
      const transform = createResizeTransform(
        width,
        height,
        'rgba8',
        {
          width: 22,
          height: 19,
          fit: 'contain',
          background: '#20408070',
        },
        undefined,
        undefined,
        opaque,
      )
      const output: Uint8Array[] = []
      for await (const block of transform.apply(input())) output.push(block.data)
      return output
    }
    expect(await resized(true)).toEqual(await resized(false))
  })

  it('includes the wide Lanczos footprints beside an exact sample', async () => {
    const output = await execute(
      png(80, 12, (x, y) => [x === 23 && y % 2 === 1 ? 250 : 10, 0, 0, 180]),
      { width: 112, height: 10, fit: 'fill', kernel: 'lanczos3' },
    )
    // Output column 31 samples source column 22 exactly. Both preceding
    // columns also need column 23, which changes on alternate source rows.
    expect([29, 30, 31].map((x) => pixelAt(output, x, 0)[0])).toEqual([12, 5, 10])
    expect([29, 30, 31].map((x) => pixelAt(output, x, 1)[0])).toEqual([14, 0, 10])
  })

  it('handles a decoder recycling the same RGBA buffer for successive blocks', async () => {
    const width = 96
    const height = 24
    const pixels = Uint8Array.from({ length: width * height * 4 }, (_, i) => {
      const band = Math.floor(i / (width * 4 * 4))
      return i % 4 === 3 ? 153 : (band * 41 + (i % 4)) & 255
    })
    const resize = async (blockHeight: number) => {
      const data = new Uint8Array(width * 4 * blockHeight)
      async function* blocks(): AsyncGenerator<PixelBlock> {
        for (let y = 0; y < height; y += blockHeight) {
          data.set(pixels.subarray(y * width * 4, (y + blockHeight) * width * 4))
          yield { x: 0, y, width, height: blockHeight, format: 'rgba8', stride: width * 4, data }
        }
      }
      const transform = createResizeTransform(width, height, 'rgba8', { width: 64 })
      const output: Uint8Array[] = []
      for await (const block of transform.apply(blocks())) output.push(block.data)
      return output
    }
    expect(await resize(4)).toEqual(await resize(height))
  })

  it('preserves Lanczos tap rounding on densely colored RGBA rows with unaligned stride', async () => {
    const width = 21
    const height = 27
    const stride = width * 4 + 1
    const data = new Uint8Array(1 + height * stride).subarray(1)
    for (let y = 0; y < height; y += 1) {
      for (let channel = 0; channel < width * 4; channel += 1) {
        const i = y * width * 4 + channel
        data[y * stride + channel] = 1 + ((i * 53 + Math.floor(i / 7) * 13 + 221) % 255)
      }
    }
    async function* input(): AsyncGenerator<PixelBlock> {
      yield { x: 0, y: 0, width, height, stride, format: 'rgba8', data }
    }
    const resize = createResizeTransform(width, height, 'rgba8', {
      width: 11,
      height: 14,
      fit: 'fill',
    })
    const pixels: number[] = []
    for await (const block of resize.apply(input())) pixels.push(...block.data)
    // Rounding the four vertical taps only once gives red 226 at (10, 5).
    const offset = (5 * 11 + 10) * 4
    expect(pixels.slice(offset, offset + 4)).toEqual([227, 83, 59, 115])
  })

  it.each([
    [57, 'a57e5d3cfe71260304af7475eacbb82221d82f1d406fc3b470601d180e38b094'],
    [135, 'd74add6913ae34edacb5d140e307790b1e5ad68e23729dc7ec7ad25deef8704e'],
  ] as const)(
    'preserves the scalar Lanczos result at width %i with transparent margins',
    async (width, expected) => {
      const input = png(81, 27, (x, y) =>
        x < 5 || x >= 77
          ? [0, 0, 0, 0]
          : [
              (x * 41 + y * 13) & 255,
              (y * 57 + x) & 255,
              ((x ^ y) * 19) & 255,
              1 + ((x * y) % 255),
            ],
      )
      const output = await execute(input, { width, height: 17, fit: 'fill' })
      // Scalar Lanczos divides by filtered alpha before clamping coverage.
      // The upscale has single-sample columns beside wider footprints.
      // Both widths end in an unpaired column.
      expect(createHash('sha256').update(output.data).digest('hex')).toBe(expected)
    },
  )

  it('preserves partial alpha when a wide filter footprint exceeds the paired table budget', async () => {
    const width = 40_001
    const input = png(width, 3, (x, y) =>
      x < width / 2 ? [219, y * 59, x % 251, 80] : [17, y * 59, x % 251, 219],
    )
    const output = await execute(input, { width: 2, height: 2, fit: 'fill' })
    expect(Array.from(output.data)).toEqual([
      185, 14, 119, 89, 22, 14, 123, 210, 185, 104, 119, 89, 22, 104, 123, 210,
    ])
  })

  it('interpolates alpha in premultiplied color space', async () => {
    const output = await execute(
      png(2, 1, (x) => (x === 0 ? [255, 0, 0, 0] : [0, 0, 255, 255])),
      { width: 1, height: 1, fit: 'fill', kernel: 'bilinear' },
    )

    expect(pixelAt(output, 0, 0)).toEqual([0, 0, 255, 128])
  })

  it('keeps constant colors stable with Lanczos3 downsampling', async () => {
    const output = await execute(
      png(9, 7, () => [37, 91, 203, 170]),
      {
        width: 4,
        height: 3,
        fit: 'fill',
        kernel: 'lanczos3',
      },
    )

    expect({ width: output.width, height: output.height }).toEqual({ width: 4, height: 3 })
    for (let y = 0; y < output.height; y += 1) {
      for (let x = 0; x < output.width; x += 1) {
        expect(pixelAt(output, x, y)).toEqual([37, 91, 203, 170])
      }
    }
  })

  it('preserves image energy during an eightfold Lanczos3 downscale', async () => {
    const output = await execute(
      png(8, 8, (x, y) => (x === 0 && y === 0 ? [255, 255, 255, 255] : [0, 0, 0, 255])),
      { width: 1, height: 1, fit: 'fill' },
    )

    expect(pixelAt(output, 0, 0)).toEqual([4, 4, 4, 255])
  })

  it('pre-shrinks strong alpha downscales in premultiplied color space', async () => {
    const output = await execute(
      png(8, 8, (x, y) => (x === 0 && y === 0 ? [255, 0, 0, 0] : [0, 0, 255, 255])),
      { width: 1, height: 1, fit: 'fill' },
    )

    expect(pixelAt(output, 0, 0)).toEqual([0, 0, 255, 251])
  })

  it('centers contain output on a transparent canvas', async () => {
    const image = await Image.open(png(4, 2, () => [20, 180, 70, 255]))
    const pipeline = image.resize({
      width: 6,
      height: 6,
      fit: 'contain',
      position: 'center',
      background: 'transparent',
    })
    const output = PNG.sync.read(await pipeline.png().toBuffer())

    await expect(pipeline.metadata()).resolves.toMatchObject({ width: 6, height: 6 })
    expect(pixelAt(output, 0, 0)).toEqual([0, 0, 0, 0])
    expect(pixelAt(output, 3, 2)).toEqual([20, 180, 70, 255])
    expect(pixelAt(output, 5, 5)).toEqual([0, 0, 0, 0])
  })

  it('uses centered cover geometry when both dimensions are provided', async () => {
    const colors = [
      [255, 0, 0, 255],
      [0, 255, 0, 255],
      [0, 0, 255, 255],
      [255, 255, 255, 255],
    ] as const
    const output = await execute(
      png(4, 2, (x) => colors[x] ?? colors[0]),
      {
        width: 2,
        height: 2,
        kernel: 'nearest',
      },
    )

    expect(pixelAt(output, 0, 0)).toEqual(colors[1])
    expect(pixelAt(output, 1, 1)).toEqual(colors[2])
  })

  it('combines source crop and resize without retaining the cropped bitmap', async () => {
    const input = png(8, 6, (x, y) => [x * 20, y * 30, x + y, 255])
    const output = PNG.sync.read(
      await (await Image.open(input))
        .crop({ x: 2, y: 1, width: 4, height: 4 })
        .resize({ width: 2, height: 2, fit: 'fill', kernel: 'nearest' })
        .png()
        .toBuffer(),
    )

    expect({ width: output.width, height: output.height }).toEqual({ width: 2, height: 2 })
    expect(pixelAt(output, 0, 0)).toEqual([60, 60, 5, 255])
    expect(pixelAt(output, 1, 1)).toEqual([100, 120, 9, 255])
  })

  it('composes multiple resize stages and crops in the current stage coordinates', async () => {
    const input = png(8, 8, (x, y) => [x * 20, y * 20, x + y, 255])
    const pipeline = (await Image.open(input))
      .resize({ width: 4, height: 4, fit: 'fill', kernel: 'nearest' })
      .crop({ x: 1, y: 1, width: 2, height: 2 })
      .resize({ width: 1, height: 1, fit: 'fill', kernel: 'nearest' })
    const output = PNG.sync.read(await pipeline.png().toBuffer())

    await expect(pipeline.metadata()).resolves.toMatchObject({ width: 1, height: 1 })
    expect(pixelAt(output, 0, 0)).toEqual([100, 100, 10, 255])
  })

  it('honors withoutEnlargement for executable width-only resize', async () => {
    const output = await execute(
      png(4, 2, () => [1, 2, 3, 255]),
      {
        width: 10,
        withoutEnlargement: true,
      },
    )

    expect({ width: output.width, height: output.height }).toEqual({ width: 4, height: 2 })
  })

  it('averages RGB pairs across four padded rows with a cropped final stride', async () => {
    // The crop leaves the final row without padding. The red and green sums
    // deliberately land on opposite sides of the rounding boundary.
    const data = new Uint8Array(3 * 11 + 9).fill(255)
    for (let y = 0; y < 4; y++) {
      data.set([0, 0, 255, 1, y === 3 ? 0 : 1, 255], y * 11 + 3)
    }
    const source = async function* (): AsyncGenerator<PixelBlock> {
      yield { x: 0, y: 0, width: 2, height: 4, stride: 11, format: 'rgb8', data: data.subarray(3) }
    }
    const transform = createResizeTransform(2, 4, 'rgb8', { width: 1, height: 1, fit: 'fill' })
    const pixels: number[] = []
    for await (const block of transform.apply(source())) pixels.push(...block.data)
    expect(pixels).toEqual([1, 0, 255])
  })

  it('rounds RGB pairs identically within padded blocks and across row boundaries', async () => {
    const width = 10
    const height = 70
    const stride = width * 3 + 5
    const data = Uint8Array.from({ length: stride * height }, (_, i) => i * 43 + (i >> 3))
    const expected = new Uint8Array((width * height * 3) / 4)
    let offset = 0
    for (let y = 0; y < height; y += 2) {
      for (let x = 0; x < width; x += 2) {
        for (let c = 0; c < 3; c++) {
          const i = y * stride + x * 3 + c
          const sum = [0, 3, stride, stride + 3].reduce((s, d) => s + Number(data[i + d]), 0)
          expected[offset++] = Math.round(sum / 4)
        }
      }
    }
    for (const rows of [1, 7, height]) {
      async function* input(): AsyncGenerator<PixelBlock> {
        for (let y = 0; y < height; y += rows) {
          const bytes = data.subarray(y * stride, (y + rows) * stride - 5)
          yield { x: 0, y, width, height: rows, format: 'rgb8', stride, data: bytes }
        }
      }
      const resize = createResizeTransform(width, height, 'rgb8', { width: width / 2 })
      const actual = new Uint8Array(expected.length)
      for await (const block of resize.apply(input())) {
        actual.set(block.data, block.y * block.stride)
        block.release?.()
      }
      expect(actual).toEqual(expected)
    }
  })

  it('produces exact box averages for an integral rgb8 downscale', async () => {
    const width = 16
    const height = 8
    const value = (x: number, y: number, channel: number): number =>
      (x * 31 + y * 17 + channel * 5) % 256
    const data = new Uint8Array(width * height * 3)
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        for (let channel = 0; channel < 3; channel += 1) {
          data[(y * width + x) * 3 + channel] = value(x, y, channel)
        }
      }
    }
    const source = async function* (): AsyncGenerator<PixelBlock> {
      yield { x: 0, y: 0, width, height, stride: width * 3, format: 'rgb8', data }
    }
    const transform = createResizeTransform(width, height, 'rgb8', { width: 4 })
    expect({ width: transform.width, height: transform.height }).toEqual({ width: 4, height: 2 })

    const blocks: PixelBlock[] = []
    for await (const block of transform.apply(source())) blocks.push(block)
    expect(blocks).toHaveLength(1)
    const output = blocks[0]
    expect(output?.format).toBe('rgb8')
    for (let outputY = 0; outputY < 2; outputY += 1) {
      for (let outputX = 0; outputX < 4; outputX += 1) {
        for (let channel = 0; channel < 3; channel += 1) {
          let sum = 0
          for (let y = outputY * 4; y < outputY * 4 + 4; y += 1) {
            for (let x = outputX * 4; x < outputX * 4 + 4; x += 1) {
              sum += value(x, y, channel)
            }
          }
          expect(output?.data[(outputY * 4 + outputX) * 3 + channel]).toBe(Math.round(sum / 16))
        }
      }
    }
  })

  it('box-shrinks groups that straddle input blocks and releases every block', async () => {
    const width = 8
    const height = 8
    const value = (x: number, y: number, channel: number): number =>
      (x * 13 + y * 29 + channel * 7) % 256
    const rowsOf = (firstY: number, rows: number): Uint8Array => {
      const data = new Uint8Array(width * rows * 3)
      for (let y = 0; y < rows; y += 1) {
        for (let x = 0; x < width; x += 1) {
          for (let channel = 0; channel < 3; channel += 1) {
            data[(y * width + x) * 3 + channel] = value(x, firstY + y, channel)
          }
        }
      }
      return data
    }
    let releases = 0
    const release = (): void => {
      releases += 1
    }
    const source = async function* (): AsyncGenerator<PixelBlock> {
      yield {
        x: 0,
        y: 0,
        width,
        height: 3,
        stride: width * 3,
        format: 'rgb8',
        data: rowsOf(0, 3),
        release,
      }
      yield {
        x: 0,
        y: 3,
        width,
        height: 5,
        stride: width * 3,
        format: 'rgb8',
        data: rowsOf(3, 5),
        release,
      }
    }
    const transform = createResizeTransform(width, height, 'rgb8', { width: 2 })
    const blocks: PixelBlock[] = []
    for await (const block of transform.apply(source())) blocks.push(block)
    expect(releases).toBe(2)
    expect(blocks).toHaveLength(1)
    const output = blocks[0]
    for (let outputY = 0; outputY < 2; outputY += 1) {
      for (let outputX = 0; outputX < 2; outputX += 1) {
        for (let channel = 0; channel < 3; channel += 1) {
          let sum = 0
          for (let y = outputY * 4; y < outputY * 4 + 4; y += 1) {
            for (let x = outputX * 4; x < outputX * 4 + 4; x += 1) {
              sum += value(x, y, channel)
            }
          }
          expect(output?.data[(outputY * 2 + outputX) * 3 + channel]).toBe(Math.round(sum / 16))
        }
      }
    }
  })

  it('produces exact premultiplied box averages for an integral rgba8 downscale', async () => {
    const value = (x: number, y: number, channel: number): number =>
      (x * 19 + y * 23 + channel * 11) % 256
    const output = await execute(
      png(8, 8, (x, y) => [value(x, y, 0), value(x, y, 1), value(x, y, 2), value(x, y, 3)]),
      { width: 2 },
    )
    expect({ width: output.width, height: output.height }).toEqual({ width: 2, height: 2 })
    for (let outputY = 0; outputY < 2; outputY += 1) {
      for (let outputX = 0; outputX < 2; outputX += 1) {
        let redAlpha = 0
        let greenAlpha = 0
        let blueAlpha = 0
        let alpha = 0
        for (let y = outputY * 4; y < outputY * 4 + 4; y += 1) {
          for (let x = outputX * 4; x < outputX * 4 + 4; x += 1) {
            const sourceAlpha = value(x, y, 3)
            redAlpha += value(x, y, 0) * sourceAlpha
            greenAlpha += value(x, y, 1) * sourceAlpha
            blueAlpha += value(x, y, 2) * sourceAlpha
            alpha += sourceAlpha
          }
        }
        expect(pixelAt(output, outputX, outputY)).toEqual([
          Math.round(redAlpha / alpha),
          Math.round(greenAlpha / alpha),
          Math.round(blueAlpha / alpha),
          Math.round(alpha / 16),
        ])
      }
    }
  })

  it('averages unaligned RGBA boxes across padded rows without including padding', async () => {
    const width = 16
    const height = 8
    const stride = width * 4 + 3
    const data = new Uint8Array(1 + stride * height - 3).fill(255).subarray(1)
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        data.set(x < 4 ? [16, 72, 234, 255] : [99, 0, 33, 0], y * stride + x * 4)
      }
    }
    async function* input(): AsyncGenerator<PixelBlock> {
      yield { x: 0, y: 0, width, height, stride, format: 'rgba8', data }
    }
    const resize = createResizeTransform(width, height, 'rgba8', { width: 2 })
    const pixels: number[] = []
    for await (const block of resize.apply(input())) pixels.push(...block.data)
    expect(pixels).toEqual([16, 72, 234, 128, 0, 0, 0, 0])
  })

  it('reports truncated input when a box-shrunk source ends early', async () => {
    const source = async function* (): AsyncGenerator<PixelBlock> {
      yield {
        x: 0,
        y: 0,
        width: 8,
        height: 4,
        stride: 24,
        format: 'rgb8',
        data: new Uint8Array(8 * 4 * 3),
      }
    }
    const transform = createResizeTransform(8, 8, 'rgb8', { width: 2 })
    const drain = async (): Promise<void> => {
      for await (const block of transform.apply(source())) void block
    }
    await expect(drain()).rejects.toMatchObject({
      message: 'Resize received 4 of 8 rows',
    })
  })
})

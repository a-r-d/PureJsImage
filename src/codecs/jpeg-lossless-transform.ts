import { throwIfAborted } from '../abort.ts'
import type { ImageMetadata, PreservedMetadata } from '../codec.ts'
import type { ImageLimits } from '../limits.ts'
import type { ImageSink } from '../sink.ts'
import type { ImageSource } from '../source.ts'
import { invalidInput, unsupportedOperation } from '../errors.ts'
import { parseJpegCoefficientImage } from './jpeg-coefficients.ts'
import { type ByteWriter, jpegCoefficientWriter, zigZag } from './jpeg-encode.ts'
import { verifyScanQuantizers } from './jpeg-lossless-tables.ts'

const {
  Writer,
  codes: baselineCodes,
  writeJpegPreamble,
  writeJpegEntropyTables,
  writeScanHeader,
} = jpegCoefficientWriter()

const writeBlock = (
  writer: ByteWriter,
  plane: Int16Array,
  offset: number,
  previous: number,
  order: Uint8Array,
  signs: Int8Array,
  table: 0 | 1,
): number => {
  const { dc, ac } = baselineCodes[table]
  const value = plane[offset] ?? 0
  const difference = value - previous
  const bits = 32 - Math.clz32(Math.abs(difference))
  writer.code(dc, bits)
  if (bits) writer.bits(difference < 0 ? difference + (1 << bits) - 1 : difference, bits)
  let zeros = 0
  for (let i = 1; i < 64; i++) {
    const input = plane[offset + (order[i] ?? 0)] ?? 0
    if (input === 0) {
      zeros++
      continue
    }
    while (zeros >= 16) {
      writer.code(ac, 0xf0)
      zeros -= 16
    }
    const signed = input * (signs[i] ?? 1)
    if (signed >= -31 && signed <= 31) {
      const packed = ac.shortCoefficients[(zeros << 6) + signed + 31] ?? 0
      writer.bits(packed >>> 5, packed & 31)
    } else {
      const size = 32 - Math.clz32(Math.abs(signed))
      if (size > 10) throw invalidInput('JPEG AC coefficient exceeds the 8-bit sequential range')
      writer.code(ac, (zeros << 4) | size)
      writer.bits(signed < 0 ? signed + (1 << size) - 1 : signed, size)
    }
    zeros = 0
  }
  if (zeros) writer.code(ac, 0)
  return value
}

interface JpegCoefficientPlan {
  readonly transpose: boolean
  readonly mirrorX: boolean
  readonly mirrorY: boolean
  readonly horizontal: number
  readonly vertical: number
  readonly mcuX: number
  readonly mcuY: number
  readonly inputWidth: number
  readonly inputHeight: number
  readonly metadata: ImageMetadata
}

export const writeOrientedJpeg = async (
  source: ImageSource,
  limits: ImageLimits,
  plan: JpegCoefficientPlan,
  metadata: PreservedMetadata,
  sink: ImageSink,
  signal?: AbortSignal,
): Promise<void> => {
  const image = await parseJpegCoefficientImage(source, limits, limits.maxDecodedBytes)
  if (!image || (image.colorTransform !== 'gray' && image.colorTransform !== 'ycbcr'))
    throw unsupportedOperation(
      'JPEG coefficient transforms require 8-bit Huffman grayscale or YCbCr input',
    )
  if (image.width !== plan.inputWidth || image.height !== plan.inputHeight)
    throw invalidInput('JPEG dimensions changed after metadata inspection')
  await verifyScanQuantizers(source, image)
  throwIfAborted(signal)
  const { transpose, mirrorX, mirrorY } = plan
  const { width, height } = plan.metadata
  const order = new Uint8Array(64)
  const signs = new Int8Array(64)
  for (let i = 0; i < 64; i++) {
    const frequency = zigZag[i] ?? 0
    const u = frequency & 7
    const v = frequency >>> 3
    order[i] = transpose ? (u << 3) + v : frequency
    signs[i] = Boolean(mirrorX && u & 1) !== Boolean(mirrorY && v & 1) ? -1 : 1
  }
  const writer = new Writer()
  const gray = image.components.length === 1
  writeJpegPreamble(writer, metadata, gray)
  // JFIF defines three components in Y, Cb, Cr order. Use its conventional identifiers.
  const components = image.components.map((component, index) => {
    const h = index === 0 ? plan.horizontal : 1
    const v = index === 0 ? plan.vertical : 1
    return {
      component,
      origin: plan.mcuY * v * component.blocksPerLineForMcu + plan.mcuX * h,
      id: index + 1,
      table: index === 0 ? (0 as const) : (1 as const),
      across: transpose ? v : h,
      down: transpose ? h : v,
      previous: 0,
    }
  })
  let extended = false
  const written = new Set<number>()
  for (const { component } of components) {
    const id = component.quantizationTable
    if (written.has(id)) continue
    written.add(id)
    const wide = component.quantization.some((value) => value > 255)
    extended ||= wide
    writer.word(0xffdb)
    writer.word(wide ? 131 : 67)
    writer.byte((wide ? 16 : 0) | id)
    for (const index of order) {
      const value = component.quantization[index] ?? 0
      if (wide) writer.word(value)
      else writer.byte(value)
    }
  }
  writer.word(extended ? 0xffc1 : 0xffc0)
  writer.word(8 + components.length * 3)
  writer.byte(8)
  writer.word(height)
  writer.word(width)
  writer.byte(components.length)
  for (const { component, id, across, down } of components) {
    writer.byte(id)
    writer.byte((across << 4) | down)
    writer.byte(component.quantizationTable)
  }
  writeJpegEntropyTables(writer, gray, false, image.restartInterval)
  writeScanHeader(writer, components, 0, 63, 0, 0)

  const columns = Math.ceil(width / (8 * (transpose ? plan.vertical : plan.horizontal)))
  const rows = Math.ceil(height / (8 * (transpose ? plan.horizontal : plan.vertical)))
  let restart = 0
  let interval = 0
  for (let my = 0; my < rows; my++) {
    throwIfAborted(signal)
    for (let mx = 0; mx < columns; mx++) {
      if (image.restartInterval && interval === image.restartInterval) {
        writer.flushBits()
        writer.word(0xffd0 + (restart++ & 7))
        for (const channel of components) channel.previous = 0
        interval = 0
      }
      for (const channel of components) {
        const { component, across, down } = channel
        for (let y = 0; y < down; y++) {
          const oy = my * down + y
          const by = mirrorY ? rows * down - 1 - oy : oy
          for (let x = 0; x < across; x++) {
            const ox = mx * across + x
            const bx = mirrorX ? columns * across - 1 - ox : ox
            const block = transpose
              ? bx * component.blocksPerLineForMcu + by
              : by * component.blocksPerLineForMcu + bx
            channel.previous = writeBlock(
              writer,
              component.coefficients,
              (channel.origin + block) * 64,
              channel.previous,
              order,
              signs,
              channel.table,
            )
          }
        }
      }
      interval++
    }
    if (writer.length >= 32768) await sink.write(writer.take())
  }
  writer.flushBits()
  writer.word(0xffd9)
  await sink.write(writer.take())
}

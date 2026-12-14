import { createAnalysisController } from 'purejsimage/analysis'
import { createTileRuntime } from 'purejsimage/analysis/runtime'
import { encodePngAnimation } from 'purejsimage/apng'
import { createImageLibrary } from 'purejsimage/browser'
import { cssColor, dropShadow, rectangle } from 'purejsimage/drawing'
import { createExtensionHost } from 'purejsimage/extensions'
import { adjust, convolve, dilate, erode, median } from 'purejsimage/filters'
import { HttpRangeSource as GeoHttpRangeSource } from 'purejsimage/geo/browser'
import { parseGeoZarrConventionMetadata } from 'purejsimage/geo/conventions/geozarr'
import { geoEnviReader } from 'purejsimage/geo/readers/envi'
import { esriAsciiGridReader } from 'purejsimage/geo/readers/esri-ascii-grid'
import { geoZarrReader, openGeoZarrHttp } from 'purejsimage/geo/readers/geozarr'
import { geoNetCdfReader } from 'purejsimage/geo/readers/netcdf'
import { srtmHgtReader } from 'purejsimage/geo/readers/srtm-hgt'
import { openWorldFileHttp, worldFileReader } from 'purejsimage/geo/readers/world-file'
import { affine, border, displace, extend, fisheye, skew } from 'purejsimage/geometry'
import { jpegMetadataSink, writeJpegMetadata } from 'purejsimage/jpeg-metadata'
import { createOperationRegistry, createValueTypeRegistry } from 'purejsimage/operations'
import { toBase64, toDataURL } from 'purejsimage/output'
import { readXmp, writePhotoMetadata } from 'purejsimage/photo-metadata'
import { createPlaceholder } from 'purejsimage/placeholder'
import {
  circle,
  getPixelColor,
  hasAlpha,
  intToRGBA,
  joinChannel,
  layers,
  mask,
  rgbaToInt,
  setPixelColor,
} from 'purejsimage/rgba'
import { createScientificFileContext } from 'purejsimage/scientific/browser'
import { hammingDistance, perceptualHash } from 'purejsimage/similarity'
import { HttpRangeSource } from 'purejsimage/sources/http-range'
import { histogram, normalize, otsu, palette, stats } from 'purejsimage/statistics'
import { responseSource, streamSource, webSink } from 'purejsimage/streams'
import { rasterizeSvg } from 'purejsimage/svg'
import { createImageWorker, serveImageWorker } from 'purejsimage/worker'

export const readCanvas = (canvas: OffscreenCanvas): Promise<ImageData> =>
  createImageLibrary([]).fromCanvas(canvas).toImageData()

export const browserSurface = {
  streamSource,
  webSink,
  responseSource,
  rectangle,
  cssColor,
  dropShadow,
  readXmp,
  writePhotoMetadata,
  jpegMetadataSink,
  writeJpegMetadata,
  layers,
  joinChannel,
  toBase64,
  toDataURL,
  border,
  extend,
  adjust,
  stats,
  histogram,
  normalize,
  otsu,
  palette,
  convolve,
  affine,
  skew,
  fisheye,
  displace,
  median,
  dilate,
  erode,
  encodePngAnimation,
  createPlaceholder,
  hammingDistance,
  perceptualHash,
  circle,
  mask,
  getPixelColor,
  hasAlpha,
  intToRGBA,
  rgbaToInt,
  setPixelColor,
  rasterizeSvg,
  createImageWorker,
  serveImageWorker,
  createImageLibrary,
  createAnalysisController,
  createExtensionHost,
  createOperationRegistry,
  createScientificFileContext,
  createTileRuntime,
  createValueTypeRegistry,
  HttpRangeSource,
  GeoHttpRangeSource,
  parseGeoZarrConventionMetadata,
  geoZarrReader,
  openGeoZarrHttp,
  openWorldFileHttp,
  worldFileReader,
  geoEnviReader,
  esriAsciiGridReader,
  srtmHgtReader,
  geoNetCdfReader,
}

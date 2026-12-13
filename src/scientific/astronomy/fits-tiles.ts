import { decodeFitsHcompress } from '../formats/fits-hcompress.ts'
import { decodeFitsPlio } from '../formats/fits-plio.ts'

/** Supply as tileDecoders to openFits or createFitsReader to add lossless HCOMPRESS and PLIO. */
export const fitsTileDecoders = Object.freeze({
  HCOMPRESS_1: decodeFitsHcompress,
  PLIO_1: decodeFitsPlio,
})

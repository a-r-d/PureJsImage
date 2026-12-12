import { resolve } from 'node:path'
import { createImageHandler } from '@nifrajs/image/server'
import { limits, photoBackend } from './backend.ts'

export function createPhotoHandler(publicRoot: string) {
  return createImageHandler({
    backend: photoBackend,
    root: resolve(publicRoot),
    allowedOrigins: [],
    maxSourceBytes: limits.maxInputBytes,
    maxSourcePixels: limits.maxPixels,
    maxWidth: 1600,
    concurrency: 1,
    sourceConcurrency: 2,
  })
}

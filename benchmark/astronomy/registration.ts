// Register different Hubble filters using measured positions only. WCS is withheld for evaluation.
import { readFile } from 'node:fs/promises'
import { cpus } from 'node:os'
import {
  astroPlane,
  createCelestialWcs,
  detectStars,
  registerStars,
  type StarPosition,
} from 'purejsimage/scientific/astronomy'
import { openFits } from 'purejsimage/scientific/readers/fits'

async function catalog(filter: string) {
  const bytes = await readFile(`docs-astro/public/fixtures/astronomy/m51-${filter}.fits`)
  const image = await (await openFits(bytes)).openImage(0)
  const plane = astroPlane(image)
  const { width, height } = plane
  const frame = await plane.read({ x: 0, y: 0, width, height })
  const { stars } = detectStars(frame)
  return { filter, stars, width, height, wcs: createCelestialWcs(image.hdu) }
}

const reference = await catalog('f555w')
const results = []
for (const filter of ['f435w', 'f814w']) {
  const moving = await catalog(filter)
  const expected: (StarPosition & { target: StarPosition })[] = []
  for (let j = 0; j < 5; j++) {
    for (let i = 0; i < 5; i++) {
      const x = (i * (moving.width - 1)) / 4
      const y = (j * (moving.height - 1)) / 4
      const sky = moving.wcs.pixelToSky(x, y)
      expected.push({ x, y, target: reference.wcs.skyToPixel(sky.lon, sky.lat) })
    }
  }
  for (const model of ['translation', 'similarity', 'affine'] as const) {
    const inputs = { filter, model, detections: moving.stars.length }
    const elapsedMs = []
    try {
      let fit: ReturnType<typeof registerStars> | undefined
      for (let run = 0; run < 6; run++) {
        const start = performance.now()
        fit = registerStars(moving.stars, reference.stars, { model })
        elapsedMs.push(performance.now() - start)
      }
      if (!fit) throw new Error('Empty fit')
      const { a, b, c, d, tx, ty } = fit.transform
      const residual = (project: boolean) =>
        Math.sqrt(
          expected.reduce((sum, { x, y, target }) => {
            const dx = (project ? a * x + b * y + tx : x) - target.x
            const dy = (project ? c * x + d * y + ty : y) - target.y
            return sum + dx * dx + dy * dy
          }, 0) / expected.length,
        )
      results.push({
        ...inputs,
        elapsedMs,
        inliers: fit.inliers,
        fitRms: fit.rms,
        identityRms: residual(false),
        registeredRms: residual(true),
        transform: fit.transform,
      })
    } catch (error) {
      if (!(error instanceof Error) || !/No consistent star registration/.test(error.message))
        throw error
      results.push({ ...inputs, failure: error.message })
    }
  }
}
console.log(
  JSON.stringify(
    {
      node: process.version,
      cpu: cpus()[0]?.model,
      reference: reference.filter,
      referenceDetections: reference.stars.length,
      results,
    },
    null,
    2,
  ),
)

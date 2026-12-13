import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import {
  extractGainmapFromJPEG,
  GainMapNotFoundError,
  XMPMetadataNotFoundError,
} from '@monogrid/gainmap-js'
import { createImageLibrary, MemorySource } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { findJpegEnd, inspectGainMapImage, openGainMapImage } from 'purejsimage/hdr'
import sharp from 'sharp'

const packageVersion = async (name: string) => {
  const value: unknown = JSON.parse(await readFile(`node_modules/${name}/package.json`, 'utf8'))
  assert.ok(
    value && typeof value === 'object' && 'version' in value && typeof value.version === 'string',
  )
  return value.version
}
const pureJsImage = await packageVersion('purejsimage')
assert.equal(pureJsImage, '0.21.0')
const synthetic = 'https://purejsimage.com/demo-data/hdr-surgery-synthetic-'
const thirdParty =
  'https://raw.githubusercontent.com/NMoroney/Awesome-Gain-Maps/31792c11802cbbca05978e366838f1e2544c545e/images/'
const pixel =
  'https://raw.githubusercontent.com/MishaalRahmanGH/Ultra_HDR_Samples/de109721ca479b2b0f31cc709e70b614531b413f/Originals/Ultra_HDR_Samples_Originals_'
const fixtures = {
  xmp: [`${synthetic}xmp.jpg`, '127a7f2f11d3952354b13a20243ae524ee125cedfd82bd60ae234342cfd06d58'],
  iso: [`${synthetic}iso.jpg`, 'f515893c8e09f29a40c8b8193150bd0c05b021b4b012624e2312170034d8f24b'],
  dual: [
    `${synthetic}dual.jpg`,
    'd43c5d798e86266c0cd96664bb028675651101db203dc0fbf5dcb8fe81c7e788',
  ],
  'odd-scale': [
    `${synthetic}odd-scale.jpg`,
    'b34a312dceb37f890ceafc018d20fbe4575a73862bfa03d3cd0b59afd7da886d',
  ],
  'rgb-progressive': [
    `${synthetic}rgb-progressive.jpg`,
    '2b58e9994df3dd4435911a8d2010f2d012ed470ee96854f7d788ed052f433563',
  ],
  chart: [
    `${thirdParty}gain_mapped-test_chart-color_01.jpg`,
    '4a211ebf9be1dea35ddcb0d5fcb0d2bd457104974ab4858bb6f8bb50ffca244b',
  ],
  rgba: [
    `${thirdParty}rgba_uhdr.jpg`,
    '8278514eaa9fe814e891811d17316892cea3aa99e292ed776969192a23924ba3',
  ],
  apple: [
    'https://raw.githubusercontent.com/google/libultrahdr/d8e97e369e8719e4cd4120cbda071503341d9c3f/tests/data/apple_gainmap_new.jpg',
    '492a94bd0636bcf15b3f560c68142a7783936c1597e78b0d0461d8be7fddc078',
  ],
  'pixel-01': [
    `${pixel}01.jpg`,
    'b52c5f4b9f7c8e831ebe78c3338d6ed1b9a4d3aa4b6c30be7a1851294e094403',
  ],
  'pixel-02': [
    `${pixel}02.jpg`,
    'dacf902fbcfb32b1ab29afbfba21e8880d2da205c76bb2a3678773c1f79c1359',
  ],
  'pixel-05': [
    `${pixel}05.jpg`,
    '9db9e5476c9075dfcdb2ba88843c3f81ceba1b515db2ad7cef415828026ba852',
  ],
} as const
type Fixture = keyof typeof fixtures
const hash = (input: Uint8Array) => createHash('sha256').update(input).digest('hex')

await mkdir('inputs', { recursive: true })
async function get(name: Fixture) {
  const [url, expected] = fixtures[name]
  const file = `inputs/${name}.jpg`
  const cached = await readFile(file).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
    throw error
  })
  const input =
    cached ??
    execFileSync('curl', ['--proto', '=https', '-fsSL', '--max-time', '45', url], {
      maxBuffer: 4_000_000,
    })
  assert.equal(hash(input), expected, name)
  if (!cached) await writeFile(file, input, { flag: 'wx' })
  return input
}
const exiftool = './node_modules/exiftool-vendored.pl/bin/exiftool'
const readTags = (input: Uint8Array, ...args: string[]) =>
  execFileSync('perl', [exiftool, ...args, '-'], { input: Buffer.from(input), timeout: 10_000 })
const fields = (input: Uint8Array) => readTags(input, '-n', '-s', '-XMP-hdrgm:all').toString()
const secondary = (input: Uint8Array) => readTags(input, '-b', '-MPImage2')

async function decoded(input: Uint8Array) {
  const { info, data } = await sharp(input).raw().toBuffer({ resolveWithObject: true })
  return { width: info.width, height: info.height, channels: info.channels, sha256: hash(data) }
}
async function independentMap(input: Uint8Array) {
  try {
    const { gainMap } = await extractGainmapFromJPEG(Uint8Array.from(input))
    return gainMap
  } catch (error) {
    if (error instanceof XMPMetadataNotFoundError || error instanceof GainMapNotFoundError)
      return undefined
    throw error
  }
}
async function inspect(input: Uint8Array) {
  const probe = await inspectGainMapImage(input)
  const map = secondary(input)
  const sharpMap = (await sharp(input).metadata()).gainMap?.image
  if (sharpMap) assert.deepEqual(sharpMap, map)
  const jsMap = await independentMap(input)
  if (jsMap) assert.equal(hash(jsMap), hash(map))
  if (probe.status === 'valid') {
    assert.ok(map.length)
    const { start, end } = probe.gainMapRange
    assert.equal(hash(map), hash(input.subarray(start, end)))
  }
  return {
    bytes: input.length,
    sha256: hash(input),
    primary: await decoded(input),
    pureStatus: probe.status,
    representations: probe.status === 'valid' ? probe.representations : [],
    reason: 'error' in probe ? probe.error.message : null,
    sharpGainMapBytes: sharpMap?.length ?? 0,
    gainmapJsBytes: jsMap?.length ?? 0,
    exifToolSecondaryBytes: map.length,
    secondary: map.length ? await decoded(map) : null,
  }
}
type Inspection = Awaited<ReturnType<typeof inspect>>

async function keepGainMap(input: Uint8Array, width: number, height: number) {
  const pipeline = sharp(input).resize({ width, height, fit: 'fill' })
  // Sharp 0.35.5 exposes this experimental method at runtime but omits it in its .d.mts.
  if (!('keepGainMap' in pipeline) || typeof pipeline.keepGainMap !== 'function')
    throw new Error('Missing Sharp keepGainMap')
  pipeline.keepGainMap()
  return pipeline.jpeg({ quality: 80 }).toBuffer()
}
async function paired(
  input: Uint8Array,
  width: number,
  height: number,
  metadataMode: 'dual' | 'ultra-hdr' = 'dual',
) {
  const image = await openGainMapImage(input)
  try {
    return await image
      .resize({ width, height })
      .jpeg({ baseQuality: 80, gainMapQuality: 80, metadataMode })
  } finally {
    image.close()
  }
}
const images = createImageLibrary([jpegCodec])
const variants: Record<string, Record<string, Inspection>> = {}
let first: Inspection | undefined
for (const name of ['xmp', 'iso', 'dual', 'odd-scale', 'rgb-progressive', 'apple'] as const) {
  const input = await get(name)
  const original = await inspect(input)
  if (name === 'xmp') first = original
  if (name === 'iso' || name === 'dual') {
    assert.deepEqual(original.primary, first?.primary)
    assert.deepEqual(original.secondary, first?.secondary)
  }
  if (name === 'rgb-progressive') {
    // On the paired file Sharp's flag differs from the isolated primary JPEG.
    const end = await findJpegEnd(new MemorySource(input))
    const base = input.subarray(0, end)
    const map = secondary(input)
    const processId = (bytes: Uint8Array) =>
      readTags(bytes, '-n', '-s3', '-EncodingProcess').toString().trim()
    assert.equal(processId(base), '2')
    assert.equal(processId(map), '0')
    assert.equal((await sharp(base).metadata()).isProgressive, true)
    assert.equal((await sharp(map).metadata()).isProgressive, false)
    assert.deepEqual(await decoded(base), original.primary)
    console.log(
      'rgb-progressive, paired isProgressive:',
      (await sharp(input).metadata()).isProgressive,
    )
  }
  const width = Math.round(original.primary.width / 2)
  const height = Math.round(original.primary.height / 2)
  const dims = { width, height, fit: 'fill' } as const
  const ordinary = await (await images.open(input)).resize(dims).jpeg({ quality: 80 }).toBuffer()
  const outputs: Record<string, Inspection> = {
    pureJpeg: await inspect(ordinary),
    sharpDefault: await inspect(await sharp(input).resize(dims).jpeg({ quality: 80 }).toBuffer()),
    sharpMetadata: await inspect(
      await sharp(input).resize(dims).keepMetadata().jpeg({ quality: 80 }).toBuffer(),
    ),
    sharpPaired: await inspect(await keepGainMap(input, width, height)),
  }
  if (original.pureStatus === 'valid') {
    const dual = await paired(input, width, height)
    const xmp = await paired(input, width, height, 'ultra-hdr')
    const hdrgm = execFileSync(process.execPath, ['prefix.mts', String(width), String(height)], {
      input,
    })
    outputs.purePaired = await inspect(dual)
    outputs.pureXmp = await inspect(xmp)
    outputs.hdrgmControl = await inspect(hdrgm)
    // MPF and JPEG offsets must be rebuilt when a namespace prefix grows.
    // Compare both decoded components and all extracted secondary XMP fields.
    assert.deepEqual(outputs.hdrgmControl.primary, outputs.pureXmp.primary)
    assert.deepEqual(outputs.hdrgmControl.secondary, outputs.pureXmp.secondary)
    const tags = fields(secondary(xmp))
    assert.ok(tags.includes('HDRCapacityMax'))
    assert.equal(tags, fields(secondary(hdrgm)))
    assert.equal(outputs.hdrgmControl.pureStatus, 'valid')
    assert.equal(outputs.pureXmp.pureStatus, 'valid')
    assert.equal(outputs.purePaired.pureStatus, 'valid')
    if (name === 'dual') {
      // The diagram shows the two components of the same paired JPEG.
      const split = await findJpegEnd(new MemorySource(dual))
      const map = secondary(dual)
      assert.equal(hash(dual.subarray(split)), hash(map))
      const base = dual.subarray(0, split)
      assert.deepEqual(await decoded(base), outputs.purePaired.primary)
      await writeFile('base-only.jpg', ordinary)
      await writeFile('paired.jpg', dual)
      await writeFile('paired-base.jpg', base)
      await writeFile('gain-map.jpg', map)
    }
    assert.ok(outputs.purePaired.secondary)
    assert.deepEqual(outputs.pureXmp.primary, outputs.purePaired.primary)
    assert.deepEqual(outputs.pureXmp.secondary, outputs.purePaired.secondary)
  }
  for (const record of Object.values(outputs)) {
    assert.equal(record.primary.width, width)
    assert.equal(record.primary.height, height)
  }
  variants[name] = { original, ...outputs }
  console.log(
    name,
    Object.entries(outputs)
      .map(([k, v]) => `${k} ${v.exifToolSecondaryBytes}`)
      .join(', '),
  )
}

// Change only a namespace prefix and its references inside the XMP packet.
// The strings have equal lengths so no JPEG, MPF or GContainer offset changes.
function rename(packet: Buffer) {
  const left = packet.indexOf('<x:xmpmeta')
  const right = packet.indexOf('</x:xmpmeta>', left)
  assert.ok(left >= 0 && right > left)
  const xml = packet.subarray(left, right).toString('latin1')
  const renamed = xml.replaceAll('xmlns:hdrgm=', 'xmlns:gmalt=').replaceAll('hdrgm:', 'gmalt:')
  assert.ok(xml.includes('xmlns:hdrgm="http://ns.adobe.com/hdr-gain-map/1.0/"'))
  assert.ok(!renamed.includes('hdrgm'))
  assert.equal(xml.length, renamed.length)
  packet.write(renamed, left, 'latin1')
}
const controls: Record<
  string,
  Record<string, { input: Inspection; sharpPaired: Inspection; purePaired: Inspection }>
> = {}
for (const name of ['chart', 'rgba'] as const) {
  const source = await get(name)
  const original = await inspectGainMapImage(source)
  assert.ok(original.status === 'valid')
  const { start, end } = original.gainMapRange
  const width = Math.round(original.baseDimensions.width / 2)
  const height = Math.round(original.baseDimensions.height / 2)
  const reference = fields(secondary(source))
  assert.equal(reference.trim().split('\n').length, 9)
  const runs: (typeof controls)[string] = {}
  for (const where of ['original', 'primary', 'secondary', 'both'] as const) {
    const file = Buffer.from(source)
    if (where === 'primary' || where === 'both') rename(file.subarray(0, start))
    if (where === 'secondary' || where === 'both') rename(file.subarray(start, end))
    assert.deepEqual(await inspectGainMapImage(file), original)
    assert.equal(fields(secondary(file)), reference)
    const input = await inspect(file)
    const sharpPaired = await inspect(await keepGainMap(file, width, height))
    const purePaired = await inspect(await paired(file, width, height))
    for (const out of [sharpPaired, purePaired]) {
      assert.equal(out.primary.width, width)
      assert.equal(out.primary.height, height)
    }
    if (runs.original) {
      assert.deepEqual(input.primary, runs.original.input.primary)
      assert.deepEqual(input.secondary, runs.original.input.secondary)
      assert.deepEqual(purePaired, runs.original.purePaired)
    }
    runs[where] = { input, sharpPaired, purePaired }
    console.log(
      name,
      where,
      input.sharpGainMapBytes,
      sharpPaired.exifToolSecondaryBytes,
      sharpPaired.pureStatus,
      purePaired.exifToolSecondaryBytes,
    )
  }
  controls[name] = runs
}

// Verify three specific camera fixtures. Do not use these offsets for other files.
const camera = []
for (const name of ['pixel-01', 'pixel-02', 'pixel-05'] as const) {
  const source = await get(name)
  const number = (key: string) => {
    const raw = readTags(source, '-n', '-s3', `-${key}`).toString().trim()
    assert.match(raw, /^\d+$/u)
    return Number(raw)
  }
  const primarySize = number('MPImage1:MPImageLength')
  const mapStart = number('MPImage2:MPImageStart')
  const length = number('MPImage2:MPImageLength')
  const scannedEnd = await findJpegEnd(new MemorySource(source))
  assert.equal(mapStart, scannedEnd)
  assert.equal(length, number('DirectoryItemLength'))
  assert.equal(length + mapStart, source.length)
  const map = secondary(source)
  assert.deepEqual(map, source.subarray(mapStart))
  assert.deepEqual((await sharp(source).metadata()).gainMap?.image, map)
  const independent = await independentMap(source)
  assert.ok(independent)
  assert.equal(hash(independent), hash(map))
  const result = await inspectGainMapImage(source)
  assert.equal(result.status, 'invalid')
  const adjusted = Buffer.from(source)
  const signature = adjusted.indexOf('MPF\0II*')
  assert.ok(signature > 0)
  assert.equal(adjusted.readUInt32LE(signature + 58), primarySize)
  adjusted.writeUInt32LE(scannedEnd, signature + 58)
  const retest = await inspectGainMapImage(adjusted)
  assert.ok(retest.status === 'valid')
  camera.push({
    name,
    primarySize,
    mapStart,
    length,
    scannedEnd,
    gap: scannedEnd - primarySize,
    result,
    gainmapJsBytes: independent.length,
    sharpGainMapBytes: map.length,
    secondary: await decoded(map),
    adjustedStatus: retest.status,
    adjustedMap: retest.gainMapDimensions,
  })
  console.log(name, result.status, scannedEnd - primarySize, retest.status)
}
const versions = {
  node: process.version,
  sharp: sharp.versions.sharp,
  vips: sharp.versions.vips,
  uhdr: 'uhdr' in sharp.versions ? sharp.versions.uhdr : null,
  exifTool: execFileSync('perl', [exiftool, '-ver'], { encoding: 'utf8' }).trim(),
  pureJsImage,
  gainmapJs: await packageVersion('@monogrid/gainmap-js'),
}
await writeFile(
  'results.json',
  `${JSON.stringify({ versions, fixtures, variants, controls, camera }, null, 2)}\n`,
)
const rows = [
  'fixture,step,bytes,baseWidth,baseHeight,secondaryBytes,secondaryWidth,secondaryHeight,pureInspection,sharpMapBytes,gainmapJsBytes',
]
function row(fixture: string, step: string, item: Inspection) {
  rows.push(
    [
      fixture,
      step,
      item.bytes,
      item.primary.width,
      item.primary.height,
      item.exifToolSecondaryBytes,
      item.secondary?.width,
      item.secondary?.height,
      item.pureStatus,
      item.sharpGainMapBytes,
      item.gainmapJsBytes,
    ].join(','),
  )
}
for (const [name, runs] of Object.entries(variants)) {
  for (const [step, item] of Object.entries(runs)) row(name, step, item)
}
for (const [name, runs] of Object.entries(controls)) {
  for (const [where, steps] of Object.entries(runs)) {
    for (const [step, item] of Object.entries(steps)) row(`${name}-${where}`, step, item)
  }
}
await writeFile('results.csv', `${rows.join('\n')}\n`)

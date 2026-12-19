import { crc32 } from '../../../../src/codecs/crc32.ts'

// This is a bounded transport for the labs' own files. No compression, links,
// directory entries, extra fields, data descriptors, disk splits or ZIP64.
export const maxZipBytes = 64 * 1024 * 1024
export const maxZipEntries = 4096
const maxNameBytes = 512
const utf8 = 0x0800
const localSignature = 0x04034b50
const centralSignature = 0x02014b50
const endSignature = 0x06054b50
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

function check(condition: boolean, reason: string): void {
  if (!condition) throw new Error(`Invalid lab ZIP. ${reason}`)
}

function checkCount(count: number): void {
  check(count >= 1 && count <= maxZipEntries, 'Choose an archive with 1 to 4,096 files.')
}

function checkSize(length: number): void {
  check(length <= maxZipBytes, 'Choose an archive of at most 64 MiB, including headers.')
}

function addPath(paths: Set<string>, name: string): void {
  const parts = name.split('/')
  for (const part of parts) {
    check(
      part.length > 0 &&
        part.normalize('NFC') === part &&
        !/[. ]$/u.test(part) &&
        !/[<>:"\\|?*\p{Cc}\p{Cf}]/u.test(part) &&
        !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/iu.test(part),
      'Use portable relative file names.',
    )
  }
  const key = name.toLowerCase()
  check(!paths.has(key) && !paths.has(`${key}/`), 'Duplicate file or directory conflict.')
  paths.add(key)
  for (let slash = key.indexOf('/'); slash !== -1; slash = key.indexOf('/', slash + 1)) {
    check(!paths.has(key.slice(0, slash)), 'File used as directory.')
    paths.add(key.slice(0, slash + 1))
  }
}

export function storeZip(files: ReadonlyMap<string, Uint8Array>): Uint8Array<ArrayBuffer> {
  checkCount(files.size)
  let centralOffset = 0
  let centralSize = 0
  const paths = new Set<string>()
  const entries = []
  for (const [name, data] of files) {
    check(name.length <= maxNameBytes, 'Name too long.')
    const bytes = encoder.encode(name)
    check(bytes.length <= maxNameBytes && decoder.decode(bytes) === name, 'Invalid UTF-8 name.')
    addPath(paths, name)
    entries.push({ name, bytes, data })
    centralOffset += 30 + bytes.length + data.byteLength
    centralSize += 46 + bytes.length
    checkSize(centralOffset + centralSize + 22)
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  const out = new Uint8Array(centralOffset + centralSize + 22)
  const view = new DataView(out.buffer)
  let local = 0
  let central = centralOffset
  for (const { bytes, data } of entries) {
    view.setUint32(local, localSignature, true)
    view.setUint16(local + 4, 20, true)
    view.setUint16(local + 6, utf8, true)
    view.setUint16(local + 12, 33, true) // 1980-01-01 for deterministic downloads
    view.setUint32(local + 14, crc32(data), true)
    view.setUint32(local + 18, data.byteLength, true)
    view.setUint32(local + 22, data.byteLength, true)
    view.setUint16(local + 26, bytes.length, true)
    out.set(bytes, local + 30)
    out.set(data, local + 30 + bytes.length)

    view.setUint32(central, centralSignature, true)
    view.setUint16(central + 4, 20, true)
    out.copyWithin(central + 6, local + 4, local + 30)
    view.setUint32(central + 42, local, true)
    out.set(bytes, central + 46)
    local += 30 + bytes.length + data.byteLength
    central += 46 + bytes.length
  }
  view.setUint32(central, endSignature, true)
  view.setUint16(central + 8, files.size, true)
  view.setUint16(central + 10, files.size, true)
  view.setUint32(central + 12, centralSize, true)
  view.setUint32(central + 16, centralOffset, true)
  return out
}

/** The returned byte views borrow the archive buffer. Keep it immutable while reading. */
export function readZip(bytes: Uint8Array): Map<string, Uint8Array> {
  checkSize(bytes.byteLength)
  const end = bytes.byteLength - 22
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const u16 = (offset: number) => view.getUint16(offset, true)
  const u32 = (offset: number) => view.getUint32(offset, true)
  check(end >= 0 && u32(end) === endSignature && u16(end + 20) === 0, 'Missing end record.')
  const count = u16(end + 10)
  checkCount(count)
  check(u32(end + 4) === 0 && u16(end + 8) === count, 'Split archive.')
  const centralOffset = u32(end + 16)
  check(centralOffset + u32(end + 12) === end, 'Inconsistent directory length.')
  let central = centralOffset
  let local = 0
  const files = new Map<string, Uint8Array>()
  const paths = new Set<string>()
  for (let i = 0; i < count; i++) {
    check(central + 46 <= end && u32(central) === centralSignature, 'Missing central entry.')
    const nameBytes = u16(central + 28)
    check(
      nameBytes <= maxNameBytes &&
        central + 46 + nameBytes <= end &&
        u32(central + 30) === 0 &&
        u16(central + 34) === 0,
      'Invalid entry length or extra fields.',
    )
    const flags = u16(central + 8)
    const size = u32(central + 20)
    check(
      u16(central + 6) <= 20 &&
        (flags === utf8 || flags === 0) &&
        u16(central + 10) === 0 &&
        u32(central + 24) === size,
      'Choose an uncompressed, store-only ZIP from the lab.',
    )
    const attributes = u32(central + 38)
    const kind = (attributes >>> 16) & 0xf000
    check((attributes & 0x10) === 0 && (kind === 0 || kind === 0x8000), 'Expected regular files.')
    const payload = local + 30 + nameBytes
    check(
      local === u32(central + 42) &&
        payload + size <= centralOffset &&
        u32(local) === localSignature,
      'Invalid local entry offset or length.',
    )
    for (let j = 0; j < 26; j++) {
      check(
        bytes[local + 4 + j] === bytes[central + 6 + j],
        'Conflicting local and central records.',
      )
    }
    const encoded = bytes.subarray(central + 46, central + 46 + nameBytes)
    for (let j = 0; j < nameBytes; j++) {
      check(
        encoded[j] === bytes[local + 30 + j] && (flags === utf8 || (encoded[j] ?? 255) < 128),
        'Conflicting entry names or encoding.',
      )
    }
    const name = decoder.decode(encoded)
    addPath(paths, name)
    const data = bytes.subarray(payload, payload + size)
    check(crc32(data) === u32(central + 16), 'File checksum mismatch.')
    files.set(name, data)
    local = payload + size
    central += 46 + nameBytes
  }
  check(central === end && local === centralOffset, 'Unlisted data or missing entries.')
  return files
}

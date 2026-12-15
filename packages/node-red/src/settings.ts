// The editor and the runtime also handle flows imported with omitted settings.
export const defaults = {
  maxInputBytes: 10_000_000,
  maxPixels: 20_000_000,
  maxWidth: 1600,
  maxHeight: 1600,
  format: 'jpeg',
  fit: 'inside',
  quality: 90,
  maxBytes: 100_000,
  minQuality: 45,
  fallbackWidth: 640,
} as const

// Imported settings can be numbers while the editor sends strings.
export function wholeNumber(value: unknown, min = 1, max = Number.MAX_SAFE_INTEGER) {
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= min && n <= max ? n : undefined
}

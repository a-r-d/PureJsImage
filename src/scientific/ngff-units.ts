const units = new Map([
  ['nm', 'nanometer'],
  ['µm', 'micrometer'],
  ['μm', 'micrometer'],
  ['um', 'micrometer'],
  ['mm', 'millimeter'],
  ['cm', 'centimeter'],
  ['m', 'meter'],
  ['Å', 'angstrom'],
])

const names = new Set(units.values())

/** Accept the same canonical length names we emit when reopening a stack. */
export const ngffLengthUnit = (unit: string): string | undefined =>
  units.get(unit) ?? (names.has(unit) ? unit : undefined)

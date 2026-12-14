import { invalidInput } from './errors.ts'

// CSS named colors, including the gray/grey spellings.
const named: Readonly<Record<string, string>> = {
  aliceblue: 'f0f8ff',
  antiquewhite: 'faebd7',
  aqua: '00ffff',
  aquamarine: '7fffd4',
  azure: 'f0ffff',
  beige: 'f5f5dc',
  bisque: 'ffe4c4',
  black: '000000',
  blanchedalmond: 'ffebcd',
  blue: '0000ff',
  blueviolet: '8a2be2',
  brown: 'a52a2a',
  burlywood: 'deb887',
  cadetblue: '5f9ea0',
  chartreuse: '7fff00',
  chocolate: 'd2691e',
  coral: 'ff7f50',
  cornflowerblue: '6495ed',
  cornsilk: 'fff8dc',
  crimson: 'dc143c',
  cyan: '00ffff',
  darkblue: '00008b',
  darkcyan: '008b8b',
  darkgoldenrod: 'b8860b',
  darkgray: 'a9a9a9',
  darkgreen: '006400',
  darkkhaki: 'bdb76b',
  darkmagenta: '8b008b',
  darkolivegreen: '556b2f',
  darkorange: 'ff8c00',
  darkorchid: '9932cc',
  darkred: '8b0000',
  darksalmon: 'e9967a',
  darkseagreen: '8fbc8f',
  darkslateblue: '483d8b',
  darkslategray: '2f4f4f',
  darkturquoise: '00ced1',
  darkviolet: '9400d3',
  deeppink: 'ff1493',
  deepskyblue: '00bfff',
  dimgray: '696969',
  dodgerblue: '1e90ff',
  firebrick: 'b22222',
  floralwhite: 'fffaf0',
  forestgreen: '228b22',
  fuchsia: 'ff00ff',
  gainsboro: 'dcdcdc',
  ghostwhite: 'f8f8ff',
  gold: 'ffd700',
  goldenrod: 'daa520',
  gray: '808080',
  green: '008000',
  greenyellow: 'adff2f',
  honeydew: 'f0fff0',
  hotpink: 'ff69b4',
  indianred: 'cd5c5c',
  indigo: '4b0082',
  ivory: 'fffff0',
  khaki: 'f0e68c',
  lavender: 'e6e6fa',
  lavenderblush: 'fff0f5',
  lawngreen: '7cfc00',
  lemonchiffon: 'fffacd',
  lightblue: 'add8e6',
  lightcoral: 'f08080',
  lightcyan: 'e0ffff',
  lightgoldenrodyellow: 'fafad2',
  lightgray: 'd3d3d3',
  lightgreen: '90ee90',
  lightpink: 'ffb6c1',
  lightsalmon: 'ffa07a',
  lightseagreen: '20b2aa',
  lightskyblue: '87cefa',
  lightslategray: '778899',
  lightsteelblue: 'b0c4de',
  lightyellow: 'ffffe0',
  lime: '00ff00',
  limegreen: '32cd32',
  linen: 'faf0e6',
  magenta: 'ff00ff',
  maroon: '800000',
  mediumaquamarine: '66cdaa',
  mediumblue: '0000cd',
  mediumorchid: 'ba55d3',
  mediumpurple: '9370db',
  mediumseagreen: '3cb371',
  mediumslateblue: '7b68ee',
  mediumspringgreen: '00fa9a',
  mediumturquoise: '48d1cc',
  mediumvioletred: 'c71585',
  midnightblue: '191970',
  mintcream: 'f5fffa',
  mistyrose: 'ffe4e1',
  moccasin: 'ffe4b5',
  navajowhite: 'ffdead',
  navy: '000080',
  oldlace: 'fdf5e6',
  olive: '808000',
  olivedrab: '6b8e23',
  orange: 'ffa500',
  orangered: 'ff4500',
  orchid: 'da70d6',
  palegoldenrod: 'eee8aa',
  palegreen: '98fb98',
  paleturquoise: 'afeeee',
  palevioletred: 'db7093',
  papayawhip: 'ffefd5',
  peachpuff: 'ffdab9',
  peru: 'cd853f',
  pink: 'ffc0cb',
  plum: 'dda0dd',
  powderblue: 'b0e0e6',
  purple: '800080',
  rebeccapurple: '663399',
  red: 'ff0000',
  rosybrown: 'bc8f8f',
  royalblue: '4169e1',
  saddlebrown: '8b4513',
  salmon: 'fa8072',
  sandybrown: 'f4a460',
  seagreen: '2e8b57',
  seashell: 'fff5ee',
  sienna: 'a0522d',
  silver: 'c0c0c0',
  skyblue: '87ceeb',
  slateblue: '6a5acd',
  slategray: '708090',
  snow: 'fffafa',
  springgreen: '00ff7f',
  steelblue: '4682b4',
  tan: 'd2b48c',
  teal: '008080',
  thistle: 'd8bfd8',
  tomato: 'ff6347',
  transparent: '00000000',
  turquoise: '40e0d0',
  violet: 'ee82ee',
  wheat: 'f5deb3',
  white: 'ffffff',
  whitesmoke: 'f5f5f5',
  yellow: 'ffff00',
  yellowgreen: '9acd32',
}
const fail = (): never => {
  throw invalidInput('Expected a CSS named, hex, RGB or HSL color')
}
const scalar = (v: string) => {
  if (!/^[+-]?(?:\d*\.\d+|\d+)(?:e[+-]?\d+)?$/.test(v) || !Number.isFinite(Number(v))) fail()
  return Number(v)
}
const fraction = (v: string, max = 1) =>
  Math.min(1, Math.max(0, v.endsWith('%') ? scalar(v.slice(0, -1)) / 100 : scalar(v) / max))
const byte = (v: number) =>
  Math.round(255 * v)
    .toString(16)
    .padStart(2, '0')
const percent = (v: string) => (v.endsWith('%') ? fraction(v) : fail())

/** Convert concrete sRGB CSS colors to #rrggbb or #rrggbbaa, without a DOM. */
export function cssColor(value: string): `#${string}` {
  if (typeof value !== 'string' || value.length > 256) fail()
  const text = value.trim().toLowerCase()
  const key = text.replace('grey', 'gray')
  if (Object.hasOwn(named, key)) return `#${named[key]}`
  if (/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/.test(text)) {
    const hex = text.slice(1)
    return `#${hex.length < 5 ? hex.replace(/./g, '$&$&') : hex}`
  }
  const match = /^(rgb|hsl)a?\(([^()]+)\)$/.exec(text)
  if (!match?.[2]) return fail()
  const args = match[2].trim()
  const [colors, opacity, ...rest] = args.split('/')
  const comma = args.includes(',')
  if (rest.length || !colors || (comma && opacity !== undefined)) return fail()
  const parts = comma ? args.split(',').map((x) => x.trim()) : colors.trim().split(/\s+/)
  const alpha = comma && parts.length === 4 ? parts.pop() : opacity?.trim()
  const [x, y, z] = parts
  if (parts.length !== 3 || !x || !y || !z) return fail()
  const suffix = alpha === undefined ? '' : byte(fraction(alpha))
  if (match[1] === 'rgb')
    return `#${byte(fraction(x, 255))}${byte(fraction(y, 255))}${byte(fraction(z, 255))}${suffix}`
  const unit = /(turn|deg|grad|rad)$/.exec(x)?.[0] ?? ''
  const degrees =
    scalar(x.slice(0, x.length - unit.length)) *
    (unit === 'turn' ? 360 : unit === 'grad' ? 0.9 : unit === 'rad' ? 180 / Math.PI : 1)
  if (!Number.isFinite(degrees)) fail()
  const hue = ((degrees % 360) + 360) % 360
  const l = percent(z),
    a = percent(y) * Math.min(l, 1 - l)
  const channel = (n: number) => {
    const k = (n + hue / 30) % 12
    return byte(l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))
  }
  return `#${channel(0)}${channel(8)}${channel(4)}${suffix}`
}

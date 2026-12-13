// Keep technical terms (Node.js, LIMIT_EXCEEDED, 0.21) intact in plain-language questions.
const filler = new Set(
  'a an and are can do does for how i in is it me my of on the to what why with'.split(' '),
)

export function searchTerms(query: string): string[] {
  const words = query.toLowerCase().match(/[\p{L}\p{N}_]+(?:\.[\p{L}\p{N}_]+)*/gu) ?? []
  if (!words.length) return [query.trim()]
  const terms = words.filter((word) => !filler.has(word))
  return terms.length ? terms : words
}

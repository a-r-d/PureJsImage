/** Skip complete prolog tokens in a bounded probe. Never join text across markup. */
export const xmlRootPrefix = (text: string): string => {
  let offset = 0
  while (offset < text.length) {
    while (/\s/u.test(text[offset] ?? '')) offset++
    if (text.startsWith('<!--', offset)) {
      const end = text.indexOf('-->', offset + 4)
      if (end < 0) return ''
      offset = end + 3
    } else if (text.startsWith('<?', offset)) {
      const end = text.indexOf('?>', offset + 2)
      if (end < 0) return ''
      offset = end + 2
    } else {
      return text.slice(offset)
    }
  }
  return ''
}

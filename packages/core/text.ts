const STOPWORDS = new Set(
  'a an and are as at be been being but by can could did do does for from had has have how if in into is it its just may might more most must my no not of on only or other our over same should so some such than that the their then there these they this those to too under until up very was we were what when where which while who why will with would you your'.split(
    ' ',
  ),
)

function stem(word: string): string {
  if (word.endsWith('ies') && word.length > 5) return `${word.slice(0, -3)}y`
  if (word.endsWith('ing') && word.length > 5) return word.slice(0, -3)
  if (word.endsWith('es') && word.length > 4) return word.slice(0, -2)
  if (word.endsWith('s') && word.length > 3 && !word.endsWith('ss')) {
    return word.slice(0, -1)
  }
  return word
}

export function terms(text: string): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')

  for (const word of words) {
    if (word.length < 3 || STOPWORDS.has(word)) continue
    const term = stem(word)
    if (term.length < 3 || seen.has(term)) continue
    seen.add(term)
    result.push(term)
  }

  return result
}

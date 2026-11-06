import type { Source } from './types'
import { terms } from './text'

const MAX_SOURCES = 2
const RELATIVE_FLOOR = 0.9

export function retrieve(
  prompt: string,
  sources: Source[],
  limit = MAX_SOURCES,
): Source[] {
  const query = terms(prompt)
  if (query.length === 0 || sources.length === 0) return []

  const docs = sources.map((source) => ({
    source,
    title: new Set(terms(source.title)),
    body: new Set(terms(source.text)),
  }))

  const documentFrequency = new Map<string, number>()
  for (const term of query) {
    let count = 0
    for (const doc of docs) {
      if (doc.title.has(term) || doc.body.has(term)) count += 1
    }
    documentFrequency.set(term, count)
  }

  const idf = (term: string) => {
    const frequency = documentFrequency.get(term) ?? 0
    return Math.log((docs.length + 1) / (frequency + 1)) + 1
  }

  const scored = docs
    .map((doc) => {
      let score = 0
      for (const term of query) {
        if (doc.title.has(term)) score += idf(term) * 2.2
        else if (doc.body.has(term)) score += idf(term)
      }
      return { source: doc.source, score }
    })
    .filter((item) => item.score > 0)

  scored.sort(
    (a, b) => b.score - a.score || a.source.id.localeCompare(b.source.id),
  )

  const top = scored[0]?.score ?? 0
  return scored
    .filter((item) => item.score >= top * RELATIVE_FLOOR)
    .slice(0, limit)
    .map((item) => item.source)
}

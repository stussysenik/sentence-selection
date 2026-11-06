import type {
  AssembledSection,
  AssembledSentence,
  AssembledSource,
  Assembly,
  PromptResult,
} from './types'

export function assemble(results: PromptResult[]): Assembly {
  const citationBySource = new Map<string, number>()
  const sources: AssembledSource[] = []
  const sections: AssembledSection[] = []
  let sentenceCount = 0

  for (const result of results) {
    const seen = new Set<string>()
    const sentences: AssembledSentence[] = []

    for (const selection of result.selections) {
      const key = `${selection.sourceId}:${selection.id}`
      if (seen.has(key)) continue
      seen.add(key)

      let citation = citationBySource.get(selection.sourceId)
      if (citation === undefined) {
        citation = sources.length + 1
        citationBySource.set(selection.sourceId, citation)
        sources.push({
          n: citation,
          id: selection.sourceId,
          url: selection.sourceUrl,
          title: selection.sourceTitle,
        })
      }

      sentences.push({ ...selection, citation })
      sentenceCount += 1
    }

    sections.push({
      prompt: result.prompt,
      omitted: sentences.length === 0,
      sentences,
    })
  }

  return { sections, sources, sentenceCount }
}

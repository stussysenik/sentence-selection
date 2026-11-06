import type {
  Complete,
  IndexedSource,
  SelectResult,
  Source,
  SourceSentence,
} from './types'
import { terms } from './text'

const MAX_SELECTED = 3
const ID_PATTERN = /^s_(\d+)$/

const SYSTEM = `You select sentences from one source. Output only JSON with this shape: {"selected":["s_0","s_3"]}.
Rules:
- Choose 0 to 3 ids.
- Only ids listed by the user are valid.
- Select sentences that directly answer the research prompt.
- Never copy, quote, summarize, or rewrite sentence text.
- If nothing is relevant, output {"selected":[]}.`

export function indexSource(source: Source): IndexedSource {
  const parts = source.text
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean)

  return {
    source,
    sentences: parts.map((text, index) => ({ id: `s_${index}`, text })),
  }
}

export type SelectionParse = {
  ok: boolean
  ids: unknown[]
}

export function parseSelectionJson(raw: string): SelectionParse {
  try {
    const value: unknown = JSON.parse(raw)
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return { ok: false, ids: [] }
    }
    const selected = (value as Record<string, unknown>).selected
    if (!Array.isArray(selected)) return { ok: false, ids: [] }
    return { ok: true, ids: selected }
  } catch {
    return { ok: false, ids: [] }
  }
}

export function validateSelection(
  rawIds: unknown[],
  sentenceCount: number,
  limit = MAX_SELECTED,
): { valid: string[]; rejected: string[] } {
  const valid: string[] = []
  const rejected: string[] = []
  const seen = new Set<string>()

  for (const raw of rawIds) {
    if (typeof raw !== 'string') {
      rejected.push(String(raw))
      continue
    }
    const match = ID_PATTERN.exec(raw)
    if (!match) {
      rejected.push(raw)
      continue
    }
    const index = Number(match[1])
    if (!Number.isInteger(index) || index < 0 || index >= sentenceCount) {
      rejected.push(raw)
      continue
    }
    if (seen.has(raw)) continue
    if (valid.length >= limit) {
      rejected.push(raw)
      continue
    }
    seen.add(raw)
    valid.push(raw)
  }

  return { valid, rejected }
}

export type SelectOptions = {
  prompt: string
  indexed: IndexedSource
  complete?: Complete
  signal?: AbortSignal
  injectInvalid?: string
}

export async function selectSentences({
  prompt,
  indexed,
  complete,
  signal,
  injectInvalid,
}: SelectOptions): Promise<SelectResult> {
  const { sentences } = indexed
  const byId = new Map(sentences.map((sentence) => [sentence.id, sentence]))

  if (complete) {
    let raw: string
    try {
      raw = await complete(
        SYSTEM,
        buildSelectionPrompt(prompt, indexed),
        signal,
      )
    } catch (error) {
      if (signal?.aborted) throw error
      return { selected: [], rejected: [], parseFailed: true, mode: 'llm' }
    }

    const parsed = parseSelectionJson(raw)
    if (!parsed.ok) {
      return { selected: [], rejected: [], parseFailed: true, mode: 'llm' }
    }

    const rawIds = injectInvalid ? [...parsed.ids, injectInvalid] : parsed.ids
    const { valid, rejected } = validateSelection(rawIds, sentences.length)
    return {
      selected: resolve(valid, byId),
      rejected,
      parseFailed: false,
      mode: 'llm',
    }
  }

  const heuristic = heuristicSelection(prompt, sentences)
  const rawIds = injectInvalid ? [...heuristic, injectInvalid] : heuristic
  const { valid, rejected } = validateSelection(rawIds, sentences.length)
  return {
    selected: resolve(valid, byId),
    rejected,
    parseFailed: false,
    mode: 'heuristic',
  }
}

export function heuristicSelection(
  prompt: string,
  sentences: SourceSentence[],
): string[] {
  const query = terms(prompt)
  if (query.length === 0) return []

  const scored = sentences.map((sentence, index) => {
    const available = new Set(terms(sentence.text))
    let score = 0
    for (const term of query) {
      if (available.has(term)) score += 1
    }
    return { id: sentence.id, score, index }
  })

  return scored
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, MAX_SELECTED)
    .map((item) => item.id)
}

function buildSelectionPrompt(prompt: string, indexed: IndexedSource): string {
  const lines = indexed.sentences.map(
    (sentence) => `${sentence.id}: ${sentence.text}`,
  )
  return `RESEARCH PROMPT\n${prompt}\n\nSENTENCES\n${lines.join('\n')}`
}

function resolve(
  ids: string[],
  byId: Map<string, SourceSentence>,
): SourceSentence[] {
  return ids.flatMap((id) => {
    const sentence = byId.get(id)
    return sentence ? [sentence] : []
  })
}

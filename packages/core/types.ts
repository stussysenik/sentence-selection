export type Source = {
  id: string
  url: string
  title: string
  text: string
}

export type SourceSentence = {
  id: string
  text: string
}

export type IndexedSource = {
  source: Source
  sentences: SourceSentence[]
}

export type Selection = {
  id: string
  text: string
  sourceId: string
  sourceUrl: string
  sourceTitle: string
}

export type RejectedSelection = {
  sourceId: string
  ids: string[]
}

export type Complete = (
  system: string,
  user: string,
  signal?: AbortSignal,
) => Promise<string>

export type DecompositionMode = 'llm' | 'heuristic' | 'fallback' | 'single'

export type Decomposition = {
  prompts: string[]
  mode: DecompositionMode
}

export type SelectionMode = 'llm' | 'heuristic'

export type SelectResult = {
  selected: SourceSentence[]
  rejected: string[]
  parseFailed: boolean
  mode: SelectionMode
}

export type PromptResult = {
  prompt: string
  selections: Selection[]
  rejected: RejectedSelection[]
  parseFailed: boolean
}

export type AssembledSentence = Selection & {
  citation: number
}

export type AssembledSection = {
  prompt: string
  omitted: boolean
  sentences: AssembledSentence[]
}

export type AssembledSource = {
  n: number
  id: string
  url: string
  title: string
}

export type Assembly = {
  sections: AssembledSection[]
  sources: AssembledSource[]
  sentenceCount: number
}

import { Hono } from 'hono'
import { decompose } from '../../packages/core/decompose'
import { retrieve } from '../../packages/core/retrieve'
import { indexSource, selectSentences } from '../../packages/core/select'
import { assemble } from '../../packages/core/assemble'
import type { PromptResult, Selection, Source } from '../../packages/core/types'
import { createProvider } from './llm'

const MAX_PROMPT = 2000
const MAX_RESEARCH_PROMPT = 400

export const app = new Hono()

export async function loadCorpus(
  dir = Bun.env.SOURCES_DIR ??
    new URL('../../sources/', import.meta.url).pathname,
): Promise<Source[]> {
  const scanner = new Bun.Glob('*.txt')
  const sources: Source[] = []

  for await (const path of scanner.scan({ cwd: dir, absolute: true })) {
    const raw = await Bun.file(path).text()
    const source = parseSource(raw, path)
    if (!source) {
      console.warn('[corpus] skipped file without URL frontmatter', path)
      continue
    }
    sources.push(source)
  }

  return sources.sort((a, b) => a.id.localeCompare(b.id))
}

export function parseSource(raw: string, filePath: string): Source | null {
  const text = raw.replace(/\r\n/g, '\n')
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text)
  if (!match) return null

  const meta = new Map<string, string>()
  for (const line of match[1].split('\n')) {
    const colon = line.indexOf(':')
    if (colon < 0) continue
    meta.set(line.slice(0, colon).trim(), line.slice(colon + 1).trim())
  }

  const url = meta.get('url')
  if (!url) return null

  const id = (filePath.split('/').pop() ?? 'source').replace(/\.txt$/, '')
  return { id, url, title: meta.get('title') ?? id, text: match[2].trim() }
}

function corpusPayload(corpus: Source[], results: PromptResult[]) {
  const used = new Set<string>()
  for (const result of results) {
    for (const selection of result.selections) used.add(selection.sourceId)
  }

  return corpus
    .filter((source) => used.has(source.id))
    .map((source) => ({ ...source, sentences: indexSource(source).sentences }))
}

app.get('/', () => {
  return new Response(Bun.file(new URL('./index.html', import.meta.url)), {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
    },
  })
})

app.post('/research', async (c) => {
  let body: { prompt?: unknown; researchPrompt?: unknown }
  try {
    body = await c.req.json()
  } catch {
    return c.json({ error: 'invalid_json' }, 400)
  }

  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : ''
  const researchPrompt =
    typeof body.researchPrompt === 'string' ? body.researchPrompt.trim() : ''

  if (!prompt || prompt.length > MAX_PROMPT) {
    return c.json({ error: 'prompt_required', max: MAX_PROMPT }, 400)
  }
  if (researchPrompt.length > MAX_RESEARCH_PROMPT) {
    return c.json(
      { error: 'research_prompt_too_long', max: MAX_RESEARCH_PROMPT },
      400,
    )
  }

  const signal = c.req.raw.signal
  const provider = createProvider()
  const started = performance.now()

  try {
    const corpus = await loadCorpus()
    const decomposition = researchPrompt
      ? { prompts: [researchPrompt], mode: 'single' as const }
      : await decompose(prompt, provider.complete ?? undefined, signal)

    const results: PromptResult[] = await Promise.all(
      decomposition.prompts.map(async (item) => {
        const sources = retrieve(item, corpus)
        const outcomes = await Promise.all(
          sources.map(async (source) => {
            const outcome = await selectSentences({
              prompt: item,
              indexed: indexSource(source),
              complete: provider.complete ?? undefined,
              signal,
              injectInvalid: Bun.env.INJECT_INVALID_ID || undefined,
            })

            const selected: Selection[] = outcome.selected.map((sentence) => ({
              ...sentence,
              sourceId: source.id,
              sourceUrl: source.url,
              sourceTitle: source.title,
            }))

            if (outcome.rejected.length > 0) {
              console.warn('[select] rejected sentence ids', {
                prompt: item,
                source: source.id,
                ids: outcome.rejected,
              })
            }

            return {
              sourceId: source.id,
              selected,
              rejected: outcome.rejected,
              parseFailed: outcome.parseFailed,
            }
          }),
        )

        return {
          prompt: item,
          selections: outcomes.flatMap((outcome) => outcome.selected),
          rejected: outcomes
            .filter((outcome) => outcome.rejected.length > 0)
            .map((outcome) => ({
              sourceId: outcome.sourceId,
              ids: outcome.rejected,
            })),
          parseFailed: outcomes.some((outcome) => outcome.parseFailed),
        }
      }),
    )

    const assembly = assemble(results)

    return c.json({
      prompt,
      sections: assembly.sections,
      sources: assembly.sources,
      corpus: corpusPayload(corpus, results),
      meta: {
        provider: provider.name,
        decomposedBy: decomposition.mode,
        sentences: assembly.sentenceCount,
        rejected: results.flatMap((result) => result.rejected),
        parseFailures: results.filter((result) => result.parseFailed).length,
        durationMs: Math.round(performance.now() - started),
      },
    })
  } catch (error) {
    if (signal.aborted) return c.json({ error: 'aborted' }, 408)
    console.error('[research]', error)
    return c.json({ error: 'internal' }, 500)
  }
})

if (import.meta.main) {
  const port = Number(Bun.env.PORT ?? 3000)
  Bun.serve({ port, fetch: app.fetch })
  console.log(`Retrieval listening on http://localhost:${port}`)
}

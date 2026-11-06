import { describe, expect, test } from 'bun:test'
import { app, loadCorpus } from './apps/web/server'
import { decompose, heuristicPrompts } from './packages/core/decompose'
import { retrieve } from './packages/core/retrieve'
import {
  indexSource,
  parseSelectionJson,
  selectSentences,
  validateSelection,
} from './packages/core/select'
import { assemble } from './packages/core/assemble'
import type {
  Assembly,
  Complete,
  PromptResult,
  Selection,
} from './packages/core/types'

delete Bun.env.LLM_API_KEY
delete Bun.env.OPENAI_API_KEY
delete Bun.env.INJECT_INVALID_ID

const corpusDir = new URL('./sources/', import.meta.url).pathname

async function rawSources(): Promise<Map<string, string>> {
  const files = new Map<string, string>()
  for await (const path of new Bun.Glob('*.txt').scan({
    cwd: corpusDir,
    absolute: true,
  })) {
    const id = (path.split('/').pop() ?? '').replace(/\.txt$/, '')
    files.set(id, await Bun.file(path).text())
  }
  return files
}

async function research(prompt: string) {
  const response = await app.request('/research', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt }),
  })
  return { response, data: await response.json() }
}

async function coreRun(prompt: string): Promise<Assembly> {
  const corpus = await loadCorpus()
  const decomposition = await decompose(prompt)
  const results: PromptResult[] = []

  for (const item of decomposition.prompts) {
    const selections: Selection[] = []
    for (const source of retrieve(item, corpus)) {
      const outcome = await selectSentences({
        prompt: item,
        indexed: indexSource(source),
      })
      selections.push(
        ...outcome.selected.map((sentence) => ({
          ...sentence,
          sourceId: source.id,
          sourceUrl: source.url,
          sourceTitle: source.title,
        })),
      )
    }
    results.push({
      prompt: item,
      selections,
      rejected: [],
      parseFailed: false,
    })
  }

  return assemble(results)
}

describe('corpus and sentence indexing', () => {
  test('has 6-10 sourced files and every indexed sentence is a raw-file substring', async () => {
    const sources = await loadCorpus()
    const raw = await rawSources()

    expect(sources.length).toBeGreaterThanOrEqual(6)
    expect(sources.length).toBeLessThanOrEqual(10)
    expect(raw.size).toBe(sources.length)

    for (const source of sources) {
      expect(source.url).toMatch(/^https:\/\//)
      const indexed = indexSource(source)
      expect(indexed.sentences.length).toBeGreaterThan(0)
      for (const sentence of indexed.sentences) {
        expect(raw.get(source.id)?.includes(sentence.text)).toBe(true)
      }
    }
  })
})

describe('selection contract', () => {
  test('rejects invalid ids and caps valid ids at three', () => {
    const parsed = parseSelectionJson('{"selected":["s_1","s_99"]}')
    expect(parsed.ok).toBe(true)

    const { valid, rejected } = validateSelection(parsed.ids, 5)
    expect(valid).toEqual(['s_1'])
    expect(rejected).toEqual(['s_99'])

    const capped = validateSelection(['s_0', 's_1', 's_2', 's_3'], 10)
    expect(capped.valid).toEqual(['s_0', 's_1', 's_2'])
    expect(capped.rejected).toEqual(['s_3'])
  })

  test('discards prose and code-fenced JSON, never repairs it', () => {
    expect(parseSelectionJson('The best sentence is s_1.').ok).toBe(false)
    expect(parseSelectionJson('```json\n{"selected":["s_1"]}\n```').ok).toBe(false)
    expect(parseSelectionJson('{"selected":"s_1"}').ok).toBe(false)
    expect(parseSelectionJson('{"ids":["s_1"]}').ok).toBe(false)
  })

  test('a model returning prose selects nothing', async () => {
    const corpus = await loadCorpus()
    const source = corpus.find((item) => item.id === 'sky')
    expect(source).toBeDefined()

    const prose: Complete = async () => 'Blue light scatters in every direction.'
    const result = await selectSentences({
      prompt: 'Why is the sky blue?',
      indexed: indexSource(source!),
      complete: prose,
    })

    expect(result.selected).toEqual([])
    expect(result.parseFailed).toBe(true)
  })

  test('a model returning s_99 keeps valid sentences and reports the invalid id', async () => {
    const corpus = await loadCorpus()
    const source = corpus.find((item) => item.id === 'sky')
    expect(source).toBeDefined()

    const withInvalid: Complete = async () =>
      '{"selected":["s_1","s_99"]}'
    const result = await selectSentences({
      prompt: 'Why is the sky blue?',
      indexed: indexSource(source!),
      complete: withInvalid,
    })

    expect(result.selected.map((sentence) => sentence.id)).toEqual(['s_1'])
    expect(result.rejected).toEqual(['s_99'])
    expect(result.selected[0]?.text).toBe(indexSource(source!).sentences[1]?.text)
  })
})

describe('decomposition', () => {
  test('fans one complex prompt into self-contained research prompts', async () => {
    const prompt =
      'Moving to Portugal with kids — healthcare, cost of living, schools'
    const result = await decompose(prompt)

    expect(result.mode).toBe('heuristic')
    expect(result.prompts.length).toBeGreaterThanOrEqual(2)
    expect(
      result.prompts.every((item) =>
        item.startsWith('Moving to Portugal with kids:'),
      ),
    ).toBe(true)
  })

  test('an unusable model response falls back to the original prompt', async () => {
    const prose: Complete = async () => 'Here are several prompts for you.'
    const result = await decompose('Two parts?', prose)

    expect(result.mode).toBe('fallback')
    expect(result.prompts).toEqual(['Two parts?'])
  })

  test('a valid JSON model response is parsed and capped', async () => {
    const complete: Complete = async () =>
      '{"prompts":["one","two","three","four","five","six"]}'
    const result = await decompose('Question?', complete)

    expect(result.mode).toBe('llm')
    expect(result.prompts).toEqual(['one', 'two', 'three', 'four', 'five'])
  })
})

describe('retrieval and assembly', () => {
  test('each research prompt retrieves its own source', async () => {
    const corpus = await loadCorpus()
    const prompts = heuristicPrompts(
      'Moving to Portugal with kids — healthcare, cost of living, schools',
    )

    const picked = prompts.map((prompt) =>
      retrieve(prompt, corpus).map((source) => source.id),
    )

    expect(picked[0]).toContain('portugal-healthcare')
    expect(picked[1]).toContain('portugal-cost')
    expect(picked[2]).toContain('portugal-schools')
  })

  test('one messy prompt fans out to verbatim sentences from different sources, deterministically', async () => {
    const prompt =
      'Moving to Portugal with kids — healthcare, cost of living, schools'
    const first = await coreRun(prompt)
    const second = await coreRun(prompt)
    const corpus = await loadCorpus()
    const byUrl = new Map(corpus.map((source) => [source.url, source.text]))

    expect(first).toEqual(second)
    expect(first.sections.filter((section) => !section.omitted).length).toBeGreaterThanOrEqual(2)

    const urls = new Set(
      first.sections.flatMap((section) =>
        section.sentences.map((sentence) => sentence.sourceUrl),
      ),
    )
    expect(urls.size).toBeGreaterThanOrEqual(2)

    for (const section of first.sections) {
      for (const sentence of section.sentences) {
        expect(byUrl.get(sentence.sourceUrl)?.includes(sentence.text)).toBe(true)
        expect(sentence.id).toMatch(/^s_\d+$/)
        expect(sentence.citation).toBeGreaterThan(0)
      }
    }
  })

  test('assembly keeps one citation number per source and flags empty sections', () => {
    const selection = (
      sourceId: string,
      sourceUrl: string,
      id: string,
      text: string,
    ): Selection => ({
      id,
      text,
      sourceId,
      sourceUrl,
      sourceTitle: sourceId,
    })

    const assembly = assemble([
      {
        prompt: 'first',
        selections: [selection('one', 'https://one.test', 's_0', 'A.')],
        rejected: [],
        parseFailed: false,
      },
      {
        prompt: 'empty',
        selections: [],
        rejected: [],
        parseFailed: false,
      },
      {
        prompt: 'third',
        selections: [
          selection('one', 'https://one.test', 's_1', 'B.'),
          selection('two', 'https://two.test', 's_0', 'C.'),
        ],
        rejected: [],
        parseFailed: false,
      },
    ])

    expect(assembly.sources.map((source) => source.n)).toEqual([1, 2])
    expect(assembly.sections[0]?.sentences[0]?.citation).toBe(1)
    expect(assembly.sections[1]?.omitted).toBe(true)
    expect(assembly.sections[2]?.sentences.map((sentence) => sentence.citation)).toEqual([1, 2])
    expect(assembly.sentenceCount).toBe(3)
  })
})

describe('POST /research', () => {
  test('returns fan-out, citations, and a verbatim corpus payload', async () => {
    const { response, data } = await research(
      'Why is the sky blue and how do volcanoes work?',
    )

    expect(response.status).toBe(200)
    expect(data.meta.provider).toBe('deterministic')
    expect(data.sections.length).toBeGreaterThanOrEqual(2)

    const urls = new Set(
      data.sections.flatMap((section: { sentences: Array<{ sourceUrl: string }> }) =>
        section.sentences.map((sentence) => sentence.sourceUrl),
      ),
    )
    expect(urls.size).toBeGreaterThanOrEqual(2)

    const corpus = await loadCorpus()
    const byUrl = new Map(corpus.map((source) => [source.url, source.text]))

    for (const section of data.sections) {
      for (const sentence of section.sentences) {
        expect(byUrl.get(sentence.sourceUrl)?.includes(sentence.text)).toBe(true)
      }
    }

    for (const source of data.corpus) {
      expect(source.text.includes(source.sentences[0].text)).toBe(true)
    }
  })

  test('injected s_99 is rejected, logged, and never rendered', async () => {
    Bun.env.INJECT_INVALID_ID = 's_99'
    try {
      const { response, data } = await research('Why is the sky blue?')
      expect(response.status).toBe(200)
      expect(data.meta.rejected.flatMap((item: { ids: string[] }) => item.ids)).toContain(
        's_99',
      )
      expect(data.meta.sentences).toBeGreaterThan(0)

      const rendered = data.sections.flatMap(
        (section: { sentences: Array<{ id: string }> }) => section.sentences,
      )
      expect(rendered.length).toBeGreaterThan(0)
      for (const sentence of rendered) {
        expect(sentence.id).not.toBe('s_99')
      }
    } finally {
      delete Bun.env.INJECT_INVALID_ID
    }
  })

  test('retry runs one research prompt without decomposition', async () => {
    const response = await app.request('/research', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        prompt: 'ignored context',
        researchPrompt: 'How do volcanoes work?',
      }),
    })
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(data.meta.decomposedBy).toBe('single')
    expect(data.sections).toHaveLength(1)
    expect(data.sections[0].prompt).toBe('How do volcanoes work?')
  })

  test('empty prompts are rejected before any retrieval', async () => {
    const { response } = await research('   ')
    expect(response.status).toBe(400)
  })

  test('LLM mode follows the same JSON contracts and discards prose', async () => {
    let mode: 'json' | 'prose' = 'json'

    const mock = Bun.serve({
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as {
          messages: Array<{ role: string; content: string }>
        }
        const user =
          body.messages.find((message) => message.role === 'user')?.content ?? ''

        if (!user.includes('SENTENCES')) {
          return Response.json({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    prompts: [
                      'How do volcanoes form?',
                      'What are volcano eruption types?',
                    ],
                  }),
                },
              },
            ],
          })
        }

        if (mode === 'prose') {
          return Response.json({
            choices: [{ message: { content: 'I selected s_0 from the source.' } }],
          })
        }

        const ids = Array.from(user.matchAll(/^(s_\d+): /gm)).map(
          (match) => match[1],
        )
        return Response.json({
          choices: [
            {
              message: {
                content: JSON.stringify({ selected: ids.slice(0, 1) }),
              },
            },
          ],
        })
      },
    })

    Bun.env.LLM_API_KEY = 'test-key'
    Bun.env.LLM_BASE_URL = `http://localhost:${mock.port}/v1`
    Bun.env.LLM_MODEL = 'mock-model'

    try {
      const first = await research('Tell me about volcanoes')
      expect(first.response.status).toBe(200)
      expect(first.data.meta.provider).toBe('mock-model')
      expect(first.data.meta.decomposedBy).toBe('llm')
      expect(first.data.sections.map((section: { prompt: string }) => section.prompt)).toEqual([
        'How do volcanoes form?',
        'What are volcano eruption types?',
      ])
      expect(first.data.sections.every((section: { omitted: boolean }) => !section.omitted)).toBe(true)
      expect(first.data.meta.sentences).toBe(2)

      mode = 'prose'
      const second = await research('Tell me about volcanoes')
      expect(second.response.status).toBe(200)
      expect(second.data.meta.parseFailures).toBeGreaterThan(0)
      expect(second.data.meta.sentences).toBe(0)
      expect(second.data.sections.every((section: { omitted: boolean }) => section.omitted)).toBe(true)
    } finally {
      mock.stop(true)
      delete Bun.env.LLM_API_KEY
      delete Bun.env.LLM_BASE_URL
      delete Bun.env.LLM_MODEL
    }
  })
})

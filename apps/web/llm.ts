import type { Complete } from '../../packages/core/types'

export type Provider = {
  complete: Complete | null
  name: string
}

export function createProvider(): Provider {
  const apiKey = Bun.env.LLM_API_KEY ?? Bun.env.OPENAI_API_KEY
  if (!apiKey) return { complete: null, name: 'deterministic' }

  const baseUrl = (Bun.env.LLM_BASE_URL ?? 'https://api.openai.com/v1').replace(
    /\/+$/,
    '',
  )
  const model = Bun.env.LLM_MODEL ?? 'gpt-4o-mini'

  const complete: Complete = async (system, user, signal) => {
    const timeout = AbortSignal.timeout(45_000)
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout

    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      }),
      signal: requestSignal,
    })

    if (!response.ok) {
      const detail = (await response.text()).slice(0, 240)
      throw new Error(`LLM request failed with ${response.status}: ${detail}`)
    }

    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>
    }
    const content = data.choices?.[0]?.message?.content
    if (typeof content !== 'string') throw new Error('LLM returned no content')
    return content
  }

  return { complete, name: model }
}

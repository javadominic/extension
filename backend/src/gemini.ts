export interface NoteAndTagsResult {
  note: string
  tags: string[]
}

export interface BookmarkSlim {
  id: string
  title: string
  note: string
  tags: string[]
}

function getApiKey(): string {
  const key = (process.env.GEMINI_API_KEY || '').trim()
  if (!key) {
    throw new Error('Server is missing GEMINI_API_KEY configuration.')
  }
  return key
}

function buildGenerateEndpoints(model: string, apiKey: string): string[] {
  const customBase = (process.env.GEMINI_API_BASE_URL || '').trim().replace(/\/$/, '')
  if (customBase) {
    return [`${customBase}/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`]
  }

  const aiStudio = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`
  const vertexExpress = `https://aiplatform.googleapis.com/v1/publishers/google/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`

  // Keys starting with AQ. are typically Vertex AI Express / Google Cloud keys
  return apiKey.startsWith('AQ.') ? [vertexExpress, aiStudio] : [aiStudio, vertexExpress]
}

function buildEmbedEndpoints(model: string, apiKey: string): string[] {
  const customBase = (process.env.GEMINI_API_BASE_URL || '').trim().replace(/\/$/, '')
  if (customBase) {
    return [`${customBase}/models/${model}:embedContent?key=${encodeURIComponent(apiKey)}`]
  }

  const aiStudio = `https://generativelanguage.googleapis.com/v1beta/models/${model}:embedContent?key=${encodeURIComponent(apiKey)}`
  const vertexExpress = `https://aiplatform.googleapis.com/v1/publishers/google/models/${model}:embedContent?key=${encodeURIComponent(apiKey)}`

  return apiKey.startsWith('AQ.') ? [vertexExpress, aiStudio] : [aiStudio, vertexExpress]
}

async function callGemini(prompt: string, isJson = false, preferredModel?: string): Promise<{ text: string; model: string }> {
  const apiKey = getApiKey()
  const models = Array.from(
    new Set([
      preferredModel || process.env.GEMINI_MODEL || 'gemini-2.5-flash',
      'gemini-2.5-flash',
      'gemini-2.0-flash',
    ])
  )

  const baseConfig: Record<string, unknown> = {
    temperature: 0.4,
    maxOutputTokens: 512,
    thinkingConfig: { thinkingBudget: 0 },
  }
  if (isJson) {
    baseConfig.responseMimeType = 'application/json'
  }

  let lastStatus = 500
  let lastBody = ''

  for (const model of models) {
    for (const url of buildGenerateEndpoints(model, apiKey)) {
      let response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: baseConfig,
        }),
      })

      // Retry once without thinkingConfig if a model/endpoint rejects that field
      if (response.status === 400) {
        const fallbackConfig: Record<string, unknown> = {
          temperature: 0.4,
          maxOutputTokens: 512,
        }
        if (isJson) fallbackConfig.responseMimeType = 'application/json'
        response = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: fallbackConfig,
          }),
        })
      }

      if (response.status === 429) {
        const retryAfter = response.headers.get('Retry-After') ?? '60'
        throw new Error(`RATE_LIMIT:${retryAfter}`)
      }

      if (response.ok) {
        const data = (await response.json()) as any
        if (data?.promptFeedback?.blockReason) {
          throw new Error(`Gemini blocked prompt (${data.promptFeedback.blockReason}).`)
        }
        const candidate = data?.candidates?.[0]
        if (candidate && !candidate.content) {
          const reason = candidate.finishReason ?? 'SAFETY'
          throw new Error(`Gemini blocked response (${reason}).`)
        }
        const text = candidate?.content?.parts?.[0]?.text?.trim() ?? ''
        if (!text) {
          throw new Error('Gemini API returned empty response structure.')
        }
        return { text, model }
      }

      lastStatus = response.status
      lastBody = await response.text().catch(() => '')

      // Try next endpoint/model on 401/403/404; fail fast on unexpected 5xx only after fallbacks
      if (![401, 403, 404].includes(response.status)) {
        break
      }
    }
  }

  throw new Error(`Gemini API error (${lastStatus}): ${lastBody.slice(0, 200)}`)
}

export async function suggestNoteAndTags(
  url: string,
  title: string,
  pageText?: string,
  preferredModel?: string
): Promise<NoteAndTagsResult> {
  let prompt = `You are a helpful bookmark assistant. Given the page below, return a JSON object with two fields:
1. "note": ONE short sentence (max 15 words) explaining why someone would save this page. ALWAYS produce a sentence.
2. "tags": an array of 2-4 short lowercase tags (e.g. ["react","tutorial","frontend"]).

Title: "${title}"
URL: ${url}`

  if (pageText && pageText.trim().length > 30) {
    prompt += `\nPage snippet:\n${pageText.substring(0, 3000)}`
  }
  prompt += `\n\nRespond with ONLY valid JSON like {"note":"...","tags":["...","..."]}. No markdown, no explanation.`

  const { text: raw } = await callGemini(prompt, true, preferredModel)

  const jsonMatch = raw.match(/\{[\s\S]*\}/)
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]) as { note?: string; tags?: string[] }
      const note = (parsed.note ?? '').trim()
      const tags = Array.isArray(parsed.tags) ? parsed.tags.map(String) : []
      if (note) return { note, tags }
    } catch {
      // fall through
    }
  }

  let noteFallback = raw.trim()
  const partialMatch = noteFallback.match(/"note"\s*:\s*"([^"]+)/)
  if (partialMatch) {
    noteFallback = partialMatch[1]
  } else {
    noteFallback = noteFallback.replace(/^[^{]*{\s*"note"\s*:\s*"/, '').replace(/"\s*}.*$/, '')
  }
  return { note: noteFallback.trim() || title, tags: [] }
}

export async function semanticSearch(
  query: string,
  bookmarks: BookmarkSlim[],
  preferredModel?: string
): Promise<string[]> {
  if (!bookmarks.length || !query.trim()) return []
  const prompt = `Given this search query: '${query}', return the IDs of the most relevant bookmarks from this list (JSON): ${JSON.stringify(bookmarks)}\nReply with only a JSON array of matching IDs, ordered by relevance. Max 10 results.`
  const { text: raw } = await callGemini(prompt, true, preferredModel)
  const match = raw.match(/\[.*?\]/s)
  return match ? (JSON.parse(match[0]) as string[]) : []
}

export async function getQueryEmbedding(query: string): Promise<number[] | null> {
  const apiKey = getApiKey()
  const embedModels = ['text-embedding-004', 'gemini-embedding-001']

  for (const model of embedModels) {
    for (const url of buildEmbedEndpoints(model, apiKey)) {
      try {
        const response = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: `models/${model}`,
            content: { parts: [{ text: query }] },
            taskType: 'RETRIEVAL_QUERY',
          }),
        })
        if (response.ok) {
          const data = (await response.json()) as any
          const values = data?.embedding?.values
          if (Array.isArray(values)) return values as number[]
        }
      } catch {
        // continue to next endpoint/model
      }
    }
  }
  return null
}

export async function validateBackendGemini(): Promise<{ model: string }> {
  const { model } = await callGemini('Reply with OK', false)
  return { model }
}

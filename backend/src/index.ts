import 'dotenv/config'
import express from 'express'
import cors from 'cors'
import { verifyFirebaseAuth, type AuthedRequest } from './auth.js'
import { rateLimit } from './rateLimit.js'
import {
  suggestNoteAndTags,
  semanticSearch,
  getQueryEmbedding,
  validateBackendGemini,
  type BookmarkSlim,
} from './gemini.js'

const app = express()

const allowedOrigins = (process.env.ALLOWED_ORIGINS || '*')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean)

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes('*') || allowedOrigins.includes(origin)) {
        callback(null, true)
        return
      }
      if (origin.startsWith('chrome-extension://') && allowedOrigins.includes('chrome-extension://*')) {
        callback(null, true)
        return
      }
      callback(new Error('Not allowed by CORS'))
    },
  })
)

app.use(express.json({ limit: '1mb' }))

app.get('/health', (_req, res) => {
  res.json({
    ok: true,
    firebaseProjectId: process.env.FIREBASE_PROJECT_ID || null,
    geminiConfigured: Boolean((process.env.GEMINI_API_KEY || '').trim()),
  })
})

app.post('/api/validate', verifyFirebaseAuth, rateLimit(20, 60_000), async (_req, res) => {
  try {
    const result = await validateBackendGemini()
    res.json({ success: true, data: result })
  } catch (err: any) {
    const msg = String(err?.message || err)
    const status = msg.startsWith('RATE_LIMIT:') ? 429 : 502
    res.status(status).json({ success: false, error: msg })
  }
})

app.post('/api/suggest-note-tags', verifyFirebaseAuth, rateLimit(60, 60_000), async (req: AuthedRequest, res) => {
  try {
    const { url, title, pageText, model } = req.body as {
      url?: string
      title?: string
      pageText?: string
      model?: string
    }
    if (!url || !title) {
      res.status(400).json({ success: false, error: 'Missing required fields: url and title.' })
      return
    }
    const result = await suggestNoteAndTags(url, title, pageText, model)
    res.json({ success: true, data: result })
  } catch (err: any) {
    const msg = String(err?.message || err)
    const status = msg.startsWith('RATE_LIMIT:') ? 429 : 502
    res.status(status).json({ success: false, error: msg })
  }
})

app.post('/api/embed-query', verifyFirebaseAuth, rateLimit(120, 60_000), async (req, res) => {
  try {
    const { query } = req.body as { query?: string }
    if (!query || !query.trim()) {
      res.status(400).json({ success: false, error: 'Missing required field: query.' })
      return
    }
    const embedding = await getQueryEmbedding(query)
    res.json({ success: true, data: { embedding } })
  } catch (err: any) {
    res.status(502).json({ success: false, error: String(err?.message || err) })
  }
})

app.post('/api/semantic-search', verifyFirebaseAuth, rateLimit(30, 60_000), async (req, res) => {
  try {
    const { query, bookmarks, model } = req.body as {
      query?: string
      bookmarks?: BookmarkSlim[]
      model?: string
    }
    if (!query || !Array.isArray(bookmarks)) {
      res.status(400).json({ success: false, error: 'Missing required fields: query and bookmarks.' })
      return
    }
    const ids = await semanticSearch(query, bookmarks, model)
    res.json({ success: true, data: { ids } })
  } catch (err: any) {
    const msg = String(err?.message || err)
    const status = msg.startsWith('RATE_LIMIT:') ? 429 : 502
    res.status(status).json({ success: false, error: msg })
  }
})

const port = Number(process.env.PORT || 8080)
app.listen(port, '0.0.0.0', () => {
  console.log(`Contextos backend listening on http://0.0.0.0:${port}`)
})

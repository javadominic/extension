import type { Request, Response, NextFunction } from 'express'
import type { AuthedRequest } from './auth.js'

interface Bucket {
  count: number
  resetAt: number
}

const buckets = new Map<string, Bucket>()

/** Simple in-memory sliding-window rate limiter keyed by Firebase UID or IP. */
export function rateLimit(maxRequests = 60, windowMs = 60_000) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const authed = req as AuthedRequest
    const key = authed.uid ? `uid:${authed.uid}` : `ip:${req.ip || 'unknown'}`
    const now = Date.now()

    const entry = buckets.get(key)
    if (!entry || now >= entry.resetAt) {
      buckets.set(key, { count: 1, resetAt: now + windowMs })
      next()
      return
    }

    if (entry.count >= maxRequests) {
      const retryAfter = Math.max(1, Math.ceil((entry.resetAt - now) / 1000))
      res.setHeader('Retry-After', String(retryAfter))
      res.status(429).json({ error: `RATE_LIMIT:${retryAfter}` })
      return
    }

    entry.count += 1
    next()
  }
}

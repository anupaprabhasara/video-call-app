// Fixed-window, in-memory limiter for the login and join endpoints.
// Only failed attempts count, so it stops password/token guessing without
// ever blocking people who log in successfully.
import type { RequestHandler } from 'express'
import type { ApiError } from './protocol.ts'

export function rateLimit({
  windowMs,
  maxFailures,
}: {
  windowMs: number
  maxFailures: number
}): RequestHandler {
  const failures = new Map<string, { count: number; resetAt: number }>()

  return (req, res, next) => {
    const now = Date.now()
    if (failures.size > 10_000) {
      for (const [key, entry] of failures) if (entry.resetAt <= now) failures.delete(key)
    }

    const key = req.ip ?? 'unknown'
    const entry = failures.get(key)
    if (entry && entry.resetAt > now && entry.count >= maxFailures) {
      res.setHeader('Retry-After', Math.ceil((entry.resetAt - now) / 1000))
      res.status(429).json({ error: 'too_many_attempts' } satisfies ApiError)
      return
    }

    res.on('finish', () => {
      if (res.statusCode < 400) return
      const current = failures.get(key)
      if (current && current.resetAt > Date.now()) current.count++
      else failures.set(key, { count: 1, resetAt: Date.now() + windowMs })
    })
    next()
  }
}

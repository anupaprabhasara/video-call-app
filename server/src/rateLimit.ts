// Fixed-window, in-memory limiter for the login and join endpoints.
// Only failed attempts count (the caller picks which statuses), so it stops
// password/token guessing without ever blocking people who log in successfully. Besides the per-IP limit there
// is a site-wide cap, so guessing from many IPs at once is stopped as well.
import type { RequestHandler } from 'express'
import type { ApiError } from './protocol.ts'

interface Window {
  count: number
  resetAt: number
}

export function rateLimit({
  windowMs,
  maxFailures,
  maxGlobalFailures,
  counts = (status) => status >= 400,
  log = () => {},
}: {
  windowMs: number
  /** Failed attempts allowed per IP address per window. */
  maxFailures: number
  /** Failed attempts allowed from everyone together per window. */
  maxGlobalFailures: number
  /** Which response statuses count as a failed attempt. */
  counts?: (status: number) => boolean
  log?: (message: string) => void
}): RequestHandler {
  const failures = new Map<string, Window>()
  const global: Window = { count: 0, resetAt: 0 }

  function blocked(res: Parameters<RequestHandler>[1], until: number, now: number) {
    res.setHeader('Retry-After', Math.ceil((until - now) / 1000))
    res.status(429).json({ error: 'too_many_attempts' } satisfies ApiError)
  }

  return (req, res, next) => {
    const now = Date.now()
    if (failures.size > 10_000) {
      for (const [key, entry] of failures) if (entry.resetAt <= now) failures.delete(key)
    }

    if (global.resetAt > now && global.count >= maxGlobalFailures) return blocked(res, global.resetAt, now)
    const key = req.ip ?? 'unknown'
    const entry = failures.get(key)
    if (entry && entry.resetAt > now && entry.count >= maxFailures) return blocked(res, entry.resetAt, now)

    res.on('finish', () => {
      if (!counts(res.statusCode)) return
      const at = Date.now()
      const current = failures.get(key)
      if (current && current.resetAt > at) current.count++
      else failures.set(key, { count: 1, resetAt: at + windowMs })

      if (global.resetAt <= at) Object.assign(global, { count: 0, resetAt: at + windowMs })
      if (++global.count === maxGlobalFailures) {
        log(`Too many failed attempts from all addresses: login paused for ${windowMs / 60_000} minutes.`)
      }
    })
    next()
  }
}

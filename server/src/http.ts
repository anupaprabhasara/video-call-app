// HTTP API (login, invites, join, leave) and, in production, the built frontend.
import { existsSync } from 'node:fs'
import path from 'node:path'
import express, { type NextFunction, type Request, type Response } from 'express'
import type { Config } from './config.ts'
import type {
  ApiError,
  ApiErrorCode,
  AuthResponse,
  InviteCheckResponse,
  InviteResponse,
  SessionResponse,
} from './protocol.ts'
import { rateLimit } from './rateLimit.ts'
import type { Room } from './room.ts'

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "media-src 'self' blob: mediastream:",
  "connect-src 'self'", // includes ws(s):// to this host
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ')

export function createHttpApp(room: Room, config: Config): express.Express {
  const app = express()
  app.set('trust proxy', config.trustProxy)
  app.disable('x-powered-by')
  app.use(securityHeaders)

  const api = express.Router()
  api.use(cors(config.allowedOrigins))
  api.use(express.json({ limit: '10kb' }))
  api.use((_req, res, next) => {
    // Sessions and invite tokens must never be stored by browsers or proxies.
    res.setHeader('Cache-Control', 'no-store')
    next()
  })
  const authAttempts = rateLimit({ windowMs: 15 * 60_000, maxFailures: 10 })

  api.get('/health', (_req, res) => {
    res.json({ ok: true })
  })

  api.get('/session', (req, res) => {
    res.json({
      role: room.roleOf(sessionOf(req)),
      hostSlotFree: room.hostSlotFree,
    } satisfies SessionResponse)
  })

  api.post('/login', authAttempts, (req, res) => {
    const password: unknown = req.body?.password
    if (typeof password !== 'string') return fail(res, 400, 'bad_request')

    const result = room.loginHost(password)
    if (!result.ok) return fail(res, result.error === 'capacity_full' ? 409 : 401, result.error)
    res.json({ role: 'host', token: result.sessionId } satisfies AuthResponse)
  })

  api.post('/invite', (req, res) => {
    const result = room.createInvite(sessionOf(req))
    if (!result.ok) return fail(res, result.error === 'not_host' ? 403 : 409, result.error)
    res.json({ token: result.token, expiresAt: result.expiresAt } satisfies InviteResponse)
  })

  api.get('/invite/:token', (req, res) => {
    const valid = room.isInviteValid(req.params.token)
    res.json({
      valid,
      // A guest already in the call means the link was used (single-use).
      ...(valid ? {} : { reason: room.guestSlotFree ? 'invalid_invite' : 'capacity_full' }),
    } satisfies InviteCheckResponse)
  })

  api.post('/join', authAttempts, (req, res) => {
    // Already in the call (e.g. the host opened their own link): nothing to do.
    const sessionId = sessionOf(req)
    const existing = room.roleOf(sessionId)
    if (existing && sessionId) {
      return res.json({ role: existing, token: sessionId } satisfies AuthResponse)
    }

    const token: unknown = req.body?.token
    if (typeof token !== 'string') return fail(res, 400, 'bad_request')

    const result = room.joinWithInvite(token)
    if (!result.ok) return fail(res, result.error === 'capacity_full' ? 409 : 410, result.error)
    res.json({ role: 'guest', token: result.sessionId } satisfies AuthResponse)
  })

  api.post('/leave', (req, res) => {
    if (!room.leave(sessionOf(req))) return fail(res, 404, 'not_in_call')
    res.status(204).end()
  })

  api.use((_req, res) => {
    fail(res, 404, 'not_found')
  })

  app.use('/api', api)

  // In production the backend also serves the built frontend (single origin).
  if (config.isProduction && existsSync(config.clientDistDir)) {
    const dist = config.clientDistDir
    // Hashed file names never change, so they can be cached forever. A missing
    // asset is a real 404, not the app's HTML.
    app.use(
      '/assets',
      express.static(path.join(dist, 'assets'), {
        immutable: true,
        maxAge: '1y',
        fallthrough: false,
      }),
    )
    app.use(express.static(dist, { index: false }))
    // Client-side routes (/call, /join/:token, ...) all load index.html, which
    // is revalidated on every visit so a new deployment is picked up at once.
    app.get('/{*path}', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache')
      res.sendFile(path.join(dist, 'index.html'))
    })
  }

  app.use(errorHandler)
  return app
}

/**
 * Last-resort handler: malformed JSON, oversized bodies, missing static files.
 * Never sends stack traces; API callers always get the usual JSON error shape.
 */
function errorHandler(error: unknown, req: Request, res: Response, next: NextFunction): void {
  if (res.headersSent) return next(error)
  const status = (error as { status?: number }).status
  const clientError = typeof status === 'number' && status >= 400 && status < 500
  if (!clientError) console.error(error)

  const code = clientError ? status : 500
  if (req.path.startsWith('/api/')) {
    fail(res, code, code === 404 ? 'not_found' : 'bad_request')
  } else {
    res
      .status(code)
      .type('text')
      .send(code === 404 ? 'Not found' : 'Error')
  }
}

/** The session token from `Authorization: Bearer <token>`. */
function sessionOf(req: Request): string | undefined {
  const match = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')
  return match?.[1]
}

/**
 * Lets the listed frontends (e.g. on Vercel) call the API from another domain.
 * No cookies are involved, so credentials mode is not needed.
 */
function cors(allowedOrigins: string[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const origin = req.headers.origin
    if (origin && allowedOrigins.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin)
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type')
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST')
      res.setHeader('Access-Control-Max-Age', '600')
    }
    res.append('Vary', 'Origin')
    if (req.method === 'OPTIONS') {
      res.status(204).end() // preflight
      return
    }
    next()
  }
}

function fail(res: Response, status: number, error: ApiErrorCode) {
  return res.status(status).json({ error } satisfies ApiError)
}

function securityHeaders(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY)
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  // Invite tokens are in URLs: never leak them to other sites through the Referer header.
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=()')
  next()
}

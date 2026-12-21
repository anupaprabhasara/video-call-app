// HTTP API: login (start a call), invites, join, leave. The frontend is deployed separately.
import express, { type NextFunction, type Request, type Response } from 'express'
import type { Config } from './config.ts'
import {
  type ApiError,
  type ApiErrorCode,
  type AuthResponse,
  type InviteCheckResponse,
  type InviteResponse,
  PROTOCOL_HEADER,
  PROTOCOL_VERSION,
  type SessionResponse,
} from './protocol.ts'
import { rateLimit } from './rateLimit.ts'
import type { RoomRegistry } from './registry.ts'

/** HTTP status for each error code. */
const STATUS: Record<ApiErrorCode, number> = {
  invalid_password: 401,
  rooms_full: 409,
  room_full: 409,
  invalid_name: 400,
  invalid_invite: 410,
  host_reconnecting: 409,
  not_host: 403,
  not_in_call: 404,
  session_expired: 401,
  already_in_call: 409,
  upgrade_required: 426,
  too_many_attempts: 429,
  bad_request: 400,
  not_found: 404,
  capacity_full: 409,
}

export function createHttpApp(
  registry: RoomRegistry,
  config: Config,
  log: (message: string) => void,
): express.Express {
  const app = express()
  app.set('trust proxy', config.trustProxy)
  app.disable('x-powered-by')
  app.use(securityHeaders)

  const api = express.Router()
  api.use(cors(config.allowedOrigins, log))
  api.use(express.json({ limit: '10kb' }))
  api.use((_req, res, next) => {
    // Sessions and invite tokens must never be stored by browsers or proxies.
    res.setHeader('Cache-Control', 'no-store')
    next()
  })
  // Only guessing counts: a wrong password (401) or a wrong invite (410). Full
  // calls, invalid names and successes never do, so busy calls cannot lock people out.
  const authAttempts = rateLimit({
    windowMs: 15 * 60_000,
    maxFailures: 10,
    maxGlobalFailures: 200,
    counts: (status) => status === 401 || status === 410,
    log,
  })

  api.get('/health', (_req, res) => {
    res.json({ ok: true })
  })

  // Keep-alive for cron services (cron-job.org, UptimeRobot, ...): Render's free
  // plan sleeps after 15 minutes without requests. Cheap, no auth, no logging.
  // uptimeSeconds resetting to a small number means the server restarted.
  api.get('/ping', (_req, res) => {
    res.json({
      ok: true,
      uptimeSeconds: Math.round(process.uptime()),
      time: new Date().toISOString(),
    })
  })

  // Answers version 1 apps too (they read only role and hostSlotFree), so they
  // can show their start screen; their login then fails with upgrade_required.
  api.get('/session', (req, res) => {
    res.json(registry.session(sessionOf(req)) satisfies SessionResponse)
  })

  api.post('/login', requireCurrentVersion, authAttempts, (req, res) => {
    const body = req.body ?? {}
    const result = registry.login(
      {
        password: body.password,
        displayName: body.displayName,
        requestId: body.requestId,
        media: body.media,
      },
      sessionOf(req),
    )
    if (!result.ok) return fail(res, result.error)
    res.json(result.value satisfies AuthResponse)
  })

  api.post('/invite', requireCurrentVersion, (req, res) => {
    const result = registry.invite(sessionOf(req), req.body?.replace === true)
    if (!result.ok) return fail(res, result.error)
    res.json(result.value satisfies InviteResponse)
  })

  api.get('/invite/:token', (req, res) => {
    if (!isCurrentVersion(req)) {
      return res.json({ valid: false, reason: 'upgrade_required' } satisfies InviteCheckResponse)
    }
    res.json(registry.checkInvite(req.params.token, sessionOf(req)) satisfies InviteCheckResponse)
  })

  api.post('/join', requireCurrentVersion, authAttempts, (req, res) => {
    const body = req.body ?? {}
    const result = registry.join(
      { token: body.token, displayName: body.displayName, requestId: body.requestId, media: body.media },
      sessionOf(req),
    )
    if (!result.ok) return fail(res, result.error)
    res.json(result.value satisfies AuthResponse)
  })

  // Guests leave their seat; for the host this ends the call for everyone.
  api.post('/leave', (req, res) => {
    if (!registry.leave(sessionOf(req))) return fail(res, 'not_in_call')
    res.status(204).end()
  })

  app.use('/api', api)
  app.use((_req, res) => {
    fail(res, 'not_found')
  })
  app.use(errorHandler)
  return app
}

function isCurrentVersion(req: Request): boolean {
  return req.get(PROTOCOL_HEADER) === String(PROTOCOL_VERSION)
}

/** Old (or newer) apps are refused before anything is reserved, with a clear code. */
function requireCurrentVersion(req: Request, res: Response, next: NextFunction): void {
  if (isCurrentVersion(req)) return next()
  fail(res, 'upgrade_required')
}

/**
 * Last-resort handler (malformed JSON, oversized bodies, bugs). Never sends a
 * stack trace: callers always get the usual JSON error shape.
 */
function errorHandler(error: unknown, _req: Request, res: Response, next: NextFunction): void {
  if (res.headersSent) return next(error)
  const status = (error as { status?: number }).status
  if (typeof status === 'number' && status >= 400 && status < 500) {
    res.status(status).json({ error: 'bad_request' } satisfies ApiError)
    return
  }
  console.error(error)
  res.status(500).json({ error: 'bad_request' } satisfies ApiError)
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
function cors(allowedOrigins: string[], log: (message: string) => void) {
  const reported = new Set<string>()
  return (req: Request, res: Response, next: NextFunction): void => {
    const origin = req.headers.origin
    if (origin && allowedOrigins.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin)
      res.setHeader('Access-Control-Allow-Headers', `Authorization, Content-Type, ${PROTOCOL_HEADER}`)
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST')
      res.setHeader('Access-Control-Max-Age', '600')
    } else if (origin && !reported.has(origin) && reported.size < 50) {
      // The browser will block this frontend. Say so once, with the fix.
      reported.add(origin)
      log(`CORS: blocked requests from ${origin}. Add it to CORS_ORIGINS if it is your frontend.`)
    }
    res.append('Vary', 'Origin')
    if (req.method === 'OPTIONS') {
      res.status(204).end() // preflight
      return
    }
    next()
  }
}

function fail(res: Response, error: ApiErrorCode) {
  return res.status(STATUS[error]).json({ error } satisfies ApiError)
}

/** JSON-only API: nothing here may be rendered as a page or framed. */
function securityHeaders(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'")
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'no-referrer')
  next()
}

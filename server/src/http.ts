// HTTP API: login, invites, join, leave. The frontend is deployed separately.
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

export function createHttpApp(
  room: Room,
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
  const authAttempts = rateLimit({
    windowMs: 15 * 60_000,
    maxFailures: 10,
    maxGlobalFailures: 200,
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

  app.use('/api', api)
  app.use((_req, res) => {
    fail(res, 404, 'not_found')
  })
  app.use(errorHandler)
  return app
}

/**
 * Last-resort handler (malformed JSON, oversized bodies, bugs). Never sends a
 * stack trace: callers always get the usual JSON error shape.
 */
function errorHandler(error: unknown, _req: Request, res: Response, next: NextFunction): void {
  if (res.headersSent) return next(error)
  const status = (error as { status?: number }).status
  if (typeof status === 'number' && status >= 400 && status < 500) {
    fail(res, status, 'bad_request')
    return
  }
  console.error(error)
  fail(res, 500, 'bad_request')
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
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type')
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

function fail(res: Response, status: number, error: ApiErrorCode) {
  return res.status(status).json({ error } satisfies ApiError)
}

/** JSON-only API: nothing here may be rendered as a page or framed. */
function securityHeaders(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'")
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'no-referrer')
  next()
}

import { createApp } from './app.ts'
import { type Config, loadConfig } from './config.ts'

const log = (message: string) => console.log(`[${new Date().toLocaleTimeString()}] ${message}`)

function fatal(message: string): never {
  console.error(`Cannot start: ${message}`)
  process.exit(1)
}

let config: Config
try {
  config = loadConfig()
} catch (error) {
  fatal((error as Error).message)
}
if (!config.hostPassword || config.hostPassword === 'change-me') {
  fatal('set HOST_PASSWORD (in .env locally, copied from .env.example; in the Render dashboard when deployed).')
}

if (config.hostPassword.length < 12) {
  log('Warning: HOST_PASSWORD is short. Use at least 12 characters (a few random words work well).')
}

const app = createApp(config, log)

app.server.listen(config.port, () => {
  log(`Server listening on http://localhost:${config.port}`)
  log(`Limits: ${config.maxRooms} calls at a time, ${config.maxParticipants} people per call (host included).`)
  log(
    config.allowedOrigins.length
      ? `Frontends allowed (CORS_ORIGINS): ${config.allowedOrigins.join(', ')}`
      : 'CORS_ORIGINS is empty: only the local Vite dev server can use this backend.',
  )
  if (config.iceServers.length === 0) {
    log('No STUN/TURN configured: calls will connect on localhost and the same network only.')
  }
})

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void app.close().then(() => process.exit(0))
  })
}

// Stops the dev servers (backend :3000, frontend :5173), e.g. after a closed
// terminal left them running. Only Node processes on these ports are stopped.
// Usage: npm run stop        (macOS / Linux; needs `lsof`)
import { execFileSync } from 'node:child_process'

const PORTS = [3000, 5173]

function run(cmd, args) {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8' }).trim()
  } catch {
    return '' // lsof/ps exit non-zero when nothing matches
  }
}

let stopped = 0
for (const port of PORTS) {
  const pids = run('lsof', ['-ti', `tcp:${port}`, '-sTCP:LISTEN'])
    .split('\n')
    .filter(Boolean)
  for (const pid of pids) {
    const command = run('ps', ['-p', pid, '-o', 'comm='])
    if (!/node/.test(command)) {
      console.log(`Port ${port}: skipping PID ${pid} (${command || 'unknown'}), not a Node process`)
      continue
    }
    process.kill(Number(pid), 'SIGTERM')
    console.log(`Port ${port}: stopped PID ${pid}`)
    stopped++
  }
}

console.log(stopped ? `Stopped ${stopped} process(es).` : 'Nothing running.')

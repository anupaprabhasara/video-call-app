# Video Call App

Two-person, peer-to-peer video calling with WebRTC. Self-hosted, no third-party services.

- One host logs in with a password; anyone else sees "Capacity full".
- The host creates a single-use invite link for one guest.
- Media flows directly between the two browsers; the server only does login, invites and signaling.

## Stack

| Part                 | Tech                                                                           |
| -------------------- | ------------------------------------------------------------------------------ |
| Frontend (`client/`) | React 19, Vite 8, TypeScript, React Router                                     |
| Backend (`server/`)  | Node.js 24+, Express 5, `ws`, TypeScript (run directly by Node, no build step) |
| Video                | Browser WebRTC APIs                                                            |

## Getting started

Requires Node.js 24+ (see `.nvmrc`).

```sh
npm install                          # also installs the git hooks
cp server/.env.example server/.env   # then set HOST_PASSWORD
npm run dev                          # start backend + frontend
```

Open http://localhost:5173. The backend runs on http://localhost:3000; Vite proxies `/api/*` and
`/ws` to it in development, so the browser sees a single origin.

Press **Ctrl+C** to stop both. If either server crashes, the other stops too.
If a closed terminal left them running, use `npm run stop`.

> In development the backend restarts when you edit server code, which ends any call in progress
> (call state is kept in memory).

## How it works

```
Host browser ──login / invite / signaling──► server ◄──join / signaling── Guest browser
      ▲                                                                        ▲
      └═════════════════ audio + video, peer-to-peer (WebRTC) ═════════════════┘
```

1. **Login** (`POST /api/login`): the first visitor with the right password becomes the host and
   gets an HttpOnly session cookie. While a host exists, everyone else sees **Capacity full**.
2. **Invite** (`POST /api/invite`): host only. Creates a random link, valid for 15 minutes and
   **one use**. Creating a new link cancels the previous one.
3. **Join** (`POST /api/join`): the invite is consumed and the visitor becomes the guest. Anyone
   else opening the link sees **Capacity full**.
4. **Signaling** (`/ws`): both browsers connect with their cookie. When both are present the
   server sends `peer-ready`; the host sends a WebRTC offer, the guest answers, and ICE candidates
   are exchanged. Then media flows directly between the browsers.
5. **Leaving**: if a connection drops (refresh, network), the slot is held for 30 seconds so the
   person can come back. After that, or on **Leave**, the slot is freed. When the host leaves, the
   call ends for the guest too and the site is free for a new host.

All rules are enforced on the server in [`server/src/room.ts`](server/src/room.ts).

## Configuration (`server/.env`)

| Variable                                                     | Default | Purpose                                                           |
| ------------------------------------------------------------ | ------- | ----------------------------------------------------------------- |
| `HOST_PASSWORD`                                              | —       | Required. The server refuses to start with `change-me`.           |
| `PORT`                                                       | `3000`  | Backend port                                                      |
| `INVITE_TTL_MINUTES`                                         | `15`    | How long an invite link works                                     |
| `GRACE_SECONDS`                                              | `30`    | How long a slot is held after a connection drops                  |
| `JOIN_TIMEOUT_SECONDS`                                       | `120`   | How long someone has to open the call after logging in or joining |
| `STUN_URLS`, `TURN_URLS`, `TURN_USERNAME`, `TURN_CREDENTIAL` | —       | Self-hosted coturn, needed for calls across the internet          |
| `TRUST_PROXY`                                                | `false` | Set `true` behind a reverse proxy (Caddy) for correct IPs/HTTPS   |

Invalid values (e.g. `GRACE_SECONDS=abc`) stop the server at startup with a clear message.
Failed login and join attempts are limited to 10 per 15 minutes per IP.

## Testing locally

**Automated**

```sh
npm test                # unit + integration tests (server rules, HTTP API, WebSockets, UI pages)
npm run test:e2e        # real Chrome x2 with fake cameras: full call flow, refresh, leave, timeouts
npm run test:e2e:prod   # the same, against the production build (checks the security headers too)
```

The e2e tests start their own servers on ports 3100/5273, so they can run while `npm run dev` is up.
They also fail on any browser error or Content-Security-Policy violation.

**By hand, on one computer**

1. `npm run dev`, open http://localhost:5173 in Chrome and log in.
2. Click **Create invite link** and copy it.
3. Open the link in an **Incognito window or another browser** (a normal tab shares the host's
   cookie and would be treated as the host).

Useful while debugging: `chrome://webrtc-internals` (Firefox: `about:webrtc`) and the **WS** tab in
DevTools → Network.

**With a phone on the same Wi-Fi**

Browsers only allow the camera on `localhost` or HTTPS, so `http://<your-ip>:5173` will not get the
camera on a phone. Use an HTTPS dev certificate (e.g. `mkcert`) or deploy with Caddy.

## Production

```sh
npm start   # builds the frontend, then the backend serves it and the API on PORT
```

The server sends a strict Content-Security-Policy and other security headers, never caches API
responses, caches hashed assets for a year, and revalidates `index.html` on every visit.

Put it behind HTTPS (e.g. Caddy) and set `TRUST_PROXY=true`. For calls between different networks,
run coturn and set the STUN/TURN variables.

## Deploying to Render

[`render.yaml`](render.yaml) holds all the settings.

1. Push this repository to GitHub (or GitLab).
2. In Render: **New → Blueprint**, pick the repository, and enter a strong `HOST_PASSWORD`.
3. Open `https://<service-name>.onrender.com` and test with a phone **on mobile data** (Wi-Fi off),
   which is the real test across networks.

What the blueprint sets up: one Node web service (`npm ci && npm run build`, then
`npm run start -w server`), a health check on `/api/health`, `TRUST_PROXY=true`, and Google's public
STUN servers so browsers on different networks can find each other.

Things to know:

- **Keep it to one instance.** Call state lives in memory in a single process.
- **Free instances sleep** after 15 minutes without traffic; the next visit takes about a minute and
  anyone logged in is logged out. The Starter plan stays awake.
- **Deploys and restarts end a call in progress.**
- **No TURN server**: Render cannot host one (TURN needs UDP), so roughly 10–20% of calls on strict
  networks may fail to connect. For those, run coturn on a small VPS and set the `TURN_*` variables.

## Scripts (run from the root)

| Command                 | What it does                                                      |
| ----------------------- | ----------------------------------------------------------------- |
| `npm run dev`           | Starts backend and frontend together, with reload on change       |
| `npm run stop`          | Stops dev servers left running on ports 3000 / 5173 (macOS/Linux) |
| `npm run check`         | Everything CI would run: format check, lint, typecheck, tests     |
| `npm test`              | Runs unit and integration tests once (Vitest, client + server)    |
| `npm run test:watch`    | Runs tests in watch mode                                          |
| `npm run test:e2e`      | Runs end-to-end tests in real browsers (Playwright)               |
| `npm run test:e2e:prod` | Runs the end-to-end tests against the production build            |
| `npm run lint`          | Lints everything (oxlint)                                         |
| `npm run lint:fix`      | Lints and auto-fixes                                              |
| `npm run format`        | Formats all files (Prettier)                                      |
| `npm run format:check`  | Checks formatting without changing files                          |
| `npm run typecheck`     | Type-checks client, server, e2e tests and configs                 |
| `npm run build`         | Builds the frontend into `client/dist`                            |
| `npm start`             | Builds the frontend and runs the server in production mode        |

## Project structure

```
client/src/
  api.ts                 typed HTTP API client (with request timeouts)
  useLoad.ts             small hook for loading data on mount
  call/CallSession.ts    camera/mic, signaling socket, RTCPeerConnection
  call/useCallSession.ts React hook around CallSession
  components/            VideoTile, InvitePanel, Card, icons
  pages/                 Home (login / capacity full), Join, Call, Ended, NotFound
server/src/
  protocol.ts            types shared with the client (API + WebSocket messages)
  room.ts                the rules: slots, invites, grace periods, relay
  http.ts                HTTP API, security headers, static files in production
  signaling.ts           WebSocket signaling, message validation, heartbeat
  app.ts                 wires Room + HTTP + signaling together
  config.ts              environment settings (validated)
e2e/                     Playwright tests
```

## Tooling

| Tool                   | Purpose                                                              |
| ---------------------- | -------------------------------------------------------------------- |
| Prettier               | Code formatting (`.prettierrc.json`)                                 |
| oxlint                 | Linting, one config for both packages (`.oxlintrc.json`)             |
| Vitest                 | Tests: jsdom + Testing Library in `client`, Node in `server`         |
| Playwright             | End-to-end tests in real browsers (`e2e/`)                           |
| Husky + lint-staged    | Git hooks (`.husky/`)                                                |
| commitlint             | Enforces [Conventional Commits](https://www.conventionalcommits.org) |
| EditorConfig / VS Code | Shared editor settings and recommended extensions (`.vscode/`)       |

### Git hooks

| Hook         | Runs                                                 |
| ------------ | ---------------------------------------------------- |
| `pre-commit` | oxlint --fix + Prettier on staged files only         |
| `commit-msg` | commitlint, e.g. `feat: add invite link`, `fix: ...` |
| `pre-push`   | Typecheck + all unit/integration tests               |

Skip hooks in an emergency with `git commit --no-verify`.

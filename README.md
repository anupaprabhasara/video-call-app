# Video Call App

Two-person, peer-to-peer video calling with WebRTC.

- One host logs in with a password; anyone else sees "Capacity full".
- The host creates a single-use invite link for one guest.
- Media flows directly between the two browsers; the server only does login, invites and signaling.

The repo holds two independent projects. Each has its own `package.json` and `package-lock.json`,
and neither imports from the other, so each can be deployed on its own.

| Folder    | What                                                      | Deployed to |
| --------- | --------------------------------------------------------- | ----------- |
| `client/` | React 19 + Vite 8 frontend (static files)                 | Vercel      |
| `server/` | Node.js 24+ / Express 5 / `ws` API + WebSocket signaling  | Render      |

`server/src/protocol.ts` and `client/src/protocol.ts` are the same file (API and message types).
If you change one, copy it to the other.

## Run locally

Requires Node.js 24+. Use two terminals:

```sh
# Terminal 1: backend on http://localhost:3000
cd server
npm install
cp .env.example .env      # then set HOST_PASSWORD
npm run dev
```

```sh
# Terminal 2: frontend on http://localhost:5173
cd client
npm install
npm run dev
```

Open http://localhost:5173. In development Vite proxies `/api` and `/ws` to the backend, so no
`VITE_API_URL` or `CORS_ORIGINS` is needed.

## Deploy

Deploy the backend first: the frontend needs its URL at build time.

### 1. Backend on Render

Render → **New → Web Service** → pick this repository, then set:

| Setting           | Value                |
| ----------------- | -------------------- |
| Root Directory    | `server`             |
| Runtime           | Node                 |
| Build Command     | `npm ci --omit=dev`  |
| Start Command     | `npm start`          |
| Health Check Path | `/api/health`        |
| Instances         | 1 (state is in memory) |

Environment variables:

| Key             | Value                                                              |
| --------------- | ------------------------------------------------------------------ |
| `NODE_VERSION`  | `26` (any 24+ works; Node runs the TypeScript directly, no build)  |
| `HOST_PASSWORD` | a strong password                                                  |
| `CORS_ORIGINS`  | your Vercel URL, e.g. `https://video-call-app.vercel.app` (set after step 2) |
| `TRUST_PROXY`   | `true`                                                             |
| `STUN_URLS`     | `stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302`       |

Check that `https://<your-service>.onrender.com/api/health` returns `{"ok":true}`.

### 2. Frontend on Vercel

Vercel → **Add New → Project** → import this repository and set **Root Directory** to `client`.
`client/vercel.json` already sets the install/build commands, output folder, page routing and
security headers.

Add the environment variable `VITE_API_URL` = your Render URL, then deploy. The build stops with
an error if it is missing or has a path.

### 3. Connect them

Set `CORS_ORIGINS` on Render to your exact Vercel URL (comma-separate several). If you change
`VITE_API_URL` later, redeploy on Vercel: the value is baked into the build.

### Things to know

- Free Render instances sleep after 15 minutes idle; the first request can take up to a minute.
- A backend deploy or restart ends a call in progress.
- Without a TURN server, roughly 10–20% of calls on strict networks may fail to connect. Set the
  `TURN_*` variables (see `server/.env.example`) if you run one.

### Keep the Render server awake (optional)

The free plan sleeps after 15 minutes without requests. A free cron service can call the
keep-alive endpoint so it stays awake:

- **URL:** `https://video-call-app-mz7v.onrender.com/api/ping` (method `GET`)
- **Schedule:** every 10 minutes (`*/10 * * * *`)
- **Response:** `{"ok":true,"uptimeSeconds":1234,"time":"…"}`. If `uptimeSeconds` keeps resetting,
  the server is still being restarted.

For example, on [cron-job.org](https://cron-job.org): **Create cronjob** → paste the URL → every
10 minutes → save. UptimeRobot (HTTP monitor, 5-minute interval) works the same way.

Render's free plan includes 750 instance hours a month, enough for one service running all
month. A deploy still restarts the server and ends a call in progress.

## Troubleshooting

- **"Can't reach the server"** in the app: open the Render logs. A line like
  `CORS: blocked requests from https://….vercel.app` names the exact value to put in
  `CORS_ORIGINS`. The browser console (F12) also logs the failing URL.
- **Vercel build fails with `VITE_API_URL is not set`** (or "without a path"): set it to the
  Render URL only, e.g. `https://video-call-app-mz7v.onrender.com`, and redeploy.
- **Render startup log** lists the allowed frontends (`Frontends allowed (CORS_ORIGINS): …`)
  and warns when no STUN/TURN servers are configured.

## Configuration

Backend settings are documented in [`server/.env.example`](server/.env.example); the frontend
has one, in [`client/.env.example`](client/.env.example).

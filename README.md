# Video Call App

Two-person, peer-to-peer video calling with WebRTC.

- One host logs in with a password; anyone else sees "Capacity full".
- The host creates a single-use invite link for one guest.
- Media flows directly between the two browsers; the server only does login, invites and signaling.

The repo holds three independent projects. Each has its own `package.json` and `package-lock.json`,
and neither imports from the other, so each can be deployed on its own.

| Folder    | What                                                      | Deployed to |
| --------- | --------------------------------------------------------- | ----------- |
| `client/` | React 19 + Vite 8 frontend (static files)                 | Vercel      |
| `server/` | Node.js 24+ / Express 5 / `ws` API + WebSocket signaling  | Render      |
| `mobile/` | Expo SDK 58 (React Native) app for Android and iOS        | EAS Build   |

`server/src/protocol.ts`, `client/src/protocol.ts` and `mobile/src/protocol.ts` are the same file
(API and message types). If you change one, copy it to the others.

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
| `HOST_PASSWORD` | a strong password, 12+ characters (the server warns if shorter)    |
| `CORS_ORIGINS`  | your Vercel URL, e.g. `https://video-call-app.vercel.app` (set after step 2) |
| `TRUST_PROXY`   | `true` (real client IPs for the login limit; cannot be faked)      |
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

## Mobile app (Android and iOS)

`mobile/` is the same app for phones: the same screens and Liquid Glass look, the draggable
self-view, camera flip, mute and camera toggles. It talks to the same backend, and the invite
links it creates point to the web app (`https://call.anupa.lk/join/…`), so a guest can join from
a browser or from the app (paste the link on the start screen, or open it on Android).

Settings are in `mobile/src/config.ts`. Override them at build time with `EXPO_PUBLIC_API_URL`
and `EXPO_PUBLIC_WEB_URL`. Native apps send no browser `Origin`, so `CORS_ORIGINS` needs no
entry for them.

### Build the Android APK (EAS, in the cloud)

Needs a free Expo account. No Android Studio is needed.

```sh
cd mobile
npm ci
npx eas-cli@latest login                                    # once
npx eas-cli@latest build -p android --profile preview      # builds an installable .apk
```

On the first build, accept creating the EAS project and generating a new Android keystore.
EAS keeps the keystore, so later builds update the installed app. When the build finishes, the CLI
prints a link and a QR code to download the `.apk`. On the phone, allow installing from that
source, then open it.

For Google Play use `--profile production`, which builds an `.aab`.

### iOS

`npx eas-cli@latest build -p ios --profile preview` needs a paid Apple Developer account,
and the iPhone must be registered with `npx eas-cli@latest device:create` first.

### Develop

The app uses native modules (WebRTC), so it does not run in Expo Go. Use a development build,
or `npx expo run:android` with Android Studio installed. Check changes with
`npm run typecheck`, `npm run lint` and `npx expo-doctor`.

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
